#!/usr/bin/env node
// Walk medium PC→April review rows. Approve, reject, or leave for later.
//
//   npm run approve
//   npm run approve -- --form w2
//   npm run approve -- --state ny   (candidates from mapping/candidates-pc-april-state.mjs)

import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REVIEW = join(HERE, "pc-april-matches-review.json");
const APPROVED = join(HERE, "pc-april-matches.json");
const REJECTED = join(HERE, "pc-april-matches-rejected.json");
const RULES = join(HERE, "pc-to-april.json");
// Reviewed state candidates go to the extra file, which seed-pc-to-april.mjs never overwrites.
const EXTRA_RULES = join(HERE, "pc-to-april-extra.json");

const REPEAT = {
  w2: "w2",
  f1099int: "f1099int",
  f1099div: "f1099div",
  f1099r: "f1099r",
  f1099g: "f1099g",
  sch_c: "schedule_c",
  f1098t: "education",
  f2441_providers: "childcare",
  f1095a: "ptc",
  k1_s_corp: "k1_s_corp",
  k1_partnership: "k1_partnership",
  dependents: "dependent",
};

async function loadJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return fallback;
    throw err;
  }
}

function stampMeta(doc, extra = {}) {
  const matches = doc.matches ?? {};
  doc._meta = {
    generatedAt: new Date().toISOString(),
    count: Object.keys(matches).length,
    ...extra,
  };
  return doc;
}

function ruleFromPath(path, form, dumpId) {
  const p = String(path ?? "").replace(/^profile\./, "");
  if (p.includes("[*].")) {
    const [listPart, rest] = p.split("[*].");
    const out = { concept: p, april: rest, form, dumpId, aprilList: listPart };
    if (REPEAT[form]) out.repeat = REPEAT[form];
    return out;
  }
  return { concept: p, april: p, form, dumpId };
}

function sameRule(rules, rule) {
  return (rules ?? []).some((r) => r.form === rule.form && r.dumpId === rule.dumpId && r.april === rule.april);
}

function rulesForDump(rules, form, dumpId) {
  return (rules ?? []).filter((r) => r.form === form && r.dumpId === dumpId);
}

function appendRule(rulesDoc, row, path) {
  const rule = {
    ...ruleFromPath(path, row.form, row.dumpId),
    ...(row.transform ? { transform: row.transform } : {}),
    ...(row.valueMap ? { valueMap: row.valueMap } : {}),
  };
  if (sameRule(rulesDoc.rules, rule)) return false;
  rulesDoc.rules.push(rule);
  rulesDoc.ruleCount = rulesDoc.rules.length;
  rulesDoc.generatedAt = new Date().toISOString();
  return true;
}

function show(i, total, path, row, existing) {
  const ev = row.evidence ?? {};
  console.log("");
  console.log(`[${i + 1}/${total}]  form=${row.form ?? "?"}  score=${row.score ?? "?"}`);
  console.log(`April:  ${ev.april ?? "(no label)"}`);
  console.log(`PC:     ${ev.pc ?? "(no label)"}`);
  console.log(`path:   ${path}`);
  console.log(`pcKey:  ${row.pcKey ?? "?"}`);
  console.log(`dumpId: ${row.dumpId ?? "?"}`);
  if (ev.data_key) console.log(`data_key: ${ev.data_key}`);
  if (ev.aprilScreen || ev.pcSection) console.log(`where:  April ${ev.aprilScreen ?? "?"} [${ev.aprilType ?? "?"}] | PC ${ev.pcSection ?? "?"} [${ev.pcType ?? "?"}]`);
  if (ev.ftusa) console.log(`FTUSA:  ${ev.ftusa.length ? ev.ftusa.join("; ") : "(no fields.json reader)"}`);
  for (const a of row.alternatives ?? []) console.log(`  alt ${a.score}: ${a.pc} (${a.pcSection})  ${a.form} ${a.dumpId}`);
  if (row.valueMap) console.log(`values: ${Object.entries(row.valueMap).map(([pc, april]) => `${pc}→${april}`).join(", ")}`);
  if (row.noChoiceOverlap) console.log("values: PC dropdown options name none of April's choices");
  if (existing.length) {
    console.log(`note:   this dumpId already writes: ${existing.map((r) => r.april).join("; ")}`);
  }
  console.log("");
}

