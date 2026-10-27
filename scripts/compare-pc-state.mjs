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
import { US_STATE_CODE_TO_NAME } from "../lib/us-states.js";

// [FTUSA title (state name removed), PC label] — first rule matching the FTUSA title wins; most specific first.
const RULES = [
  [/^federal adjusted gross income/i, /federal adjusted gross income|^federal agi/i],
  [/additions to income|^total additions/i, /additions to income|^additions$|^total additions/i],
  [/subtractions from income|^total subtractions/i, /subtractions from income|^subtractions$|^total subtractions/i],
  // CA lists the SS subtraction on its own line (PC: CALIFORNIA SUBTRACTIONS > Social security benefits).
  [/^taxable social security/i, /^social security benefits/i],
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

// A missing side (fill stopped before the state summary, or no PC state summary) still yields a CSV.
async function compareState(runDir, code, ftusaFile) {
  const name = US_STATE_CODE_TO_NAME[code] ?? code;
  const ftusaRows = ftusaFile ? parseCsv(await readFile(path.join(runDir, ftusaFile), "utf8")) : null;
  const pcPath = path.join(runDir, `pc-state-summary-${code}.csv`);
  const pcRows = await readFile(pcPath, "utf8").then(parseCsv, () => null);
  const ftusa = (ftusaRows ?? []).map(([title, amount]) => ({ title, amount: parseAmount(amount) ?? 0 }));
  const pc = (pcRows ?? [])
    .map(([section, title, amount]) => ({ section, title, amount: Number(amount), used: false }))
    .filter((r) => !PC_INFO.some((re) => re.test(r.title)));
  const label = (r) => (r.section ? `${r.section} > ${r.title}` : r.title);
  const pcOnly = ftusaRows ? "pc-only" : "no-ftusa-summary";

  const out = [];
  for (const { title, amount } of ftusa) {
    if (!pcRows) {
      if (amount) out.push({ state: code, title, ftusa: amount, proconnect: "", diff: "", status: "no-pc-summary", pc_label: "" });
      continue;
    }
    const rule = RULES.find(([ft]) => ft.test(stripState(title, name)));
    const hits = rule ? pc.filter((r) => !r.used && rule[1].test(stripState(r.title, name))) : [];
    const hit = hits.find((r) => r.amount === amount) ?? hits[0];
    if (hit) hit.used = true;
    if (!hit && !amount) continue;
    const diff = hit ? Math.round((amount - hit.amount) * 100) / 100 : "";
    const status = !hit ? "no-pc-line" : Math.abs(diff) < 0.5 ? "match" : Math.abs(diff) <= 1 ? "rounding" : "DIFF";
    out.push({ state: code, title, ftusa: amount, proconnect: hit?.amount ?? "", diff, status, pc_label: hit ? label(hit) : "" });
  }
  for (const r of pc) if (!r.used && r.amount && !/rate|bracket/i.test(r.title)) out.push({ state: code, title: "", ftusa: "", proconnect: r.amount, diff: "", status: pcOnly, pc_label: label(r) });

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

export async function comparePcState(runDir, code) {
  const files = await readdir(runDir).catch(() => []);
  const named = `state-tax-summary-${code}.csv`;
  const ftusaFile = files.includes(named) ? named : null;
  if (!ftusaFile || !files.includes(`pc-state-summary-${code}.csv`)) {
    console.log(`  ! ${path.basename(runDir)} ${code}: missing ${ftusaFile ? `pc-state-summary-${code}.csv` : named} — writing a one-sided state compare`);
  }
  return compareState(runDir, code, ftusaFile);
}

/** Compares every state that has an FTUSA and/or ProConnect summary in runDir. */
export async function comparePcStates(runDir) {
  const files = await readdir(runDir).catch(() => []);
  const ftusaFiles = new Map(files.map((f) => [f.match(/^state-tax-summary-([A-Z]{2})\.csv$/)?.[1], f]).filter(([c]) => c));
  const pcStates = new Set(files.map((f) => f.match(/^pc-state-summary-([A-Z]{2})\.csv$/)?.[1]).filter(Boolean));
  // The fill also saves the first state as plain state-tax-summary.csv; older runs only have that.
  const unclaimed = [...pcStates].filter((c) => !ftusaFiles.has(c));
  if (files.includes("state-tax-summary.csv") && unclaimed.length === 1 && ftusaFiles.size === 0) ftusaFiles.set(unclaimed[0], "state-tax-summary.csv");
  const results = [];
  for (const code of new Set([...ftusaFiles.keys(), ...pcStates])) {
    if (!ftusaFiles.has(code) || !pcStates.has(code)) {
      console.log(`  ! ${path.basename(runDir)} ${code}: missing ${ftusaFiles.has(code) ? `pc-state-summary-${code}.csv` : `state-tax-summary-${code}.csv`} — writing a one-sided state compare`);
    }
    results.push(await compareState(runDir, code, ftusaFiles.get(code)));
  }
  if (!results.length) console.log(`  ! ${path.basename(runDir)}: no state summaries — skipping state compare`);
  return results;
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  const runDir = process.argv[2];
  if (!runDir) throw new Error("Usage: compare-pc-state.mjs runs/<id>");
  await comparePcStates(path.resolve(runDir));
}
