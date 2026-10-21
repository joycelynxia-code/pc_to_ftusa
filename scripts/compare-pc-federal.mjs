#!/usr/bin/env node
// FTUSA Federal Tax Summary (federal-tax-summary.csv, written by the fill) vs ProConnect's
// Check return summary (pc-federal-summary.csv, written by extract-pc-dump.js) -> federal-compare.csv.
//
//   node scripts/compare-pc-federal.mjs runs/<id>
//
// PC labels are matched to FTUSA titles by MATCH (first hit wins; several PC lines on one title
// are summed). PC lines no pattern claims are listed as pc-only so the map can be extended.

import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAmount } from "../lib/pc-federal-summary.js";

// FTUSA title -> PC label patterns. Totals before their components so "Total tax" isn't read as "Tax".
const MATCH = [
  ["TOTAL INCOME", [/^total income/i]],
  ["Wages", [/^wages/i]],
  ["Interest Income", [/taxable interest|^interest income/i]],
  ["Dividend Income", [/ordinary dividends|^dividend income/i]],
  ["Taxable State Refunds", [/taxable refunds|state.*refund/i]],
  ["Business Income (Loss)", [/^business income/i]],
  ["Rental, Royalty, and K-1 Income (Loss)", [/rental|royalt|partnership|s corporation|schedule e/i]],
  ["Capital Gains (Losses)", [/capital gain/i]],
  ["Taxable IRA Distributions", [/ira distributions/i]],
  ["Taxable Pension Distributions", [/pensions?( and annuities)?/i]],
  ["Taxable Social Security Benefits", [/social security benefits/i]],
  ["Unemployment Compensation", [/unemployment/i]],
  ["Other Income", [/^other income|additional income/i]],
  ["TOTAL ADJUSTMENTS", [/total adjustments|adjustments to income/i]],
  ["ADJUSTED GROSS INCOME (AGI)", [/adjusted gross income|^agi$/i]],
  ["Qualified Business Income Deduction", [/qualified business income/i]],
  ["Tips Deduction", [/tips deduction|qualified tips/i]],
  ["Overtime Deduction", [/overtime/i]],
  ["Senior Deduction", [/senior/i]],
  ["Standard or Itemized Deductions", [/^larger of itemized or standard/i]],
  ["TAXABLE INCOME", [/^taxable income/i]],
  ["Total Tax After Credits", [/^total tax/i]],
  ["Alternative Minimum Tax", [/alternative minimum tax|\bamt\b/i]],
  ["Self-Employment Tax", [/self-employment tax/i]],
  ["Additional Tax on Qualified Plans", [/additional tax on (iras|qualified)|form 5329/i]],
  ["Additional Medicare Tax", [/additional medicare tax(?! withheld)/i]],
  ["Net Investment Income Tax", [/net investment income tax|\bniit\b/i]],
  ["TOTAL CREDITS", [/total credits/i]],
  ["Foreign Tax Credit", [/foreign tax credit/i]],
  ["Child Care Credit", [/child (and dependent )?care/i]],
  ["Education Credit", [/education credit|american opportunity|lifetime learning/i]],
  ["Child Tax Credit / Credit for Other Dependents", [/child tax credit|credit for other dependents/i]],
  ["Tax", [/^tax before credits|^tax$|^income tax$/i]],
  ["Other Taxes", [/^other taxes/i]],
  ["TOTAL PAYMENTS", [/total payments/i]],
  ["Income Tax Withheld", [/(federal )?income tax withheld/i]],
  ["Estimated Tax Payments", [/estimated tax/i]],
  ["Earned Income Credit", [/earned income credit|\beic\b/i]],
  ["Excess Social Security", [/excess (social security|fica)/i]],
  ["TOTAL REFUND", [/^amount refunded|^refund/i]],
  ["TOTAL AMOUNT OWED", [/amount (you )?owe|balance due|amount owed/i]],
];

// PC lines that also feed a second FTUSA title (FTUSA's TOTAL TAX is before credits; PC's "Total tax" is after).
const ALSO = [["TOTAL TAX", [/^tax before credits/i, /^other taxes/i]]];

// PC lines with no FTUSA counterpart (detail of a total, or a restatement of another line).
const PC_INFO = [/^standard deduction$/i, /^total itemized deductions/i, /^tax after credits/i, /^amount overpaid/i, /tax bracket|tax rate/i];
const PC_INFO_SECTIONS = /^itemized deductions$/i;

// ProConnect reports these as one line; FTUSA splits them. Each key is compared to the sum of its FTUSA lines.
const FTUSA_SUMS = {
  "Other Taxes": ["Self-Employment Tax", "Additional Tax on Qualified Plans", "Additional Medicare Tax", "Net Investment Income Tax", "Uncollected Tax", "Advance Premium Tax Credit Repayment"],
  "Income Tax Withheld": ["Income Tax Withheld", "Additional Medicare Tax Withheld"],
};