async function prompt(rl) {
  const raw = (await rl.question("[a]pprove  [r]eject  [l]ater  [q]uit  ")).trim().toLowerCase();
  if (!raw || raw === "l" || raw === "later") return "later";
  if (raw === "a" || raw === "approve") return "approve";
  if (raw === "r" || raw === "reject") return "reject";
  if (raw === "q" || raw === "quit") return "quit";
  return null;
}

async function main() {
  const only = process.argv.slice(2).flatMap((a, i, argv) => (argv[i - 1] === "--form" ? [a] : []));
  const states = process.argv.slice(2).flatMap((a, i, argv) => (argv[i - 1] === "--state" ? [a.toLowerCase()] : []));
  const reviewDoc = await loadJson(REVIEW, { matches: {} });
  const approvedDoc = await loadJson(APPROVED, { matches: {} });
  const rejectedDoc = await loadJson(REJECTED, {
    _comment: "Rejected PC→April matcher rows. match-pc-april.js skips these April paths.",
    matches: {},
  });
  const rulesDoc = await loadJson(RULES, { rules: [] });
  const extraDoc = await loadJson(EXTRA_RULES, { rules: [] });
  approvedDoc.matches ??= {};
  rejectedDoc.matches ??= {};
  reviewDoc.matches ??= {};
  rulesDoc.rules ??= [];

  const paths = Object.keys(reviewDoc.matches).filter((path) => {
    const row = reviewDoc.matches[path];
    if (states.length && !states.some((st) => path.includes(`.state_${st}`))) return false;
    return !only.length || only.includes(row.form);
  });
  if (!paths.length) {
    console.log(only.length ? `No review rows for form ${only.join(", ")}.` : "No review rows left.");
    return;
  }

  if (!stdin.isTTY) {
    console.error("approve is interactive — run it in a terminal.");
    process.exitCode = 1;
    return;
  }

  const rl = createInterface({ input: stdin, output: stdout });
  let approved = 0;
  let rejected = 0;
  let later = 0;
  console.log(`${paths.length} review row(s)${only.length ? ` (form ${only.join(", ")})` : ""}.`);

  try {
    for (let i = 0; i < paths.length; i++) {
      const path = paths[i];
      const row = reviewDoc.matches[path];
      if (!row) continue;
      show(i, paths.length, path, row, rulesForDump([...rulesDoc.rules, ...(extraDoc.rules ?? [])], row.form, row.dumpId));
      let choice = await prompt(rl);
      while (!choice) {
        console.log("Use a, r, l, or q.");
        choice = await prompt(rl);
      }
      if (choice === "quit") {
        console.log("Quit. Remaining rows stay in the review file.");
        break;
      }
      if (choice === "later") {
        later += 1;
        continue;
      }
      delete reviewDoc.matches[path];
      if (choice === "approve") {
        approvedDoc.matches[path] = { ...row, reviewed: true };
        const added = appendRule(row.source === "state-candidates" ? extraDoc : rulesDoc, row, path);
        approved += 1;
        console.log(added ? "Approved — match + rule written." : "Approved — match written (rule already existed).");
      } else {
        rejectedDoc.matches[path] = { ...row, rejected: true, rejectedAt: new Date().toISOString() };
        rejected += 1;
        console.log("Rejected — matcher will skip this path.");
      }
      stampMeta(reviewDoc);
      stampMeta(approvedDoc, {
        high: Object.values(approvedDoc.matches).filter((v) => v.confidence === "high").length,
        reviewed: Object.values(approvedDoc.matches).filter((v) => v.reviewed).length,
      });
      stampMeta(rejectedDoc);
      await writeFile(REVIEW, `${JSON.stringify(reviewDoc, null, 2)}\n`);
      await writeFile(APPROVED, `${JSON.stringify(approvedDoc, null, 2)}\n`);
      await writeFile(REJECTED, `${JSON.stringify(rejectedDoc, null, 2)}\n`);
      await writeFile(RULES, `${JSON.stringify(rulesDoc, null, 2)}\n`);
      await writeFile(EXTRA_RULES, `${JSON.stringify(extraDoc, null, 2)}\n`);
    }
  } finally {
    rl.close();
  }
  console.log(`Done. approved=${approved}  rejected=${rejected}  later=${later}  review left=${Object.keys(reviewDoc.matches).length}`);
}

await main();
