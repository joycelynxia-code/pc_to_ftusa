// One row per April ID in audit-pc.csv: FTUSA's refund/owed vs ProConnect's, like ftusa_automation's
// audit.csv (which PC fills don't touch). Refunds positive, amounts owed negative.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseAmount } from "../lib/pc-federal-summary.js";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
export const PC_AUDIT_PATH = path.join(ROOT, "audit-pc.csv");
const FTUSA_DIR = path.resolve(process.env.FTUSA_DIR ?? path.join(ROOT, "..", "ftusa_automation"));

const COLUMNS = [
  "april_id", "engagement_id", "federal_proconnect", "federal_ftusa", "federal_variance",
  "state_proconnect", "state_ftusa", "state_variance", "total_variance", "compare", "notes",
  "email", "username", "password",
];

const readOptional = (p) => readFile(p, "utf8").catch(() => null);
const csvField = (v) => (v == null ? "" : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

function csvLine(line) {
  const cells = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { cells.push(cell); cell = ""; }
    else cell += ch;
  }
  cells.push(cell);
  return cells;
}

function csvRecords(text) {
  const rows = text.split(/\r?\n/).filter((l) => l.trim()).map(csvLine);
  const [head = [], ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}

// "title"-keyed amounts from a two-or-three column summary CSV.
async function summaryAmounts(file, titleCol, amountCol) {
  const text = await readOptional(file);
  if (!text) return null;
  const out = new Map();
  for (const r of csvRecords(text)) out.set(r[titleCol], parseAmount(r[amountCol]) ?? Number(r[amountCol]));
  return out;
}

const net = (refund, owed) => (refund == null && owed == null ? null : (refund ?? 0) - (owed ?? 0));

export async function appendPcAuditRow(runDir, compareCounts = null, stateResults = []) {
  const [payloadText, accountText] = await Promise.all([
    readOptional(path.join(runDir, "payload.json")),
    readOptional(path.join(runDir, "account.json")),
  ]);
  const payload = payloadText ? JSON.parse(payloadText) : {};
  const account = accountText ? JSON.parse(accountText) : {};
  if (!account.password) {
    try {
      process.loadEnvFile(path.join(FTUSA_DIR, ".env"));
    } catch { /* no .env */ }
    account.password = process.env.FTUSA_PASSWORD;
  }

  const ftusa = await summaryAmounts(path.join(runDir, "federal-tax-summary.csv"), "title", "amount");
  const pc = await summaryAmounts(path.join(runDir, "pc-federal-summary.csv"), "title", "amount");
  const federalFtusa = ftusa ? net(ftusa.get("TOTAL REFUND"), ftusa.get("TOTAL AMOUNT OWED")) : null;
  const federalPc = pc ? net(pc.get("Amount refunded to you"), pc.get("Amount you owe")) : null;
  const federalVariance = federalFtusa == null || federalPc == null ? null : federalFtusa - federalPc;
  // All states summed, refund (+) / owed (-), from comparePcStates.
  const sum = (key) => (stateResults.some((r) => r[key] != null) ? stateResults.reduce((t, r) => t + (r[key] ?? 0), 0) : null);
  const stateFtusa = sum("ftusa");
  const statePc = sum("proconnect");
  const stateVariance = stateFtusa == null || statePc == null ? null : stateFtusa - statePc;
  const fmtCounts = (c) => Object.entries(c ?? {}).map(([k, v]) => `${k} ${v}`).join("; ");

  const row = {
    april_id: payload.aprilId ?? path.basename(runDir),
    engagement_id: payload.engagementId ?? "",
    federal_proconnect: federalPc,
    federal_ftusa: federalFtusa,
    federal_variance: federalVariance,
    state_proconnect: statePc,
    state_ftusa: stateFtusa,
    state_variance: stateVariance,
    total_variance: federalVariance == null ? null : federalVariance + (stateVariance ?? 0),
    compare: [compareCounts && `federal: ${fmtCounts(compareCounts)}`, ...stateResults.map((r) => `${r.state}: ${fmtCounts(r.counts)}`)].filter(Boolean).join(" | "),
    email: account.email,
    username: account.username,
    password: account.password,
  };

  const prior = csvRecords((await readOptional(PC_AUDIT_PATH)) ?? COLUMNS.join(",") + "\n");
  const notes = prior.find((r) => r.april_id === row.april_id)?.notes;
  const rows = [...prior.filter((r) => r.april_id !== row.april_id), { ...row, notes }];
  await writeFile(PC_AUDIT_PATH, [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => csvField(r[c])).join(","))].join("\n") + "\n");
  console.log(`audit-pc.csv: ${row.april_id} federal ProConnect ${federalPc} vs FTUSA ${federalFtusa} (Δ ${federalVariance}), state ProConnect ${statePc} vs FTUSA ${stateFtusa} (Δ ${stateVariance})`);
  return row;
}