export function parseCsv(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const cells = [...line.matchAll(/"((?:[^"]|"")*)"|([^,]+)|(?<=,)(?=,|$)/g)].map((m) => (m[1] ?? m[2] ?? "").replace(/""/g, '"'));
    rows.push(cells);
  }
  return rows;
}

const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export async function comparePcFederal(runDir) {
  const ftusaPath = path.join(runDir, "federal-tax-summary.csv");
  const pcPath = path.join(runDir, "pc-federal-summary.csv");
  for (const p of [ftusaPath, pcPath]) {
    if (!existsSync(p)) {
      console.log(`  ! ${path.basename(runDir)}: missing ${path.basename(p)} — skipping ProConnect compare`);
      return null;
    }
  }
  const ftusa = parseCsv(await readFile(ftusaPath, "utf8")).map(([title, amount]) => ({ title, amount: parseAmount(String(amount).replace(/^-\$/, "-")) ?? 0 }));
  const pc = parseCsv(await readFile(pcPath, "utf8"))
    .map(([section, title, amount]) => ({ section, title, amount: Number(amount) }))
    .filter((r) => !PC_INFO_SECTIONS.test(r.section ?? "") && !PC_INFO.some((re) => re.test(r.title)));
  const ftusaByTitle = new Map(ftusa.map((r) => [r.title, r.amount]));
  if (ftusaByTitle.has("TOTAL TAX")) {
    const afterCredits = ftusaByTitle.get("TOTAL TAX") - (ftusaByTitle.get("TOTAL CREDITS") ?? 0);
    ftusa.splice(ftusa.findIndex((r) => r.title === "TOTAL TAX") + 1, 0, { title: "Total Tax After Credits", amount: afterCredits });
  }
  for (const [title, parts] of Object.entries(FTUSA_SUMS)) {
    const amount = parts.reduce((sum, t) => sum + (ftusaByTitle.get(t) ?? 0), 0);
    const row = ftusa.find((r) => r.title === title);
    if (row) row.amount = amount;
    else ftusa.splice(ftusa.findIndex((r) => r.title === "TOTAL TAX") + 1 || ftusa.length, 0, { title, amount });
  }

  const byTitle = new Map();
  const pcOnly = [];
  for (const row of pc) {
    for (const [title, res] of ALSO) {
      if (!res.some((re) => re.test(row.title))) continue;
      const e = byTitle.get(title) ?? { amount: 0, labels: [] };
      e.amount += row.amount;
      e.labels.push(row.section ? `${row.section} > ${row.title}` : row.title);
      byTitle.set(title, e);
    }
    const hit = MATCH.find(([, res]) => res.some((re) => re.test(row.title)));
    if (!hit) {
      if (row.amount) pcOnly.push(row);
      continue;
    }
    const e = byTitle.get(hit[0]) ?? { amount: 0, labels: [] };
    e.amount += row.amount;
    e.labels.push(row.section ? `${row.section} > ${row.title}` : row.title);
    byTitle.set(hit[0], e);
  }

  const out = [];
  for (const { title, amount } of ftusa) {
    const p = byTitle.get(title);
    if (!p && !amount) continue;
    const partOf = Object.entries(FTUSA_SUMS).find(([key, parts]) => key !== title && parts.includes(title))?.[0];
    const diff = p ? Math.round((amount - p.amount) * 100) / 100 : null;
    const status = !p ? (partOf ? `in ${partOf}` : "no-pc-line") : Math.abs(diff) < 0.5 ? "match" : Math.abs(diff) <= 1 ? "rounding" : "DIFF";
    out.push({ title, ftusa: amount, proconnect: p?.amount ?? "", diff: diff ?? "", status, pc_label: p?.labels.join(" + ") ?? "" });
    byTitle.delete(title);
  }
  for (const [title, p] of byTitle) out.push({ title, ftusa: "", proconnect: p.amount, diff: "", status: "no-ftusa-line", pc_label: p.labels.join(" + ") });
  for (const r of pcOnly) out.push({ title: "", ftusa: "", proconnect: r.amount, diff: "", status: "pc-only", pc_label: r.section ? `${r.section} > ${r.title}` : r.title });

  const cols = ["title", "ftusa", "proconnect", "diff", "status", "pc_label"];
  const outPath = path.join(runDir, "federal-compare.csv");
  await writeFile(outPath, [cols.join(","), ...out.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n");

  const counts = out.reduce((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
  console.log(`\nFTUSA vs ProConnect federal summary → ${outPath}`);
  for (const r of out.filter((r) => r.status !== "match" && !r.status.startsWith("in "))) {
    console.log(`  ${r.status.padEnd(13)} ${String(r.title || r.pc_label).padEnd(48)} ftusa=${r.ftusa}  pc=${r.proconnect}${r.diff !== "" ? `  Δ=${r.diff}` : ""}`);
  }
  console.log(`  ${JSON.stringify(counts)}`);
  return { outPath, counts };
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  const runDir = process.argv[2];
  if (!runDir) throw new Error("Usage: compare-pc-federal.mjs runs/<id>");
  await comparePcFederal(path.resolve(runDir));
}
