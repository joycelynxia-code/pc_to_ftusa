#!/usr/bin/env node
// Live-fills FreeTaxUSA from a ProConnect payload using ../ftusa_automation's engine,
// with this repo's PC-aware resolvers (via pc-fill-loader.mjs) and bindings.json
// applied as a fields.json overlay. Stops at "Ultimate peace of mind"; never pays or e-files.
//
//   npm run fill -- <aprilId | runs/<id>/payload.json> [--signup] [--suffix=pcN] [--ignore-final-steps]
//
// Without --signup it attaches to the FreeTaxUSA tab already open in the CDP Chrome and
// fills from whatever screen it shows. Unlike ftusa_automation's start/fill, it skips
// autoPromote, so ftusa_automation's fields.json is never rewritten by a PC run.
// After the fill it refreshes PC summaries from dumps/<aprilId>.json and writes
// federal-compare.csv and state-compare-<ST>.csv (and a row in audit-pc.csv).

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { bindPcSource, isPcPayload, normalizePcProfile } from "../mapping/pc-source.js";
import { writePcCheckReturnSummaries } from "../lib/pc-federal-summary.js";
import { US_STATE_CODE_TO_NAME } from "../ftusa/resolvers.js";
import { comparePcFederal } from "./compare-pc-federal.mjs";
import { appendPcAuditRow } from "./pc-audit.mjs";
import { comparePcStates } from "./compare-pc-state.mjs";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

const FTUSA_DIR = path.resolve(process.env.FTUSA_DIR ?? new URL("../../ftusa_automation", import.meta.url).pathname);
const ftusa = (p) => import(path.join(FTUSA_DIR, p));
const PC_STATE_PATH = new URL("../.pc-signup-state.json", import.meta.url).pathname;

const args = process.argv.slice(2);
const payloadArg = args.find((a) => !a.startsWith("--"));
if (!payloadArg) throw new Error("Usage: pc-fill.mjs <aprilId | runs/<id>/payload.json> [--signup] [--suffix=pcN] [--ignore-final-steps]");
const signup = args.includes("--signup");
const ignoreFinalStepsNav = args.includes("--ignore-final-steps");
const suffix = args.find((a) => a.startsWith("--suffix="))?.slice("--suffix=".length);

// A bare April ID (or run folder) means runs/<id>/payload.json.
const runPayload = new URL(`../runs/${path.basename(payloadArg)}/payload.json`, import.meta.url).pathname;
const payloadPath = existsSync(payloadArg) && !statSync(payloadArg).isDirectory() ? path.resolve(payloadArg) : existsSync(runPayload) ? runPayload : path.resolve(payloadArg, "payload.json");
const data = JSON.parse(await readFile(payloadPath, "utf8"));
if (!isPcPayload(data)) throw new Error(`${payloadPath} is not a ProConnect payload`);
const profile = normalizePcProfile(data.profile);
const runDir = path.dirname(payloadPath);

const { runFlow, setFieldsOverlay, DEFAULT_STOP_TITLE } = await ftusa("lib/engine.js");
const { ensureChrome, ensureFtusaPage } = await ftusa("lib/chrome-cdp.js");
await setFieldsOverlay(bindPcSource);

const { endpoint } = await ensureChrome();
const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true });
const context = browser.contexts()[0];
const page = await ensureFtusaPage(context, { navigate: signup });
if (!page?.url().includes("freetaxusa.com")) throw new Error("No FreeTaxUSA tab; open one or pass --signup.");

if (signup) await signUpPc(page);

// PC accounts are <user>_pcN, counted in .pc-signup-state.json. signUp also records its
// suffix in ftusa_automation's signup-state.json, so that file is put back for April's autoN.
async function signUpPc(page) {
  const { signUp } = await ftusa("lib/signup.js");
  const { currentScreenTitle } = await ftusa("lib/engine.js");
  const ftusaStatePath = path.join(FTUSA_DIR, "signup-state.json");
  const ftusaState = await readFile(ftusaStatePath, "utf8").catch(() => null);
  const last = JSON.parse(await readFile(PC_STATE_PATH, "utf8").catch(() => "{}")).lastSuffix ?? "pc0";
  let next = suffix ?? `pc${Number(/\d+$/.exec(last)?.[0] ?? 0) + 1}`;
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await signUp(page, { suffix: next, runDir });
        break;
      } catch (err) {
        const taken = /already|taken|in use/i.test(err.message);
        if (taken && !suffix && attempt < 5) {
          await savePcSuffix(next);
          console.warn(`  ! ${next} taken — trying the next suffix`);
          next = `pc${Number(/\d+$/.exec(next)[0]) + 1}`;
          continue;
        }
        // FTUSA may hold the submit behind an hCaptcha a person has to solve; signUp's 30s wait gives up first.
        const captcha = (await page.locator("iframe[src*='hcaptcha']").count()) > 0;
        if (captcha) console.log(`  ⏸ hCaptcha on account setup — solve it in Chrome (waiting up to 10 min for ${next})`);
        await page
          .waitForFunction(() => !/account setup|sign in|log in/i.test(document.title), null, { timeout: captcha ? 600000 : 30000, polling: 1000 })
          .catch(() => {});
        const title = await currentScreenTitle(page).catch(() => "");
        if (!title || /account setup|sign in|log in/i.test(title)) throw err;
        console.warn(`Signup reported "${err.message}" but the tab is on "${title}" — continuing from there.`);
        break;
      }
    }
    await savePcSuffix(next);
  } finally {
    if (ftusaState != null) await writeFile(ftusaStatePath, ftusaState);
  }
}

async function savePcSuffix(lastSuffix) {
  await writeFile(PC_STATE_PATH, JSON.stringify({ lastSuffix, updatedAt: new Date().toISOString() }, null, 2));
}

async function refreshPcSummariesFromDump(runDir, payload) {
  const id = payload.aprilId ?? path.basename(runDir);
  const dumpPath = path.join(ROOT, "dumps", `${id}.json`);
  if (!existsSync(dumpPath)) {
    console.log(`  ! no dumps/${id}.json — comparing from PC summaries already in the run folder`);
    return;
  }
  const dump = JSON.parse(await readFile(dumpPath, "utf8"));
  const written = await writePcCheckReturnSummaries(dump, runDir, US_STATE_CODE_TO_NAME);
  if (written.federal) console.log(`PC federal summary: ${written.federal} rows`);
  for (const st of written.states) {
    if (st.state && st.rows) console.log(`PC ${st.state} summary: ${st.rows} rows`);
    else console.log(`  ! PC state summary "${st.label}" ${st.state ? "had no rows" : "names no state"}`);
  }
}

console.log(`Run dir: ${runDir}`);
console.log(`Will stop at "${DEFAULT_STOP_TITLE}" — never proceeds into payment/e-file.`);
await runFlow(page, profile, null, { runDir, ignoreFinalStepsNav, audit: false });
await refreshPcSummariesFromDump(runDir, data);
const compared = await comparePcFederal(runDir).catch((err) => console.warn(`  ! ProConnect compare failed: ${err.message}`));
const statesCompared = await comparePcStates(runDir).catch((err) => console.warn(`  ! ProConnect state compare failed: ${err.message}`));
await appendPcAuditRow(runDir, compared?.counts, statesCompared ?? []).catch((err) => console.warn(`  ! audit-pc.csv failed: ${err.message}`));
console.log("Done. Chrome left open for review.");
await browser.close();
