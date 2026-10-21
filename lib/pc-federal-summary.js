// ProConnect "Check return" capture (scrape/proconnect-dump.js `checkReturn`) -> label/amount rows.
// The page layout isn't pinned down yet, so tables win and rawText label/amount pairs are the fallback.
import { writeFile } from "node:fs/promises";
import path from "node:path";

const AMOUNT = /^\(?-?\$?\s*\d[\d,]*(?:\.\d{1,2})?\)?$/;

export function parseAmount(text) {
  const s = String(text ?? "").trim();
  if (!AMOUNT.test(s)) return null;
  const n = Number(s.replace(/[()$,\s]/g, ""));
  if (!Number.isFinite(n)) return null;
  return /^\(.*\)$|^-/.test(s) ? -Math.abs(n) : n;
}

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
// Line numbers ("1a", "11") and bare years aren't labels.
const isLabel = (s) => /[a-z]/i.test(s) && !/^\d+[a-z]?$/i.test(String(s).trim()) && parseAmount(s) == null;

// Header/menu tables on the page carry stray numbers ("Help 5", "Tax Year 2025"); a summary has these lines.
const SUMMARY_LINE = /total income|adjusted gross income|taxable income|total tax/i;

// Federal Check return is label | 2025 | 2024 | DIFF. Take the latest year, never DIFF.
function yearColumnIndex(cells) {
  const years = cells
    .map((c, i) => {
      const y = Number((clean(c).match(/^(20\d{2})$/) || [])[1]);
      return Number.isFinite(y) ? { i, y } : null;
    })
    .filter(Boolean);
  if (!years.length) return null;
  return years.sort((a, b) => b.y - a.y)[0].i;
}

function pickAmount(cells, yearCol) {
  if (yearCol != null) {
    const n = parseAmount(cells[yearCol]);
    if (n != null) return n;
  }
  const amounts = cells.map((c) => parseAmount(c)).filter((n) => n != null);
  if (!amounts.length) return null;
  return amounts[0];
}

function tableRows(frames) {
  const rows = [];
  for (const frame of frames) {
    for (const table of frame.tables ?? []) {
      if (!(table.rows ?? []).some((cells) => cells.some((c) => SUMMARY_LINE.test(c)))) continue;
      const yearCol = (table.rows ?? []).map(yearColumnIndex).find((i) => i != null) ?? null;
      let section = table.caption || null;
      for (const cells of table.rows ?? []) {
        const filled = cells.map(clean).filter(Boolean);
        if (!filled.length) continue;
        const amount = pickAmount(cells.map(clean), yearCol);
        const label = filled.filter(isLabel).sort((x, y) => y.length - x.length)[0];
        if (amount != null && label && !/^diff$/i.test(label)) rows.push({ section, title: label, amount });
        else if (filled.length === 1 && isLabel(filled[0])) section = filled[0];
      }
    }
  }
  return rows;
}

function textRows(frames) {
  const rows = [];
  for (const frame of frames) {
    const lines = String(frame.rawText ?? "")
      .split("\n")
      .map((l) => l.replace(/\u00a0/g, " ").trim())
      .filter(Boolean);
    let section = null;
    let yearCol = null;
    for (let i = 0; i < lines.length; i++) {
      const parts = lines[i].split(/\t+| {2,}/).map(clean).filter(Boolean);
      const headerCol = yearColumnIndex(parts);
      if (headerCol != null) yearCol = headerCol;
      const amount = parts.length > 1 ? pickAmount(parts, yearCol) : null;
      const label = parts.find(isLabel);
      if (amount != null && label && !/^diff$/i.test(label)) {
        rows.push({ section, title: label, amount });
      } else if (isLabel(lines[i]) && parseAmount(lines[i + 1]) != null) {
        rows.push({ section, title: clean(lines[i]), amount: parseAmount(lines[i + 1]) });
        i++;
      } else if (isLabel(lines[i]) && lines[i].length <= 60) {
        section = clean(lines[i]);
      }
    }
  }
  return rows;
}

export function pcSummaryRows(frames = []) {
  const rows = tableRows(frames);
  if (rows.length) return rows;
  return frames.some((f) => SUMMARY_LINE.test(f.rawText ?? "")) ? textRows(frames) : [];
}

/** Rows from a dump's checkReturn record; prefers the opened federal summary over the landing page. */
export function pcFederalSummaryRows(checkReturn) {
  return pcSummaryRows(checkReturn?.federalSummary ?? checkReturn?.checkReturn ?? []);
}

/** [{ state, label, rows }] for each state summary button captured after the federal one. */
export function pcStateSummaries(checkReturn, stateNames) {
  const byName = Object.entries(stateNames).sort((a, b) => b[1].length - a[1].length);
  return (checkReturn?.stateSummaries ?? []).map((s) => {
    const hit = byName.find(([, name]) => new RegExp(`\\b${name}\\b`, "i").test(s.label));
    return { state: hit?.[0] ?? null, label: s.label, rows: pcSummaryRows(s.frames) };
  });
}

const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export function pcFederalSummaryCsv(rows) {
  return ["section,title,amount", ...rows.map((r) => [r.section, r.title, r.amount].map(csvCell).join(","))].join("\n") + "\n";
}

/** Writes pc-federal-summary.csv and pc-state-summary-<ST>.csv from a dump's Check return capture. */
export async function writePcCheckReturnSummaries(dump, destDir, stateNames) {
  const out = { federal: 0, states: [], error: dump?.checkReturn?.error ?? (!dump?.checkReturn && "no checkReturn") };
  if (!dump?.checkReturn || dump.checkReturn.error) return out;
  const federal = pcFederalSummaryRows(dump.checkReturn);
  if (federal.length) {
    await writeFile(path.join(destDir, "pc-federal-summary.csv"), pcFederalSummaryCsv(federal));
    out.federal = federal.length;
  }
  for (const st of pcStateSummaries(dump.checkReturn, stateNames)) {
    out.states.push({ state: st.state, label: st.label, rows: st.rows.length });
    if (st.state && st.rows.length) {
      await writeFile(path.join(destDir, `pc-state-summary-${st.state}.csv`), pcFederalSummaryCsv(st.rows));
    }
  }
  return out;
}
