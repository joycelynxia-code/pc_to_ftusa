#!/usr/bin/env node
// FTUSA state summary (state-tax-summary-<ST>.csv, written by the fill) vs ProConnect's Check return
// state summary (pc-state-summary-<ST>.csv, written by extract-pc-dump.js) -> state-compare-<ST>.csv.
//
//   node scripts/compare-pc-state.mjs runs/<id>
//
// FTUSA titles name the state ("VIRGINIA TAXABLE INCOME", "TOTAL VIRGINIA TAX"), so the state name is
// stripped and both sides are matched by RULES. PC lines no rule claims are listed as pc-only.

import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAmount } from "../lib/pc-federal-summary.js";
import { parseCsv } from "./compare-pc-federal.mjs";
import { US_STATE_CODE_TO_NAME } from "../ftusa/resolvers.js";

// [FTUSA title (state name removed), PC label] — first rule matching the FTUSA title wins; most specific first.
const RULES = [
  [/^federal adjusted gross income/i, /federal adjusted gross income|^federal agi/i],
  [/additions to income|^total additions/i, /additions to income|^additions$/i],
  [/subtractions from income|^total subtractions/i, /subtractions from income|^subtractions$/i],
  [/^adjusted gross income/i, /^(?!federal).*adjusted gross income|^agi$/i],
  [/^total .*deductions (&|and) exemptions/i, /deductions (&|and) exemptions|total deductions/i],
  [/standard or itemized|standard\/itemized/i, /standard or itemized|standard deduction|itemized deduction/i],
  [/^exemption/i, /exemption/i],
  [/^taxable income/i, /taxable income/i],
  [/tax table|tax rate schedule/i, /^(total )?tax$|^income tax$/i],
  [/^total .*tax$/i, /^net (amount of )?tax$|^(total )?tax$|^income tax$/i],
  [/^other taxes/i, /other taxes/i],
  [/payments and refundable|^total payments/i, /total payments/i],
  [/withheld/i, /withheld/i],
  [/estimated tax/i, /estimated tax/i],
  [/^total .*refund$|refund$/i, /^amount overpaid|^overpayment|^amount refunded/i],
  [/owed|amount due|balance due/i, /owe|balance due|amount due/i],
];

// Restatements of a matched total (same idea as federal PC_INFO).
const PC_INFO = [/^subtotal$/i, /tax rate|tax bracket/i];

const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

function stripState(title, name) {
  return String(title).replace(new RegExp(`\\b${name}\\b`, "i"), "").replace(/\(AGI\)/i, "").replace(/\s+/g, " ").trim();
}

async function compareState(runDir, code) {
  const name = US_STATE_CODE_TO_NAME[code] ?? code;
  const ftusa = parseCsv(await readFile(path.join(runDir, `state-tax-summary-${code}.csv`), "utf8")).map(([title, amount]) => ({ title, amount: parseAmount(amount) ?? 0 }));
  const pc = parseCsv(await readFile(path.join(runDir, `pc-state-summary-${code}.csv`), "utf8"))
    .map(([section, title, amount]) => ({ section, title, amount: Number(amount), used: false }))
    .filter((r) => !PC_INFO.some((re) => re.test(r.title)));
  const label = (r) => (r.section ? `${r.section} > ${r.title}` : r.title);

  const out = [];
  for (const { title, amount } of ftusa) {
    const rule = RULES.find(([ft]) => ft.test(stripState(title, name)));
    const hits = rule ? pc.filter((r) => !r.used && rule[1].test(stripState(r.title, name))) : [];
    const hit = hits.find((r) => r.amount === amount) ?? hits[0];
    if (hit) hit.used = true;
    if (!hit && !amount) continue;
    const diff = hit ? Math.round((amount - hit.amount) * 100) / 100 : "";
    const status = !hit ? "no-pc-line" : Math.abs(diff) < 0.5 ? "match" : Math.abs(diff) <= 1 ? "rounding" : "DIFF";
    out.push({ state: code, title, ftusa: amount, proconnect: hit?.amount ?? "", diff, status, pc_label: hit ? label(hit) : "" });
  }
  for (const r of pc) if (!r.used && r.amount && !/rate|bracket/i.test(r.title)) out.push({ state: code, title: "", ftusa: "", proconnect: r.amount, diff: "", status: "pc-only", pc_label: label(r) });

  const cols = ["state", "title", "ftusa", "proconnect", "diff", "status", "pc_label"];
  const outPath = path.join(runDir, `state-compare-${code}.csv`);
  await writeFile(outPath, [cols.join(","), ...out.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n");

  const counts = out.reduce((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
  console.log(`\nFTUSA vs ProConnect ${name} summary → ${outPath}`);
  for (const r of out.filter((r) => r.status !== "match")) {
    console.log(`  ${r.status.padEnd(11)} ${String(r.title || r.pc_label).padEnd(48)} ftusa=${r.ftusa}  pc=${r.proconnect}${r.diff !== "" ? `  Δ=${r.diff}` : ""}`);
  }
  console.log(`  ${JSON.stringify(counts)}`);
  const refundOrOwed = (rows, refundRe, owedRe) => {
    const refund = rows.find((r) => refundRe.test(r.title))?.amount;
    const owed = rows.find((r) => owedRe.test(r.title))?.amount;
    return refund == null && owed == null ? null : (refund ?? 0) - (owed ?? 0);
  };
  return {
    state: code,
    outPath,
    counts,
    ftusa: refundOrOwed(ftusa, /refund/i, /owed|amount due|balance due/i),
    proconnect: refundOrOwed(pc, /refund|overpa/i, /owe|balance due|amount due/i),
  };
}

/** Compares every state with both an FTUSA and a ProConnect summary in runDir. */
export async function comparePcStates(runDir) {
  const files = await readdir(runDir).catch(() => []);
  const ftusaStates = new Set(files.map((f) => f.match(/^state-tax-summary-([A-Z]{2})\.csv$/)?.[1]).filter(Boolean));
  const pcStates = new Set(files.map((f) => f.match(/^pc-state-summary-([A-Z]{2})\.csv$/)?.[1]).filter(Boolean));
  const results = [];
  for (const code of new Set([...ftusaStates, ...pcStates])) {
    if (!ftusaStates.has(code) || !pcStates.has(code)) {
      console.log(`  ! ${path.basename(runDir)} ${code}: missing ${ftusaStates.has(code) ? `pc-state-summary-${code}.csv` : `state-tax-summary-${code}.csv`} — skipping state compare`);
      continue;
    }
    results.push(await compareState(runDir, code));
  }
  if (!results.length && !ftusaStates.size && !pcStates.size) console.log(`  ! ${path.basename(runDir)}: no state summaries — skipping state compare`);
  return results;
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  const runDir = process.argv[2];
  if (!runDir) throw new Error("Usage: compare-pc-state.mjs runs/<id>");
  await comparePcStates(path.resolve(runDir));
}
