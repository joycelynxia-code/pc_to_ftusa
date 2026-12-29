#!/usr/bin/env node
// Turn a raw ProConnect screen dump (pc_dump.json) into the payload shape
// fill.js expects (source: proconnect, profile.client / f1099r / …), with
// SSN, residential street, phone, IP PIN, and bank numbers replaced.
//
//   npm run extract                  # latest scrape/output dump
//   npm run extract -- <dump.json>   # explicit dump; scrape files are never rewritten

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SINGLE_INSTANCE, SKIP_SCREEN as DICT_SKIP_SCREEN, entryOf, formOf, recapturedScreens } from "../mapping/build-pc-dictionary.js";
import { pcFederalSummaryRows, pcStateSummaries, writePcCheckReturnSummaries } from "./pc-federal-summary.js";
import { US_STATE_CODE_TO_NAME } from "./us-states.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRAPE_OUT = path.join(ROOT, "scrape", "output");

function scrapeDumpFiles() {
  if (!existsSync(SCRAPE_OUT)) return [];
  return readdirSync(SCRAPE_OUT)
    .filter((n) => /^proconnect_(dump|manual)_.*\.json$/.test(n))
    .map((n) => path.join(SCRAPE_OUT, n))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
}

export function latestScrapeDump() {
  return scrapeDumpFiles()[0] ?? null;
}

export function dumpForAprilId(aprilId) {
  if (!aprilId) return null;
  const named = path.join(ROOT, "dumps", `${aprilId}.json`);
  if (existsSync(named)) return named;
  // A full scrape is the primary; a newer manual capture (a few screens) is only a supplement.
  const files = scrapeDumpFiles();
  const manual = (f) => /proconnect_manual_/.test(path.basename(f));
  for (const file of [...files.filter((f) => !manual(f)), ...files.filter(manual)]) {
    try {
      if (JSON.parse(readFileSync(file, "utf8")).meta?.aprilId === aprilId) return file;
    } catch {
      /* skip unreadable dumps */
    }
  }
  const namedScrape = path.join(SCRAPE_OUT, `${aprilId}.json`);
  if (existsSync(namedScrape)) return namedScrape;
  return null;
}

export function supplementalDumpsForAprilId(aprilId, primaryPath) {
  if (!aprilId) return [];
  const primary = path.resolve(primaryPath);
  const namedScrape = path.join(SCRAPE_OUT, `${aprilId}.json`);
  return existsSync(namedScrape) && path.resolve(namedScrape) !== primary ? [namedScrape] : [];
}

export function mergeDumpScreens(primary, extras) {
  const byKey = new Map();
  for (const dump of [primary, ...extras]) {
    for (const s of dump.screens ?? []) {
      if (s?.key) byKey.set(s.key, s);
    }
  }
  return { ...primary, screens: [...byKey.values()] };
}

const MONEY = /^-?[\d,]+(?:\.\d+)?$/;

function money(v) {
  if (v == null || v === "" || v === true || v === false) return undefined;
  const s = String(v).replace(/,/g, "").trim();
  if (!MONEY.test(s)) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

function fieldVal(f) {
  if (f.type === "checkbox") return f.checked === true ? true : f.checked === false ? false : null;
  const v = f.displayValue ?? f.value;
  if (v == null || v === "" || v === "Select") return null;
  return v;
}

function byId(screen) {
  const map = new Map();
  for (const f of screen.fields ?? []) {
    const id = f.attributes?.id;
    if (id) map.set(id, fieldVal(f));
  }
  return map;
}

function mergedById(screens) {
  const map = new Map();
  for (const s of screens ?? []) {
    for (const [k, v] of byId(s)) {
      if (v != null && v !== "") map.set(k, v);
    }
  }
  return map;
}

function code1(display) {
  const s = String(display ?? "").trim();
  const m = s.match(/^([A-Z0-9]+)\s*=/) || s.match(/^([A-Z]{1,2})$/);
  return m ? m[1] : undefined;
}

function ownerFromTs(v) {
  if (v === "2" || v === 2) return "spouse";
  if (v === "1" || v === 1) return "taxpayer";
  return "taxpayer";
}

// 1099-R boxes 14-16 as April's state_input_form_info rows (FTUSA's stateRows subRepeat). The state grid
// holds one row per state (idx-N); box 14 on the main form is the first row's withholding when the grid lacks it.
function stateRows1099r(m) {
  const rows = [];
  for (let i = 0; i < 4; i++) {
    const cell = (n) => m.get(`OSIInPlaceGrid2-${n}-input-idx-${i}`);
    const row = {
      state: cell(340) || undefined,
      issuer_state_id_number: cell(343) || undefined,
      state_tax_withheld: money(cell(337)) ?? (i === 0 ? money(m.get("field-OSICtrlE128-267-label")) : undefined),
      state_amount: money(cell(346)),
    };
    if (Object.values(row).some((v) => v != null && v !== "")) rows.push(row);
  }
  return rows;
}

function filled(v) {
  return v != null && v !== "";
}

// Box 15–17: e-file grid (idx-N) plus the State and Local tax inputs, which hold
// the real box 16/17 amounts when the grid's [Override] cells are blank.
function stateRowsW2(s, box1Wages) {
  const m = byId(s);
  const tax17 = money(m.get("field-OSICtrlE169-665-label")) ?? gridAmount(s, /\(17\)\s*state income tax/i);
  const wages16 = money(m.get("field-OSICtrlE168-662-label")) ?? gridAmount(s, /\(16\)\s*state wages/i);
  const employerStateId = m.get("field-OSIText_1-32-81-82");
  const split = w2MultistateSplit(s);
  const rows = [];
  for (let i = 0; i < 4; i++) {
    const cell = (n) => m.get(`OSIInPlaceGrid4-${n}-input-idx-${i}`);
    const state = cell(1862) || undefined;
    // With a box 17 breakdown, the box 17 input is the all-state total, not row 0's tax.
    const tax = money(cell(1871)) ?? (state && split?.taxByState[state] != null ? split.taxByState[state] : undefined) ?? (i === 0 && !split?.taxByState.any ? tax17 : undefined);
    const wages = money(cell(1868)) ?? (i === 0 ? wages16 : undefined);
    if (!filled(tax) && !filled(wages) && !state) continue;
    // No box 16: the state's own box 1 breakdown rows (ME 1,154); a state without rows gets the federal wages.
    const stateWages = wages ?? (split ? split.stateOnlyWages[state] ?? split.federalWages ?? box1Wages : box1Wages);
    rows.push({
      state,
      issuer_state_id_number: cell(1865) || (i === 0 ? employerStateId : undefined) || undefined,
      state_amount: stateWages,
      state_tax_withheld: tax,
    });
  }
  return rows;
}

// Rows of a field's count-badge breakdown (scrape captureAddonDetails), found by modal title.
function addonBreakdown(s, titleRe) {
  const dialog = (s.addonDetails ?? []).flatMap((a) => a.dialogs ?? []).find((d) => titleRe.test(d.title ?? ""));
  if (!dialog) return null;
  const headers = (dialog.headers ?? []).map((h) => String(h).trim().toUpperCase());
  const col = (row, test) => {
    const i = headers.findIndex(test);
    const v = i >= 0 ? String(row[i] ?? "").trim() : "";
    return v === "Select" ? "" : v;
  };
  const seen = new Set();
  const rows = [];
  for (const input of dialog.inputs ?? []) {
    const row = input.row ?? [];
    const key = row.join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    const out = {
      amount: money(col(row, (h) => h === "AMOUNT")),
      state: col(row, (h) => h === "STATE" || h === "(15) STATE").toUpperCase() || undefined,
      source: col(row, (h) => h === "SOURCE").toUpperCase() || undefined,
      stateId: col(row, (h) => /STATE EMPLOYER ID/.test(h)) || undefined,
    };
    if (out.amount != null || out.stateId) rows.push(out);
  }
  return rows;
}

// Multistate W-2: box 1 rows with source S are state-only wages (kept out of federal, added to that
// state); box 17 rows give each state's withholding.
function w2MultistateSplit(s) {
  const box1 = addonBreakdown(s, /^\(1\)\s*wages/i);
  const box17 = addonBreakdown(s, /^\(17\)\s*state income tax/i);
  if (!box1?.length && !box17?.length) return null;
  const sum = (rows) => rows.reduce((t, r) => t + (r.amount ?? 0), 0);
  const stateOnlyWages = {};
  for (const r of box1 ?? []) if (r.source === "S" && r.state) stateOnlyWages[r.state] = (stateOnlyWages[r.state] ?? 0) + (r.amount ?? 0);
  const taxByState = { any: false };
  for (const r of box17 ?? []) {
    if (!r.state || r.amount == null) continue;
    taxByState[r.state] = (taxByState[r.state] ?? 0) + r.amount;
    taxByState.any = true;
  }
  return {
    federalWages: box1?.length ? sum(box1.filter((r) => r.source !== "S")) : undefined,
    stateOnlyWages,
    taxByState,
  };
}

function localRowsW2(s) {
  const m = byId(s);
  const tax19 = money(m.get("field-OSICtrlE171-671-label")) ?? gridAmount(s, /\(19\)\s*local income tax/i);
  const wages18 = money(m.get("field-OSICtrlE170-668-label")) ?? gridAmount(s, /\(18\)\s*local wages/i);
  // NY W-2s take NYC box 19 on their own row; the grid's (19) is only an override and the locality reads "NY".
  const nycTax = money(m.get("field-OSICtrlE88-1581-label"));
  const rows = [];
  for (let i = 0; i < 4; i++) {
    const cell = (n) => m.get(`OSIInPlaceGrid4-${n}-input-idx-${i}`);
    const nyc = i === 0 && filled(nycTax);
    const tax = money(cell(1877)) ?? (i === 0 ? tax19 ?? nycTax : undefined);
    const wages = money(cell(1874)) ?? (i === 0 ? wages18 : undefined);
    const name = (nyc && /^(NY)?$/i.test(cell(1880) ?? "") ? "NYC" : cell(1880)) || undefined;
    if (!filled(tax) && !filled(wages) && !filled(name)) continue;
    rows.push({
      local_amount: wages,
      local_tax_withheld: tax,
      locality_raw_name: name,
    });
  }
  return rows;
}

function screen(dump, key) {
  return dump.screens.find((s) => s.key === key);
}

function isBackNavKey(key) {
  return /Back to /i.test(key ?? "");
}

export function issuerNameFromSchDDescription(description) {
  const s = String(description ?? "").trim();
  return s.match(/^(.+?)\s+(ST|LT)\b/i)?.[1]?.trim() || s;
}

function resolveNegOne(raw, fallback) {
  if (raw === -1) return fallback;
  return raw;
}

function schDOn(v) {
  return v === true || v === "true" || v === 1 || v === "1";
}

function schDReported8949(raw, longTerm) {
  if (raw == null || raw === "") return null;
  const n = String(raw).trim().match(/^(\d)/)?.[1];
  if (n == null) return null;
  if (n === "2" || n === "5") return longTerm ? "F" : "C";
  if (n === "1" || n === "4") return longTerm ? "E" : "B";
  return longTerm ? "D" : "A";
}

function schDAdjustments(m, { gainLoss, loss, gain }) {
  const out = [];
  const push = (code, raw, fallback) => {
    const amt = resolveNegOne(money(raw), fallback);
    if (amt == null && !schDOn(raw)) return;
    if (amt === 0) return;
    out.push(amt == null ? { code } : { code, amt });
  };
  push("B", m.get("field-OSIText242-306-591-592"), loss);
  push("D", m.get("field-OSIText165-322-609-610"), gainLoss);
  push("O", m.get("field-OSIText244-304-617-618"), gainLoss);
  push("X", m.get("field-OSIText245-302-613-614"), gain);
  if (schDOn(m.get("OSICheckBox84-433"))) out.push({ code: "N" });
  if (schDOn(m.get("OSICheckBox31-387"))) out.push({ code: "T" });
  return out;
}

function valuedFieldCount(s) {
  return (s.fields ?? []).filter((f) => {
    const v = f.displayValue ?? f.value;
    return f.checked === true || (v != null && v !== "" && v !== "Select");
  }).length;
}

// 0.3 dumps used "Form > Details #1"; 0.6.2 uses "Form > Details > … > Entry #1".
// "Back to {form}" crumbs reuse Entry #1 with an empty landing page — skip them.
function detailScreens(dump, formTitle, { kind } = {}) {
  const byN = new Map();
  for (const s of dump.screens ?? []) {
    if (s.supersededBy) continue;
    const key = s.key ?? "";
    if (!key.startsWith(formTitle) || isBackNavKey(key)) continue;
    const isStmt = /Income Statement/.test(key);
    if (kind === "incomeStatement" ? !isStmt : isStmt) continue;
    const m = key.match(/Entry #(\d+)$/) || key.match(/Details #(\d+)$/);
    if (!m) continue;
    const n = Number(m[1]);
    const prev = byN.get(n);
    if (!prev || valuedFieldCount(s) > valuedFieldCount(prev)) byN.set(n, s);
  }
  return [...byN.entries()].sort((a, b) => a[0] - b[0]).map(([, screen]) => screen);
}

// One S-corp K-1 spans Details chunks (Part I/II, income, line 17, 199A); merge by Entry #.
function entryScreenGroups(dump, formTitle) {
  const byEntry = new Map();
  for (const s of dump.screens ?? []) {
    if (s.supersededBy) continue;
    const key = s.key ?? "";
    if (!key.startsWith(formTitle) || isBackNavKey(key)) continue;
    const m = key.match(/Entry #(\d+)$/) || key.match(/Details #(\d+)$/);
    if (!m) continue;
    const n = Number(m[1]);
    if (!byEntry.has(n)) byEntry.set(n, []);
    byEntry.get(n).push(s);
  }
  return [...byEntry.entries()].sort((a, b) => a[0] - b[0]).map(([, screens]) => screens);
}

// One 1099-MISC/NEC per Details tab (CARE USA, Ipas). Entry # groups collapse
// different payers that share Entry #1; the "Add" tab is a blank-row duplicate.
function tabScreenGroups(dump, formTitle) {
  const byTab = new Map();
  for (const s of dump.screens ?? []) {
    if (s.supersededBy) continue;
    const key = s.key ?? "";
    if (!key.startsWith(formTitle) || isBackNavKey(key)) continue;
    const m = key.match(/> Details > (.+?) > (?:Entry|Details) #(\d+)$/);
    if (!m || /^add$/i.test(m[1].trim())) continue;
    // Group by the payer tab plus entry number, so CARE USA and Ipas stay two forms. Scraped keys put
    // the chunk ("Details") in the middle and the payer in detailsTabName; some keys carry the payer there.
    const middle = m[1].trim();
    const tab = String(s.detailsTabName ?? s.detailsTabLabel ?? (/^details$/i.test(middle) ? "" : middle)).trim();
    const group = `${m[2]}|${tab}`;
    if (!byTab.has(group)) byTab.set(group, []);
    byTab.get(group).push(s);
  }
  return [...byTab.entries()].sort((a, b) => parseInt(a[0], 10) - parseInt(b[0], 10)).map(([, screens]) => screens);
}

function payerKey(s) {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function qeVal(screen, cell, i) {
  const m = byId(screen);
  return m.get(`field-QuickEntry-cell${cell}-input-idx-${i}-label`)
    ?? m.get(`QuickEntry-cell${cell}-input-idx-${i}`);
}

function qeIndexes(screen) {
  const idxs = new Set();
  for (const f of screen?.fields ?? []) {
    const n = (f.attributes?.id ?? "").match(/QuickEntry-.*idx-(\d+)/)?.[1];
    if (n != null) idxs.add(Number(n));
  }
  return [...idxs].sort((a, b) => a - b);
}

function overlayMissing(row, extra) {
  const out = { ...row };
  for (const [k, v] of Object.entries(extra)) {
    if (v == null || v === "") continue;
    if (out[k] == null || out[k] === "") out[k] = v;
  }
  return out;
}

export function f1099divFrom(dump) {
  const divQuick = screen(dump, "Dividend Income (1099-DIV)");
  const details = detailScreens(dump, "Dividend Income (1099-DIV)");
  const byPayer = new Map();
  for (const s of details) {
    const payer = payerKey(byId(s).get("OSIEdit60-60"));
    if (!payer) continue;
    const prev = byPayer.get(payer);
    if (!prev || valuedFieldCount(s) > valuedFieldCount(prev)) byPayer.set(payer, s);
  }
  const fromDetails = (s, ownerHint) => {
    const m = byId(s);
    return {
      payer: m.get("OSIEdit60-60"),
      owner: ownerHint ?? ownerFromTs("1"),
      box1a_ordinary_dividends: money(m.get("field-OSICtrlE24-187-label")),
      box1b_qualified_dividends: money(m.get("field-OSICtrlE3-163-label")),
      box2a_total_capital_gain: money(m.get("field-OSICtrlE4-166-label")),
      box7_foreign_tax_paid: money(m.get("field-OSIText16-498-569-570")),
      box4_federal_withholding: money(m.get("field-OSICtrlE11-321-label")),
      state_withholding: money(m.get("field-OSICtrlE12-324-label")),
      foreign_income_category: m.get("OSIEdit31-547-548") || undefined,
    };
  };
  const qeRows = [];
  for (const i of qeIndexes(divQuick)) {
    const payer = qeVal(divQuick, 2, i);
    const box1a = money(qeVal(divQuick, 4, i));
    if (!payer && box1a == null) continue;
    const owner = ownerFromTs(qeVal(divQuick, 3, i));
    const match = byPayer.get(payerKey(payer));
    qeRows.push(overlayMissing({
      payer,
      owner,
      box1a_ordinary_dividends: box1a,
      box1b_qualified_dividends: money(qeVal(divQuick, 5, i)),
      box2a_total_capital_gain: money(qeVal(divQuick, 6, i)),
    }, match ? fromDetails(match, owner) : {}));
  }
  if (qeRows.length) return qeRows;
  return details.map((s, i) => {
    const ownerCell = (divQuick?.fields ?? []).find((f) => f.attributes?.id === `QuickEntry-cell3-input-idx-${i}`);
    return fromDetails(s, ownerFromTs(ownerCell ? fieldVal(ownerCell) : "1"));
  });
}

export function f1099miscFrom(dump) {
  const groups = tabScreenGroups(dump, "SS Benefits, Alimony, Misc. Income");
  const miscGroups = groups.length ? groups : entryScreenGroups(dump, "SS Benefits, Alimony, Misc. Income");
  const miscScreens = miscGroups.length
    ? miscGroups
    : [[screen(dump, "SS Benefits, Alimony, Misc. Income")]];
  return miscScreens
    .map((group) => {
      const m = mergedById((group ?? []).filter(Boolean));
      if (!m.get("OSIEdit19-141")) return null;
      return {
        payer: m.get("OSIEdit19-141"),
        payer_ein: m.get("OSIEdit10-139-taxid") || undefined,
        payer_address: {
          street: m.get("OSIEdit4-129") || undefined,
          city: m.get("OSIEdit31-173") || undefined,
          state: m.get("OSIEdit32-175-176") || undefined,
          zip: m.get("OSIEdit33-178") || undefined,
        },
        owner: m.get("OSICheckBox11-318") === true ? "spouse" : "taxpayer",
        box1_nonemployee_compensation: money(m.get("field-OSIText3-439-459-460")),
        box3_other_income: money(m.get("field-OSIText56-347-402-403")),
        schedule_c: m.get("OSIEdit121-313-314") || undefined,
      };
    })
    .filter(Boolean);
}

function filingStatusFrom(display) {
  const s = String(display ?? "");
  if (/married filing jointly/i.test(s)) return "MFJ";
  if (/married filing separately/i.test(s)) return "MFS";
  if (/head of household/i.test(s)) return "HOH";
  if (/qualifying/i.test(s)) return "QSS";
  if (/single/i.test(s)) return "SINGLE";
  return { 1: "SINGLE", 2: "MFJ", 3: "MFS", 4: "HOH", 5: "QSS" }[s.match(/^(\d+)/)?.[1]] ?? "MFJ";
}

function selectText(v) {
  const s = String(v ?? "").trim();
  if (!s) return undefined;
  const m = s.match(/^[A-Z0-9]+\s*=\s*(.+)$/i);
  return m ? m[1].trim() : s;
}

function cleanRow(row) {
  return String(row ?? "")
    .replace(/\s*\(Click on button to expand\)\s*/i, "")
    .replace(/\s*\[(?:Adjust|Override)\]\s*/g, "")
    .trim();
}

function isPriorYearCol(col) {
  return /prior year|\(PYA\)/i.test(col ?? "");
}

function setPath(obj, path, value) {
  const parts = path.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    cur[parts[i]] ??= {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

export const SCH_C_INCOME_ROWS = {
  "Gross receipts or sales": "income.total_gross_receipts_amount",
  "Gross receipts or sales included in Form 1099-NEC, 1099-MISC, or Form 1099-K": "income.total_gross_receipts_amount",
  "Returns and allowances": "income.returns_and_allowances_amount",
  "Other income": "income.other_income_info.amount",
};

export const SCH_C_EXPENSE_ROWS = {
  Advertising: "advertising_amount",
  "Commissions and fees": "commissions_and_fees_amount",
  "Contract labor": "contract_labor_amount",
  "Employee benefit programs": "employee_benefit_program_amount",
  "Insurance (other than health)": "insurance_amount",
  Insurance: "insurance_amount",
  "Mortgage interest": "interest.mortgage_interest_paid_banks_amount",
  "Other interest": "interest.other_interest_expense_amount",
  "Legal and professional services": "legal_and_professional_service_amount",
  "Legal and professional": "legal_and_professional_service_amount",
  "Office expense": "office_expenses_amount",
  "Office expenses": "office_expenses_amount",
  "Rent or lease — vehicles, machinery, and equipment": "rental.machinery_and_equipment_rent_amount",
  "Rent or lease (vehicles, machinery, equipment)": "rental.machinery_and_equipment_rent_amount",
  "Rent or lease — other business property": "rental.other_business_property_rent_amount",
  "Repairs and maintenance": "repairs_and_maintenance_amount",
  Supplies: "supplies_expense_amount",
  "Taxes and licenses": "taxes_licenses_amount",
  Travel: "travel_amount",
  Meals: "meals.other_meals_expense_amount",
  Utilities: "utilities_amount",
  "Wages (less employment credits)": "wages_amount",
  Wages: "wages_amount",
  // PC Details income statement rows, by the Schedule C line they print on.
  Accounting: "legal_and_professional_service_amount",
  Commissions: "commissions_and_fees_amount",
  "Mortgage - banks, etc. (1098)": "interest.mortgage_interest_paid_banks_amount",
  "Vehicles, machinery, equipment": "rental.machinery_and_equipment_rent_amount",
  Repairs: "repairs_and_maintenance_amount",
  "Real estate taxes": "taxes_licenses_amount",
  "Payroll taxes": "taxes_licenses_amount",
  "Sales tax included in gross receipts": "taxes_licenses_amount",
  "Meals in full (50%)": "meals.other_meals_expense_amount",
  "Total wages": "wages_amount",
};

// Three PC rows are all labeled "Other"; each is the 16b / 20b / 23 sub-line of the row block above it.
const SCH_C_OTHER_ROW_IDS = {
  "field-OSICtrlE50-886-label": "interest.other_interest_expense_amount",
  "field-OSICtrlE55-923-label": "rental.other_business_property_rent_amount",
  "field-OSICtrlE59-976-label": "taxes_licenses_amount",
};

// Not Part II expenses FTUSA takes on Business Expenses: COGS, depreciation and vehicles have
// their own screens; the 8941 reduction lowers insurance rather than adding an expense.
const SCH_C_NON_EXPENSE_SECTIONS = new Set(["Cost of Goods Sold", "Depreciation, Depletion, & Amortization"]);
const SCH_C_NON_EXPENSE_ROWS = new Set(["Health insurance premiums reduction for Form 8941 credit"]);

function addPath(obj, path, value) {
  const parts = path.split(".");
  let cur = obj;
  for (const p of parts.slice(0, -1)) cur = cur[p] ??= {};
  const leaf = parts[parts.length - 1];
  cur[leaf] = (cur[leaf] ?? 0) + value;
}

function incomeStatementFromGrid(s) {
  if (!s) return undefined;
  const out = {};
  const other = [];
  for (const f of s.fields ?? []) {
    const g = f.grid;
    if (!g?.row || g.column !== "Federal") continue;
    const n = money(fieldVal(f));
    if (n == null) continue;
    const row = cleanRow(g.row);
    if (g.section === "Income" || SCH_C_INCOME_ROWS[row]) {
      const path = SCH_C_INCOME_ROWS[row];
      if (path) {
        const parts = path.split(".");
        const existing = parts.reduce((acc, key) => acc?.[key], out);
        if (existing == null) setPath(out, path, n);
      }
      continue;
    }
    if (SCH_C_NON_EXPENSE_SECTIONS.has(g.section) || SCH_C_NON_EXPENSE_ROWS.has(row)) continue;
    if (row === "Car and truck expenses") {
      addPath(out, "expenses.car_and_truck_amount", n);
      continue;
    }
    const exp = SCH_C_OTHER_ROW_IDS[f.attributes?.id] ?? SCH_C_EXPENSE_ROWS[row];
    if (exp) {
      addPath(out, `expenses.${exp}`, n);
      continue;
    }
    other.push({ description: row, amount: n });
  }
  if (other.length) setPath(out, "expenses.other_expenses", other);
  return Object.keys(out).length ? out : undefined;
}

function extractDependent(s) {
  const m = byId(s ?? { fields: [] });
  if (!m.get("US-301-2-input")) return null;
  return {
    first_name: m.get("US-301-2-input"),
    last_name: m.get("US-301-3-input"),
    dob: m.get("US-301-5-input"),
    ssn: m.get("US-301-8-taxid"),
    relationship: m.get("US-301-9-309"),
    months_lived_at_home: money(m.get("US-301-10-input")),
    type: selectText(m.get("US-301-11-310")),
    eic: selectText(m.get("US-301-12-311")),
    child_tax_credit: selectText(m.get("US-301-13-312")),
    claimed_by: selectText(m.get("US-301-14-313")),
  };
}

function gridAmount(s, rowRe, { columnRe } = {}) {
  for (const f of s?.fields ?? []) {
    const g = f.grid;
    if (!g?.row || isPriorYearCol(g.column)) continue;
    if (columnRe && !columnRe.test(g.column ?? "")) continue;
    if (!rowRe.test(cleanRow(g.row))) continue;
    const n = money(fieldVal(f));
    if (n != null) return n;
  }
  return undefined;
}

const ROW_17V = /\(17\s*V\)|\b17V\b|section 199A:\s*statements?\s*A/i;

const K1_SCORP_BOXES = [
  { re: /^\(1\)\s/, path: "ordinary_income_amt" },
  { re: /^\(2\)\s/, path: "net_rental_income_amt" },
  { re: /^\(3\)\s/, path: "other_rental_income_amt" },
  { re: /^\(4\)\s/, path: "interest_income_amt" },
  { re: /^\(5a\)\s/i, path: "ordinary_dividends_amt" },
  { re: /^\(5\)\s/, path: "ordinary_dividends_amt" },
  { re: /^\(5b\)\s/i, path: "qualified_dividends_amt" },
  { re: /^\(7\)\s/, path: "net_short_term_capital_gain_loss_amt" },
  { re: /^\(8a\)\s/i, path: "net_long_term_capital_gain_loss_amt" },
  { re: /^\(8\)\s/, path: "net_long_term_capital_gain_loss_amt" },
  { re: /^\(11\)\s/, path: "section179_deduction_amt" },
];

const QBI_STATEMENT_ROWS = [
  { re: /ord(?:inary|\.)?\s*bus(?:iness|\.)?\s*inc/i, code: "CODE_Z_QBI" },
  { re: /rental income/i, code: "CODE_Z_RENTAL" },
  { re: /royalty income/i, code: "CODE_Z_ROYALTY" },
  { re: /(?:section|sec\.?)\s*1231/i, code: "CODE_Z_1231" },
  { re: /other income/i, code: "CODE_Z_OTHER_INCOME" },
  { re: /(?:section|sec\.?)\s*179/i, code: "CODE_Z_179" },
  { re: /other deductions?/i, code: "CODE_Z_OTHER_DED" },
  { re: /w-?2 wages/i, code: "CODE_Z_W2_WAGES_PAID" },
  { re: /unadjusted basis|\bubia\b/i, code: "CODE_Z_UNADJ_BASIS" },
  { re: /reit dividends?/i, code: "CODE_Z_REIT" },
];

function fieldRow(f) {
  return cleanRow(f.grid?.row || f.label || "");
}

function eachField(screens, fn) {
  for (const s of screens) for (const f of s.fields ?? []) fn(f, s);
}

function isNumberedK1Box(row) {
  return /^\(\d+[A-Z]?\)/.test(row) && !ROW_17V.test(row);
}

function firstLabeled(screens, re) {
  let found;
  eachField(screens, (f) => {
    if (found != null || f.type === "select") return;
    if (!re.test(fieldRow(f)) && !re.test(f.label || "")) return;
    const v = fieldVal(f);
    if (v == null || v === "") return;
    found = v;
  });
  return found;
}

function sCorpOwner(screens) {
  let owner = "taxpayer";
  eachField(screens, (f) => {
    if (f.type !== "radio" || !f.checked) return;
    const label = String(f.label || "");
    if (/^spouse$/i.test(label)) owner = "spouse";
    else if (/^joint$/i.test(label)) owner = "joint";
    else if (/^taxpayer$/i.test(label)) owner = "taxpayer";
  });
  return owner;
}

function sCorp17V(screens) {
  let nonempty = false;
  let amt;
  eachField(screens, (f) => {
    if (isPriorYearCol(f.grid?.column)) return;
    if (!ROW_17V.test(fieldRow(f)) && !ROW_17V.test(f.label || "")) return;
    const v = fieldVal(f);
    if (v == null || v === "" || v === false) return;
    nonempty = true;
    amt ??= money(v);
  });
  return { nonempty, amt };
}

function sCorpBoxes(screens) {
  const out = {};
  eachField(screens, (f) => {
    if (isPriorYearCol(f.grid?.column)) return;
    const row = fieldRow(f);
    for (const { re, path } of K1_SCORP_BOXES) {
      if (!re.test(row)) continue;
      const n = money(fieldVal(f));
      if (n != null) out[path] ??= n;
      break;
    }
  });
  return out;
}

function sCorpQbiStatement(screens) {
  const amounts = {};
  let sstb;
  eachField(screens, (f) => {
    if (isPriorYearCol(f.grid?.column)) return;
    const row = fieldRow(f);
    const label = f.label || "";
    if (/specified service|\bsstb\b/i.test(row) || /specified service|\bsstb\b/i.test(label)) {
      if (f.type === "checkbox") sstb = f.checked === true;
      else if (/^yes$/i.test(String(f.displayValue ?? f.value ?? ""))) sstb = true;
      else if (/^no$/i.test(String(f.displayValue ?? f.value ?? ""))) sstb = false;
      return;
    }
    if (!row || isNumberedK1Box(row)) return;
    for (const { re, code } of QBI_STATEMENT_ROWS) {
      if (!re.test(row)) continue;
      const n = money(fieldVal(f));
      if (n != null) amounts[code] ??= n;
      break;
    }
  });
  return { amounts, sstb };
}

export function sCorpK1From(dump) {
  return entryScreenGroups(dump, "S-Corp Info (1120S K-1)")
    .map((screens) => {
      const m = byId({ fields: screens.flatMap((s) => s.fields ?? []) });
      const name = m.get("OSIEdit547-24") || firstLabeled(screens, /^name of s corporation$/i);
      const ein = m.get("OSIEdit546-22-taxid") || firstLabeled(screens, /employer identification number/i);
      const boxes = sCorpBoxes(screens);
      const qbi = sCorpQbiStatement(screens);
      const v17 = sCorp17V(screens);
      const statementFilled = Object.keys(qbi.amounts).length > 0 || qbi.sstb === true;
      const has17V = v17.nonempty || statementFilled;
      const other_information = [];
      if (has17V) {
        other_information.push({ code: "CODE_V_QBI", amt: v17.amt ?? qbi.amounts.CODE_Z_QBI });
      }
      for (const [code, amt] of Object.entries(qbi.amounts)) other_information.push({ code, amt });
      return {
        k1_type: "S_CORPORATION",
        issuer_name: name,
        owner: sCorpOwner(screens),
        input_form_addressing_info: {
          issuer: { name, tin_tax_identification_number: ein },
        },
        ...boxes,
        ...(qbi.sstb ? { qualified_business_income_deduction_info: { qbi_category: "SSTB" } } : {}),
        ...(other_information.length ? { other_information } : {}),
      };
    })
    .filter((k) => k.issuer_name || k.input_form_addressing_info?.issuer?.tin_tax_identification_number);
}

// 1065 K-1s in the April k1_forms shape FTUSA's partnership screens read, built from each
// Partnership Info entry's dictionary-keyed values (profile.pc_items.k1_partnership[n]._keyed).
const K1P = "k1_partnership.";
const K1P_QBI_CODES = {
  ord_bus_inc_loss: "CODE_Z_QBI",
  rental_inc_loss: "CODE_Z_RENTAL",
  royalty_inc_loss: "CODE_Z_ROYALTY",
  sec_1231_gain_loss: "CODE_Z_1231",
  other_inc_loss: "CODE_Z_OTHER_INCOME",
  sec_179_deduction: "CODE_Z_179",
  other_deductions: "CODE_Z_OTHER_DED",
  w_2_wages: "CODE_Z_W2_WAGES_PAID",
  ubia: "CODE_Z_UNADJ_BASIS",
};

export function partnershipK1From(items, dump) {
  const groups = dump ? entryScreenGroups(dump, "Partnership Info (1065 K-1)") : [];
  const n = Math.max(items?.length ?? 0, groups.length);
  return Array.from({ length: n }, (_, i) => {
      const keyed = items?.[i]?._keyed ?? {};
      const screens = groups[i] ?? [];
      const scr = { fields: screens.flatMap((s) => s.fields ?? []) };
      const v = (key) => keyed[K1P + key];
      const g = (re) => gridAmount(scr, re, { columnRe: /^federal/i });
      // PC splits several boxes into nonpassive/passive (or bank/U.S.) lines; the K-1 box is their sum.
      const sum = (...keys) => {
        const vals = keys.map(v).filter((x) => typeof x === "number");
        return vals.length ? vals.reduce((a, b) => a + b, 0) : undefined;
      };
      const codes = (pairs) => pairs.filter(([, amt]) => typeof amt === "number" && amt !== 0).map(([code, amt]) => ({ code, amt }));
      const name = v("info.how_to_import_k_1.name_of_partnership") || firstLabeled(screens, /^name of partnership$/i);
      const ein = v("info.part_i_information.employer_identification_number__how_to_import_k_1")
        || firstLabeled(screens, /employer identification number/i);
      const nonpassive = v("info.part_ii_information.not_a_passive_activity") === true;
      const activeRental = v("info.part_ii_information.actively_participated_in_real_estate") === true;
      const gpTotal = v("lines_1_10.part_iii_lines_1_10.4_total_guaranteed_payments_nonpassive") ?? g(/^\(4\)\s/);
      const gpCapital = v("lines_11_20.line_20_21_other.portion_of_guaranteed_payments_received_for_use");
      const seEarnings = v("lines_11_20.17b_adjusted_gain_or.14a_net_earnings_from_self_employment") ?? g(/^\(14A\)\s/i);
      const passiveCarryover = ["ordinary_or_rental_loss", "section_1231_loss", "short_term_capital_loss"]
        .some((row) => Boolean(Number(v(`passive_c_o.regular.${row}`))));
      const qbi = Object.entries(K1P_QBI_CODES).map(([row, code]) => [code, v(`lines_11_20.20z_section_199a.${row}`)]);
      return {
        k1_type: "PARTNERSHIP",
        issuer_name: name,
        owner: v("info.part_ii_information.spouse") ? "spouse"
          : v("info.part_ii_information.joint") ? "joint"
          : screens.length ? sCorpOwner(screens) : "taxpayer",
        input_form_addressing_info: { issuer: { name, tin_tax_identification_number: ein } },
        is_final: v("info.how_to_import_k_1.delete_next_year_final_k_1_free_prior_unallowed") === true,
        participation_type: nonpassive || activeRental ? "ACTIVE" : "PASSIVE",
        is_material_participation: nonpassive,
        is_prior_year_passive_loss_carryover: passiveCarryover,
        ordinary_income_amt: v("lines_1_10.part_iii_lines_1_10.1_ordinary_business_income_loss") ?? g(/^\(1\)\s/),
        net_rental_income_amt: v("lines_1_10.part_iii_lines_1_10.2_net_rental_real_estate_income_loss") ?? g(/^\(2\)\s/),
        other_rental_income_amt: v("lines_1_10.part_iii_lines_1_10.3_other_net_rental_income_loss") ?? g(/^\(3\)\s/),
        interest_income_amt: sum("lines_1_10.part_iii_lines_1_10.5_interest_income_banks_savings_and_loan_credit", "lines_1_10.part_iii_lines_1_10.5_u_s_bonds_t_bills_etc_nontaxable_to_state")
          ?? g(/^\(5\)\s/),
        ordinary_dividends_amt: v("lines_1_10.part_iii_lines_1_10.6a_ordinary_dividends") ?? g(/^\(6A\)\s/i),
        qualified_dividends_amt: v("lines_1_10.part_iii_lines_1_10.6b_qualified_dividends") ?? g(/^\(6B\)\s/i),
        net_short_term_capital_gain_loss_amt: sum("lines_1_10.part_iii_lines_1_10.8_net_short_term_capital_gain_loss", "lines_1_10.part_iii_lines_1_10.8_passive_net_short_term_capital_gain_loss")
          ?? g(/^\(8\)\s/),
        net_long_term_capital_gain_loss_amt: sum("lines_1_10.part_iii_lines_1_10.9a_net_long_term_capital_gain_loss", "lines_1_10.part_iii_lines_1_10.9a_passive_long_term_capital_gain_loss")
          ?? g(/^\(9A\)\s/i),
        section179_deduction_amt: v("lines_11_20.line_12_section_179.12_section_179_expense_deduction") ?? g(/^\(12\)\s/),
        partnership: {
          // PC has Box 4 total plus the capital portion; FTUSA asks 4a services and 4b capital.
          guaranteed_for_capital_amt: gpCapital,
          guaranteed_for_services_amt: typeof gpTotal === "number" ? gpTotal - (gpCapital ?? 0) : undefined,
          self_employment_earnings_loss_amt: seEarnings,
          // PC has no partner-type input; only general partners (and LLC managers) carry Box 14A SE earnings.
          partner_type: Number(seEarnings) ? "GENERAL" : "LIMITED",
          tax_exempt_inc_nondeduct_expenses_amt: v("lines_11_20.tax_exempt_interest.18a_total_municipal_bonds") ?? g(/^\(18A\)\s/i),
        },
        // partnershipBox18Rows reads Box 18 B/C from this S-corp-named April path for both K-1 types.
        scorp: {
          shareholder_basis: codes([
            ["CODE_B", v("lines_11_20.tax_exempt_interest.18b_other_tax_exempt_income") ?? g(/^\(18B\)\s/i)],
            ["CODE_C", v("lines_11_20.tax_exempt_interest.18c_nondeductible_expenses_enter_as_positive") ?? g(/^\(18C\)\s/i)],
          ]),
        },
        // FTUSA shows one Box 13 row; investment interest (13H) is the common one.
        other_deductions: codes([
          ["CODE_H", sum("lines_11_20.13h_investment_interest.13h_investment_schedule_a", "lines_11_20.13h_investment_interest.investment_schedule_e")
            ?? g(/^\(13H\)\s/i)],
          ["CODE_J", v("lines_11_20.17b_adjusted_gain_or.13j_amount_reported_on_schedule_k_1") ?? g(/^\(13J\)\s/i)],
          ["CODE_AA", v("lines_11_20.17b_adjusted_gain_or.13aa_contributions_to_a_capital_construction") ?? g(/^\(13AA\)\s/i)],
        ]),
        other_income_loss: codes([
          ["CODE_A", v("lines_11_20.line_11_other_income.11a_other_portfolio_income_to_report_on") ?? g(/^\(11A\)\s/i)],
          ["CODE_C", v("lines_11_20.line_11_other_income.11c_section_1256_gain_loss") ?? g(/^\(11C\)\s/i)],
          ["CODE_E", v("lines_11_20.line_11_other_income.11e_cancellation_of_debt") ?? g(/^\(11E\)\s/i)],
        ]),
        other_information: codes([
          ["CODE_A", v("lines_11_20.line_20_21_other.20a_investment_income") ?? g(/^\(20A\)\s/i)],
          ["CODE_B", v("lines_11_20.line_20_21_other.20b_investment_expenses") ?? g(/^\(20B\)\s/i)],
          ...qbi,
        ]),
        ...(v("lines_11_20.20z_section_199a.1_sstb") === 1 ? { qualified_business_income_deduction_info: { qbi_category: "SSTB" } } : {}),
        _keyed: keyed,
      };
    })
    .filter((k) => k.issuer_name || k.input_form_addressing_info.issuer.tin_tax_identification_number);
}

function gridSum(s, rowRe, { columnRe, sectionRe, excludeRe } = {}) {
  let sum = 0;
  let any = false;
  for (const f of s?.fields ?? []) {
    const g = f.grid;
    if (!g?.row || isPriorYearCol(g.column)) continue;
    if (columnRe && !columnRe.test(g.column ?? "")) continue;
    if (sectionRe && !sectionRe.test(g.section ?? "")) continue;
    if (excludeRe && excludeRe.test(`${g.column ?? ""}\n${g.section ?? ""}`)) continue;
    if (!rowRe.test(cleanRow(g.row))) continue;
    const n = money(fieldVal(f));
    if (n == null) continue;
    sum += n;
    any = true;
  }
  return any ? sum : undefined;
}

function tableColSum(s, rowRe, column, { excludeSectionRe } = {}) {
  let sum = 0;
  let any = false;
  for (const t of s?.tables ?? []) {
    if (excludeSectionRe && excludeSectionRe.test(t.section ?? "")) continue;
    for (const row of t.rows ?? []) {
      if (!rowRe.test(cleanRow(row.label))) continue;
      const n = money(row.values?.[column]);
      if (n == null) continue;
      sum += n;
      any = true;
    }
  }
  return any ? sum : undefined;
}

function colAmount(s, rowRe, column, extra = {}) {
  return gridSum(s, rowRe, { columnRe: new RegExp(`^${column}$`, "i"), ...extra })
    ?? tableColSum(s, rowRe, column, extra.excludeRe ? { excludeSectionRe: extra.excludeRe } : {});
}

function positive(n) {
  return n && n > 0 ? n : undefined;
}

// State & Local "Minimum Essential Coverage Not Indicated Elsewhere" (CA Premium Assistance
// Subsidy/Penalty, …): 1 = entire household covered all months, 2 = no months.
// States PC actually prepared (Check return summaries, plus ME/MA-style part-year and Details > ST screens).
export function stateReturnsFrom(dump) {
  const codes = [];
  const push = (raw) => {
    const code = String(raw ?? "").replace(/\s*=.*/, "").trim().toUpperCase();
    if (US_STATE_CODE_TO_NAME[code] && !codes.includes(code)) codes.push(code);
  };
  // PC's Check return has one income tax summary per state return filed; that list is the answer.
  for (const st of pcStateSummaries(dump?.checkReturn, US_STATE_CODE_TO_NAME)) {
    if (st.state) push(st.state);
  }
  if (codes.length) return codes;
  // No Check return capture: fall back to state input sections, by the leading state code or name of
  // the section title only — a payer like "MASSACHUSETTS MUTUAL LIFE" inside a title is not a state.
  const names = Object.entries(US_STATE_CODE_TO_NAME).sort((a, b) => b[1].length - a[1].length);
  for (const s of dump?.screens ?? []) {
    const section = String(s.path?.[0] ?? s.key ?? "").split(">")[0].trim();
    const prefix = section.match(/^([A-Z]{2})\s/);
    if (prefix) push(prefix[1]);
    const hit = names.find(([, name]) => new RegExp(`^${name}\\b`, "i").test(section));
    if (hit) push(hit[0]);
  }
  return codes.length ? codes : undefined;
}

// True when state_returns came from PC's per-state income tax summaries (authoritative).
export function stateReturnsFromSummaries(dump) {
  return pcStateSummaries(dump?.checkReturn, US_STATE_CODE_TO_NAME).some((st) => st.state);
}

export function stateHealthCoverageFrom(dump) {
  for (const s of dump.screens ?? []) {
    if (!/minimum essential coverage not indicated elsewhere/i.test(s.rawText ?? "")) continue;
    const f = (s.fields ?? []).find((x) => /entire household covered for all months/i.test(x.label ?? ""));
    const code = String(fieldVal(f) ?? "").trim().match(/^[12]\b/)?.[0];
    if (code) return { household_covered_all_year: code === "1", screen: s.key };
  }
  return undefined;
}

const ESTIMATE_TAX_YEAR = 2025;
const PAID_WITH_EXTENSION = /paid with extension/i;
const ESTIMATE_VOUCHER = /voucher/i;

function stateCodeFromLabel(raw) {
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (/^state$/i.test(s)) return "STATE";
  const code = s.replace(/\s*=.*/, "").trim().toUpperCase();
  if (US_STATE_CODE_TO_NAME[code]) return code;
  const hit = Object.entries(US_STATE_CODE_TO_NAME).find(([, name]) => name.toLowerCase() === s.toLowerCase());
  return hit?.[0] ?? null;
}

function isExtensionDate(date) {
  const m = String(date ?? "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return false;
  // Q4 estimates are due 1/15 of the next year; the extension payment is 4/15.
  return Date.UTC(Number(m[3]), Number(m[1]) - 1, Number(m[2])) >= Date.UTC(ESTIMATE_TAX_YEAR + 1, 3, 15);
}

function isExtensionPayment(row) {
  return PAID_WITH_EXTENSION.test(row.section) || PAID_WITH_EXTENSION.test(row.column) || isExtensionDate(row.date);
}

// Each State (or NY/ME/…) Amount paid cell is followed by its Date. "Paid with
// Extension" or a date after the tax year is the 4868/state-extension payment.
function statePaymentRows(s) {
  const pending = new Map();
  const rows = [];
  const settle = (col, date) => {
    const cur = pending.get(col);
    if (!cur || cur.amt == null) {
      pending.delete(col);
      return;
    }
    rows.push({ ...cur, date: date || "" });
    pending.delete(col);
  };
  for (const f of s?.fields ?? []) {
    const g = f.grid;
    if (!g?.column || isPriorYearCol(g.column)) continue;
    const code = stateCodeFromLabel(g.column);
    if (!code) continue;
    if (ESTIMATE_VOUCHER.test(g.section ?? "") || ESTIMATE_VOUCHER.test(g.column)) continue;
    const row = cleanRow(g.row ?? "");
    if (/^amount paid$/i.test(row)) {
      settle(code, null);
      pending.set(code, { code, amt: money(fieldVal(f)), section: g.section ?? "", column: g.column });
    } else if (/^date$/i.test(row)) {
      settle(code, String(fieldVal(f) ?? "").trim());
    }
  }
  for (const code of [...pending.keys()]) settle(code, null);
  return rows;
}

function sumRows(rows, pred) {
  const vals = rows.filter(pred).map((r) => r.amt).filter((n) => typeof n === "number");
  return vals.length ? vals.reduce((a, b) => a + b, 0) : undefined;
}

function byStateMap(rows, pred, resident) {
  const out = {};
  for (const r of rows) {
    if (!pred(r)) continue;
    const code = r.code === "STATE" ? resident : r.code;
    if (!code || code === "STATE") continue;
    out[code] = (out[code] ?? 0) + r.amt;
  }
  return Object.keys(out).length ? out : undefined;
}

function residentStateCode(dump) {
  const s = screen(dump, "Client Information") ?? screen(dump, "General") ?? {};
  const ids = byId(s);
  return stateCodeFromLabel(ids.get("US-201-3-270") ?? ids.get("US-201-45-274"));
}

// Q1–Q4 + additional Amount paid (not voucher memos, not the 4868 extension).
export function estimatedPaymentsFrom(dump) {
  const s = screen(dump, "2025 Estimated Payments");
  if (!s) return {};
  const amountPaid = /^amount paid$/i;
  const notEst = /paid with extension|voucher/i;
  // The federal cells of the "Additional Estimated Tax Payments" rows carry that heading as their column.
  const additionalFed = gridSum(s, amountPaid, { columnRe: /^additional estimated tax payments/i, excludeRe: /paid with extension/i });
  const quarterlyFed = colAmount(s, amountPaid, "Federal", { excludeRe: notEst });
  const resident = residentStateCode(dump);
  const stateRows = statePaymentRows(s);
  const hasStateCol = stateRows.some((r) => r.code === "STATE");
  const isResident = (r) => (hasStateCol ? r.code === "STATE" : !!(resident && r.code === resident));
  const stateEst = sumRows(stateRows, (r) => isResident(r) && !isExtensionPayment(r));
  const stateExt = sumRows(stateRows, (r) => isResident(r) && isExtensionPayment(r))
    ?? gridSum(s, amountPaid, { columnRe: /^state$/i, sectionRe: /paid with extension/i });
  const statePaidInTaxYear = sumRows(stateRows, (r) => isResident(r) && !isExtensionPayment(r) && (!r.date || r.date.endsWith(`/${ESTIMATE_TAX_YEAR}`)));
  return {
    federal: positive(quarterlyFed == null && additionalFed == null ? undefined : (quarterlyFed ?? 0) + (additionalFed ?? 0)),
    state: positive(stateRows.length ? stateEst : colAmount(s, amountPaid, "State", { excludeRe: notEst })),
    federalApplied: positive(colAmount(s, /overpayment applied/i, "Federal")),
    stateApplied: positive(colAmount(s, /overpayment applied/i, "State")),
    federalExt: positive(
      gridSum(s, amountPaid, { columnRe: /paid with extension/i })
        ?? gridSum(s, amountPaid, { columnRe: /^federal$/i, sectionRe: /paid with extension/i })
    ),
    stateExt: positive(stateExt),
    statePaidInTaxYear: positive(statePaidInTaxYear),
    residentState: resident,
    estimateByState: byStateMap(stateRows, (r) => !isExtensionPayment(r), resident),
    extensionByState: byStateMap(stateRows, isExtensionPayment, resident),
  };
}

const INDIRECT_EXPENSE_ROWS = {
  "mortgage interest": "mortgage_interest",
  "real estate taxes": "real_estate_taxes",
  "insurance": "insurance",
  "repairs and maintenance": "repairs_and_maintenance",
  "utilities": "utilities",
  "rent": "rent",
  "other expenses": "other_expenses",
  "casualty losses": "casualty_losses",
  "mortgage insurance": "mortgage_insurance",
};

function indirectExpenseKey(row) {
  const label = cleanRow(row).toLowerCase();
  for (const [prefix, key] of Object.entries(INDIRECT_EXPENSE_ROWS)) {
    if (label === prefix || label.startsWith(prefix)) return key;
  }
  return null;
}

// Details: Business Use of Home (8829) → Indirect Expenses grid.
function indirectExpensesFrom(s) {
  const out = {};
  for (const f of s?.fields ?? []) {
    const g = f.grid;
    if (!g?.row || !/indirect expenses/i.test(g.section ?? "")) continue;
    if (isPriorYearCol(g.column)) continue;
    const key = indirectExpenseKey(g.row);
    const n = money(fieldVal(f));
    if (key && n != null) out[key] = n;
  }
  for (const table of s?.tables ?? []) {
    if (!/indirect expenses/i.test(table.section ?? "")) continue;
    for (const row of table.rows ?? []) {
      const key = indirectExpenseKey(row.label);
      if (!key || out[key] != null) continue;
      const val = Object.entries(row.values ?? {}).find(([col]) => !isPriorYearCol(col));
      const n = money(val?.[1]);
      if (n != null) out[key] = n;
    }
  }
  return Object.keys(out).length ? out : undefined;
}

function buildRaw(dump) {
  const clientScr = screen(dump, "Client Information") ?? screen(dump, "General");
  const c = byId(clientScr);

  const splitName = (s) => {
    const parts = String(s ?? "").trim().split(/\s+/);
    return { first: parts[0] ?? "", mi: parts[1]?.length === 1 ? parts[1] : undefined };
  };
  const tpName = splitName(c.get("US-201-18-input"));
  const spName = splitName(c.get("US-201-29-input"));

  const depScr = screen(dump, "Dependents");
  const dependents = detailScreens(dump, "Dependents")
    .map(extractDependent)
    .filter(Boolean);
  if (!dependents.length) {
    const one = extractDependent(depScr);
    if (one) dependents.push(one);
  }

  const f1099r = [];
  const rQuick = screen(dump, "Pensions, IRAs (1099-R)");
  for (const [i, s] of detailScreens(dump, "Pensions, IRAs (1099-R)").entries()) {
    const m = byId(s);
    const qIra = (rQuick?.fields ?? []).find((f) => f.attributes?.id === `QuickEntry-7-idx-${i}`);
    f1099r.push({
      payer: m.get("OSIEdit52-54"),
      payer_ein: m.get("OSIEdit8-34-taxid") || undefined,
      payer_address: {
        street: m.get("OSIEdit11-40") || undefined,
        city: m.get("OSIEdit140-42") || undefined,
        state: m.get("OSIEdit138-44") || undefined,
        zip: m.get("OSIEdit139-46") || undefined,
      },
      owner: m.get("OSICheckBox7-154") === true ? "spouse" : "taxpayer",
      box1_gross_distribution: money(m.get("field-OSICtrlE2-117-label")),
      box2a_taxable_amount: money(m.get("field-OSICtrlE13-136-label")),
      box2b_taxable_amount_not_determined: m.get("OSICheckBox29-189") === true || undefined,
      box3_capital_gain: undefined,
      box4_federal_withholding: money(m.get("field-OSICtrlE85-139-label")),
      box5_employee_contributions: money(m.get("field-OSICtrlE25-123-label")),
      box7_code_1: code1(m.get("OSIEdit27-126-127")),
      box7_code_2: code1(m.get("OSIEdit89-145-146")),
      box7_ira_sep_simple: m.get("OSICheckBox2-158") === true || qIra?.checked === true || undefined,
      is_total_distribution: m.get("OSICheckBox31-193") === true || undefined,
      state_input_form_info: stateRows1099r(m),
    });
  }
  // Same payer can appear on several 1099-Rs (TSP-5503 / 5502 / 5501) with
  // the EIN filled on only one tab.
  const einByPayerBase = new Map();
  const payerBase = (name) =>
    String(name ?? "")
      .replace(/-\d{3,}$/, "")
      .trim()
      .toLowerCase();
  for (const row of f1099r) {
    const base = payerBase(row.payer);
    if (base && row.payer_ein && !einByPayerBase.has(base)) einByPayerBase.set(base, row.payer_ein);
  }
  for (const row of f1099r) {
    if (row.payer_ein) continue;
    const inherited = einByPayerBase.get(payerBase(row.payer));
    if (inherited) row.payer_ein = inherited;
  }

  const f1099div = f1099divFrom(dump);

  // w2_info mirrors April's box12/box14 rows so FTUSA's W-2 subRepeats and Box 14 keyword checks apply.
  // TODO: Box 14 has no PC description input we capture yet; every amount goes in as "Other".
  const BOX12_IDS = [
    ["OSIEdit60-455-456", "field-OSICtrlE61-458-label"],
    ["OSIEdit57-447-448", "field-OSICtrlE58-450-label"],
    ["OSIEdit28-439-440", "field-OSICtrlE38-442-label"],
    ["OSIEdit25-431-432", "field-OSICtrlE26-434-label"],
  ];
  const w2 = detailScreens(dump, "Wages, Salaries, Tips (W-2)").map((s) => {
    const m = byId(s);
    const box12 = BOX12_IDS.map(([codeId, amtId]) => ({ code: code1(m.get(codeId)), amount: money(m.get(amtId)) })).filter(
      (r) => r.code && r.amount != null
    );
    const box14Other = money(m.get("field-OSICtrlE20-148-label"));
    // Box 1 holds federal + state-only (source S) rows when it has a multistate breakdown.
    const wages = w2MultistateSplit(s)?.federalWages ?? money(m.get("field-OSICtrlE235-555-label"));
    return {
      employer: m.get("OSIEdit135-37"),
      employer_ein: m.get("OSIEdit44-39-taxid"),
      employer_address: {
        street: m.get("OSIEdit2-52"),
        city: m.get("OSIEdit140-54"),
        state: m.get("OSIEdit138-56"),
        zip: m.get("OSIEdit139-58"),
      },
      owner: m.get("OSICheckBox24-90") === true ? "spouse" : "taxpayer",
      w2_info: {
        wages,
        fit_withheld: money(m.get("field-OSICtrlE236-558-label")),
        social_security_wages: money(m.get("field-OSICtrlE237-561-label")),
        social_security_tax_withheld: money(m.get("field-OSICtrlE238-564-label")),
        medicare_wages: money(m.get("field-OSICtrlE239-567-label")),
        medicare_tax_withheld: money(m.get("field-OSICtrlE240-570-label")),
        social_security_tips: money(m.get("field-OSICtrlE241-573-label")),
        allocated_tips: money(m.get("field-OSICtrlE242-576-label")),
        dependent_care_benefits: money(m.get("field-OSICtrlE243-579-label")),
        nonqualified_plans: money(m.get("field-OSICtrlE244-582-label")),
        is_retirement_plan: m.get("OSICheckBox13-510") === true || undefined,
        is_statutory_employee: m.get("OSICheckBox3-506") === true || undefined,
        is_third_party_sick_pay: m.get("OSICheckBox15-514") === true || undefined,
        box12_info: box12,
        box14_info: box14Other ? [{ description: "Other", amount: box14Other }] : [],
        state_input_form_info: stateRowsW2(s, wages),
        locality_info: localRowsW2(s),
      },
    };
  });

  const f1099g = detailScreens(dump, "Tax Refund, Unempl. Comp. (1099-G)").map((s) => {
    const m = byId(s);
    const ownerRaw = String(m.get("OSIEdit31-24") ?? "").trim();
    return {
      payer: m.get("OSIEdit33-367"),
      payer_ein: m.get("OSIEdit14-389-taxid") || undefined,
      payer_address: {
        street: m.get("OSIEdit16-393") || undefined,
        city: m.get("OSIEdit17-395") || undefined,
        state: m.get("OSIEdit18-397") || undefined,
        zip: m.get("OSIEdit19-399") || undefined,
      },
      owner: ownerRaw === "1" || /^1\s*=/.test(ownerRaw) ? "spouse" : "taxpayer",
      unemployment_compensation: money(m.get("field-OSIText3-63-81-82")),
      state_refund: money(m.get("field-OSIText33-150-185-186")),
      fit_withheld: money(m.get("field-OSIText6-43-195-196")),
      payer_state: m.get("OSIEdit18-397") || undefined,
      state_tax_withheld: money(m.get("field-OSIText2-219-267-268")),
      issuer_state_id_number: m.get("OSIEdit9-223") || undefined,
    };
  });

  const f1099intAll = detailScreens(dump, "Interest Income (1099-INT, 1099-OID)").map((s) => {
    const m = byId(s);
    const checked = (id) => (s.fields ?? []).some((f) => f.attributes?.id === id && f.checked === true);
    return {
      payer: m.get("OSIEdit1-22"),
      payer_ein: m.get("OSIEdit3-504-taxid"),
      owner: checked("OSIRadioButton8-376") ? "spouse" : checked("OSIRadioButton9-379") ? "joint" : "taxpayer",
      box1_interest_income: money(m.get("field-OSICtrlE6-55-label")),
      box2_early_withdrawal_penalty: money(m.get("field-OSICtrlE30-290-label")),
      box3_us_bond_interest: money(m.get("field-OSICtrlE8-61-label")),
      box4_federal_withholding: money(m.get("field-OSICtrlE19-247-label")),
      box8_tax_exempt_interest: money(m.get("field-OSICtrlE11-111-label")),
      box9_private_activity_bond_interest: money(m.get("field-OSICtrlE12-117-label")),
      box11_bond_premium: money(m.get("field-OSICtrlE17-191-label")),
      box13_bond_premium_tax_exempt: money(m.get("field-OSICtrlE4-134-label")),
      state_withholding: money(m.get("field-OSICtrlE20-250-label")),
    };
  });
  const f1099intValued = f1099intAll.filter((row) => row.payer || row.box1_interest_income != null);
  const f1099int = f1099intValued.length ? f1099intValued : f1099intAll;

  // One Sch D entry spans General Information + Schedule D chunks. PC marks
  // "various" dates with a leading "-". Adjustment -1 means the whole gain/loss.
  const isoDate = (v) => {
    const m = String(v ?? "").match(/^(-)?(\d{2})\/(\d{2})\/(\d{4})$/);
    return m ? { various: Boolean(m[1]), iso: `${m[4]}-${m[2]}-${m[3]}` } : null;
  };
  const f1099b = entryScreenGroups(dump, "Schedule D/4797/etc.").map((group) => {
    const m = mergedById(group);
    const description = m.get("OSIEdit93-90");
    if (!description) return null;
    const acquired = isoDate(m.get("OSIEdit2-94"));
    const sold = isoDate(m.get("OSIEdit3-96"));
    const longTerm = /\bLT\b|long/i.test(description)
      ? true
      : /\bST\b|short/i.test(description)
        ? false
        : acquired && sold && new Date(sold.iso) - new Date(acquired.iso) > 365 * 864e5;
    const proceeds = money(m.get("field-OSIText352-24-234-235"));
    const cost = money(m.get("field-OSIText9-22-236-237"));
    const gainLoss = proceeds != null && cost != null ? proceeds - cost : undefined;
    const loss = gainLoss != null ? Math.max(0, -gainLoss) : undefined;
    const gain = gainLoss != null ? Math.max(0, gainLoss) : undefined;
    const reportedOn = m.get("field-OSIText115-308-589-590");
    const box8949 = schDReported8949(reportedOn, longTerm)
      ?? (longTerm ? (/non[- ]?covered/i.test(description) ? "E" : "D") : (/non[- ]?covered/i.test(description) ? "B" : "A"));
    const adjustments = schDAdjustments(m, { gainLoss, loss, gain });
    const wash = resolveNegOne(money(m.get("field-OSIText281-294-607-608")), loss);
    const basisAdj = money(m.get("field-OSIText242-306-591-592"));
    return {
      owner: "taxpayer",
      f1099b_info: {
        input_form_addressing_info: { issuer: { name: issuerNameFromSchDDescription(description) } },
        description_of_property: description,
        date_acquired: acquired && !acquired.various ? acquired.iso : null,
        purchase_date_or_various: acquired?.various ? "VARIOUS" : undefined,
        date_sold_or_disposed: sold?.iso ?? null,
        proceeds,
        cost_or_other_basis: cost,
        ...(basisAdj != null && basisAdj !== -1 && cost != null ? { adjusted_cost_basis: cost + basisAdj } : {}),
        capital_gain_loss_type: longTerm ? "LONG_TERM" : "SHORT_TERM",
        applicable_checkbox_on_form_8949: box8949,
        fit_withheld: money(m.get("field-OSIText164-324-593-594")),
        ...(wash != null ? { wash_sale_loss_disallowed: wash } : {}),
        ...(adjustments.length ? { adjustments } : {}),
      },
    };
  }).filter(Boolean);

  const f1099misc = f1099miscFrom(dump);

  const schCIncome = detailScreens(dump, "Business Income (Sch C)", { kind: "incomeStatement" });
  const schCAll = [];
  for (const [i, group] of entryScreenGroups(dump, "Business Income (Sch C)").entries()) {
    const info = (group ?? []).filter((s) => !/Income Statement/.test(s.key ?? ""));
    const m = mergedById(info.length ? info : group);
    const code = String(m.get("OSIEdit2-28") ?? "");
    schCAll.push({
      business_activity: m.get("OSIEdit1-26"),
      business_code: code.split(" = ")[0] || undefined,
      business_name: m.get("OSIEdit3-30") || undefined,
      ein: m.get("OSIEdit6-32-taxid") || undefined,
      is_single_member_llc: m.get("OSICheckBox31-345") === true || undefined,
      income_statement: incomeStatementFromGrid(schCIncome[i]),
    });
  }
  const schCWithIncome = schCAll.filter((row) => {
    const receipts = money(row.income_statement?.income?.total_gross_receipts_amount);
    const others = row.income_statement?.expenses?.other_expenses ?? [];
    return receipts != null || others.some((r) => money(r.amount) != null);
  });
  const sch_c = schCWithIncome.length ? schCWithIncome : schCAll;

  const edu = byId(screen(dump, "Education Credits (1098-T, 8863)") ?? { fields: [] });
  const f1098t = edu.get("OSIEdit31-115")
    ? [
        {
          owner: ownerFromTs(edu.get("OSIEdit2-36")),
          student_first_name: edu.get("OSIEdit3-30"),
          student_last_name: edu.get("OSIEdit4-32"),
          student_ssn: edu.get("OSIEdit5-34-taxid"),
          prior_years_aoc_claimed: money(edu.get("OSIEdit57-162")),
          institution_name: edu.get("OSIEdit31-115"),
          institution_ein: edu.get("OSIEdit44-125-taxid"),
          institution_address: {
            street: edu.get("OSIEdit27-113"),
            city: edu.get("OSIEdit60-127"),
            state: edu.get("OSIEdit61-129"),
            zip: edu.get("OSIEdit62-131"),
          },
          qualified_tuition_and_fees: money(edu.get("field-OSIText44-58-70-71")),
        },
      ]
    : [];

  const homeScr =
    detailScreens(dump, "Business Use of Home (8829)")[0] ??
    screen(dump, "Business Use of Home (8829)");
  const home = byId(homeScr ?? { fields: [] });
  const form_8829 = home.get("OSIEdit83-574-579")
    ? (() => {
        const indirect_expenses = indirectExpensesFrom(homeScr);
        return {
          form: selectText(home.get("OSIEdit82-571-572")),
          activity: selectText(home.get("OSIEdit83-574-579")),
          business_use_area_sqft: money(home.get("OSIEdit4-32")),
          total_area_sqft: money(home.get("field-OSICtrlE3-34-label")),
          allocate_excess_when_standard_deduction: home.get("OSICheckBox10-236") === true,
          indirect_expenses,
          mortgage_interest: indirect_expenses?.mortgage_interest ?? gridAmount(homeScr, /mortgage interest/i),
          utilities: indirect_expenses?.utilities ?? gridAmount(homeScr, /^utilities$/i),
        };
      })()
    : undefined;

  const form_2106 = [];
  for (const s of detailScreens(dump, "Vehicle/Emp. Bus. Expense (2106)")) {
    const m = byId(s);
    form_2106.push({
      occupation: m.get("OSIEdit1-24"),
      form: selectText(m.get("OSIEdit2-26-27")),
      activity: selectText(m.get("OSIEdit3-29-30")),
      // PC lists every vehicle under one 2106 nav item; the entry tab / heading suffix names its business.
      entry_label: s.detailsTabName ?? s.detailsTabLabel ?? ((s.title ?? "").replace(/^.*\(2106\)\s*/, "") || undefined),
      owner: m.get("OSICheckBox4-46") === true ? "spouse" : "taxpayer",
      vehicle: m.get("OSIEdit73-292"),
      date_placed_in_service: m.get("OSIEdit29-296"),
      total_mileage: gridAmount(s, /^total mileage$/i, { columnRe: /vehicle 1$/i }),
      business_mileage: gridAmount(s, /^business mileage$/i, { columnRe: /vehicle 1$/i }),
    });
  }

  const sch_e = entryScreenGroups(dump, "Rental and Royalty Income (Sch E)").map((screens) => {
    const m = mergedById(screens);
    return {
      rental_name: m.get("OSIEdit1-22") || undefined,
      address: {
        street: m.get("OSIEdit212-24") || undefined,
        city: m.get("OSIEdit9-26") || undefined,
        state: m.get("OSIEdit85-46-47") || undefined,
        zip: m.get("OSIEdit86-49") || undefined,
      },
      rental_type: m.get("OSIEdit97-28-29") || undefined,
      num_days_rented: money(m.get("field-OSIText64-10-82-83")),
      num_days_personal: money(m.get("field-OSIText65-1100-1204-1205")),
      owner: m.get("OSIRadioButton2-169") === true ? "spouse" : m.get("OSIRadioButton3-172") === true ? "joint" : "taxpayer",
      income: money(m.get("field-OSICtrlE21-298-label")),
      is_realtor: m.get("OSICheckBox1-138") === true || undefined,
      expenses: {
        advertising: money(m.get("field-OSICtrlE28-367-label")),
        cleaning: money(m.get("field-OSICtrlE31-379-label")),
        commissions: money(m.get("field-OSICtrlE32-385-label")),
        insurance: money(m.get("field-OSICtrlE34-397-label")),
        legal: money(m.get("field-OSICtrlE35-403-label")),
        management: money(m.get("field-OSICtrlE37-415-label")),
        mortgage: money(m.get("field-OSICtrlE92-599-label")),
        repairs: money(m.get("field-OSICtrlE44-445-label")),
        supplies: money(m.get("field-OSICtrlE45-451-label")),
        taxes: money(m.get("field-OSICtrlE46-668-label")),
        utilities: money(m.get("field-OSICtrlE49-463-label")),
      },
    };
  });

  const ssScr = screen(dump, "SS Benefits, Alimony, Misc. Income");
  const ss = byId(ssScr ?? { fields: [] });
  const ss_misc = {
    ss_benefits: money(ss.get("field-OSICtrlE3-793-label")),
    ss_benefits_spouse: money(ss.get("field-OSICtrlE4-796-label")),
    cancellation_of_debt: money(ss.get("field-OSICtrlE166-375-label")),
    cancellation_of_debt_spouse: money(ss.get("field-OSICtrlE167-378-label")),
  };
  const ssa1099 = {
    net_benefits: ss_misc.ss_benefits,
    net_benefits_spouse: ss_misc.ss_benefits_spouse,
    fit_withheld: money(ss.get("field-OSICtrlE5-814-label")),
    fit_withheld_spouse: money(ss.get("field-OSICtrlE6-817-label")),
  };

  const maHc = byId(screen(dump, "MA Schedule HC") ?? { fields: [] });
  const ma_hc = {
    insured_all_year: maHc.get("OSIEdit25-181") || undefined,
    insured_all_year_spouse: maHc.get("OSIEdit26-183") || undefined,
  };
  const f1099hc = entryScreenGroups(dump, "MA Schedule HC").map((screens) => {
    const m = mergedById(screens);
    const checked = (id) => screens.some((s) => (s.fields ?? []).some((f) => f.attributes?.id === id && f.checked === true));
    return {
      owner: checked("OSIRadioButton1-27") ? "spouse" : checked("OSIRadioButton2-30") ? "joint" : "taxpayer",
      provider_name: m.get("OSIEdit3-18") || undefined,
      subscriber_number: m.get("OSIEdit1-20") || undefined,
    };
  }).filter((row) => row.provider_name || row.subscriber_number);
  const f1095a = entryScreenGroups(dump, "Form 1095-A - Health Insurance Marketplace Statement").map(() => ({}));
  const f2441_providers = entryScreenGroups(dump, "Care Providers").map((screens) => {
    const m = mergedById(screens);
    return {
      name: m.get("OSIEdit10-57") || undefined,
      street: m.get("OSIEdit11-59") || undefined,
      city: m.get("OSIEdit60-110") || undefined,
      state: m.get("OSIEdit61-112") || undefined,
      zip: m.get("OSIEdit62-114") || undefined,
      ein: m.get("OSIEdit13-63-taxid") || undefined,
      amount: money(m.get("field-OSICtrlE14-71-label")),
    };
  });
  const f2441_dependents = entryScreenGroups(dump, "Children, Dependents").map((screens) => {
    const m = mergedById(screens);
    const fromHeading = String(screens[0]?.title ?? "").match(/Children, Dependents\s+(.+)$/i)?.[1]?.trim();
    const fromGrid = screens.flatMap((s) => s.fields ?? []).find((f) => /qualified dependent care|social security number/i.test(f.grid?.row ?? ""))?.grid?.section;
    return {
      first_name: m.get("OSIEdit2-57") || fromGrid || fromHeading || undefined,
      dob: m.get("OSIEdit11-63") || undefined,
      ssn: m.get("OSIEdit4-65-taxid") || undefined,
      qualified_expenses: money(m.get("field-OSICtrlE5-67-label")),
    };
  });
  const hsaScr = screen(dump, "Health Savings Accounts (8889)");
  const hsa = byId(hsaScr ?? { fields: [] });
  const f8889 = {
    taxpayer_contributions: money(hsa.get("field-OSICtrlE9-69-label")),
    spouse_contributions: money(hsa.get("field-OSICtrlE10-72-label")),
    qualified_medical: money(hsa.get("field-OSICtrlE33-301-label")),
    spouse_qualified_medical: money(hsa.get("field-OSICtrlE34-304-label")),
    distributions: money(hsa.get("field-OSICtrlE29-289-label")),
    spouse_distributions: money(hsa.get("field-OSICtrlE30-292-label")),
    value_year_end: money(hsa.get("field-OSICtrlE23-200-label")),
    spouse_value_year_end: money(hsa.get("field-OSICtrlE24-203-label")),
    coverage: hsa.get("OSIEdit11-23") || undefined,
    coverage_spouse: hsa.get("OSIEdit12-25") || undefined,
    allocable_share: money(hsa.get("field-OSICtrlE43-93-label")),
    spouse_allocable_share: money(hsa.get("field-OSICtrlE44-96-label")),
  };

  const adjScr = screen(dump, "Adjustments to Income");
  const adjTab = (tab) => (dump.screens ?? []).find((s) => (s.key ?? "").startsWith(`Adjustments to Income > Details > ${tab}`));
  const adjRet = byId(adjTab("Retirement") ?? adjScr ?? { fields: [] });
  const adjEdu = byId(adjTab("Education") ?? adjScr ?? { fields: [] });
  const schAByTab = (tab) =>
    (dump.screens ?? []).find((s) => (s.key ?? "").startsWith(`Itemized Deductions (Sch A) > Details > ${tab}`));
  const schAScr =
    schAByTab("Contributions") ??
    detailScreens(dump, "Itemized Deductions (Sch A)")[0] ??
    screen(dump, "Itemized Deductions (Sch A)");
  const schATaxes = byId(schAByTab("Taxes") ?? schAScr ?? { fields: [] });
  const schAInterest = byId(schAByTab("Interest") ?? { fields: [] });
  const estimates = estimatedPaymentsFrom(dump);
  const state_health_coverage = stateHealthCoverageFrom(dump);
  const k1_forms = sCorpK1From(dump);

  return {
    source: "proconnect",
    engagementId: dump.meta?.url?.match(/engagementId=([0-9a-f-]+)/i)?.[1] ?? null,
    extractedAt: dump.meta?.extractedAt ?? null,
    profile: {
      _source: "proconnect",
      client: {
        filing_status: filingStatusFrom(c.get("US-201-11-271")),
        resident_state: c.get("US-201-3-270"),
        full_year_resident: c.get("US-201-4-choices") === true,
        taxpayer: {
          first_name: tpName.first,
          middle_initial: tpName.mi,
          last_name: c.get("US-201-19-input"),
          ssn: c.get("US-201-21-taxid"),
          occupation: c.get("US-201-22-input"),
          dob: c.get("US-201-23-input"),
          work_phone: c.get("US-201-53-input"),
          ip_pin: c.get("US-201-77-input"),
        },
        spouse: {
          first_name: spName.first,
          middle_initial: spName.mi,
          last_name: c.get("US-201-30-input"),
          ssn: c.get("US-201-32-taxid"),
          occupation: c.get("US-201-33-input"),
          dob: c.get("US-201-34-input"),
        },
        // VA "Locality Code Number" ("840 = Winchester City"); FTUSA's #county_code option values are the same codes.
        va_locality_code: String(c.get("VA-249-4-306") ?? "").match(/^\s*(\d+)\s*=/)?.[1],
        ma_county: byId(screen(dump, "MA Schedule HC") ?? { fields: [] }).get("OSIEdit33-126-127") || undefined,
        nj_municipality: c.get("NJ-232-3-input") || undefined,
        address: {
          street: c.get("US-201-42-input"),
          city: c.get("US-201-44-input"),
          state: c.get("US-201-45-274"),
          zip: c.get("US-201-46-input"),
        },
      },
      dependents,
      w2,
      f1099int,
      f1099g,
      f1099b,
      f1099r,
      f1099div,
      f1099misc,
      sch_c,
      sch_e,
      f1098t,
      f1095a,
      f1099hc,
      ma_hc,
      f2441_providers,
      f2441_dependents,
      f8889,
      ss_misc,
      ssa1099,
      state_health_coverage,
      state_returns: stateReturnsFrom(dump),
      ...(stateReturnsFromSummaries(dump) ? { state_returns_from_summaries: true } : {}),
      form_8829,
      form_2106,
      sch_a: {
        cash_contributions: money(byId(schAScr ?? { fields: [] }).get("field-OSICtrlE254-1389-label"))
          ?? gridAmount(schAScr, /cash contributions/i, { columnRe: /federal/i }),
        home_mortgage_interest_amt: money(schAInterest.get("field-OSICtrlE21-735-label")),
        real_estate_taxes_amt: money(schATaxes.get("field-OSICtrlE15-224-label")),
        personal_property_taxes_amt: money(schATaxes.get("field-OSICtrlE82-199-label")),
      },
      adjustments: {
        roth_ira_basis_spouse: gridAmount(adjScr, /basis in roth/i, { columnRe: /^spouse$/i }),
        ira: money(adjRet.get("field-OSICtrlE91-50-label")),
        traditional_ira: money(adjRet.get("field-OSICtrlE91-50-label")),
        ira_spouse: money(adjRet.get("field-OSICtrlE108-53-label")),
        student_loan_interest: money(adjEdu.get("field-OSICtrlE5-1181-label")),
        student_loan_interest_spouse: money(adjEdu.get("field-OSICtrlE6-1184-label")),
        educator_expenses: money(adjEdu.get("field-OSICtrlE36-1199-label")),
        educator_expenses_spouse: money(adjEdu.get("field-OSICtrlE39-1202-label")),
        sep: money(adjRet.get("field-OSICtrlE92-525-label")),
        sep_spouse: money(adjRet.get("field-OSICtrlE93-528-label")),
        simple: money(adjRet.get("field-OSICtrlE96-593-label")),
        simple_spouse: money(adjRet.get("field-OSICtrlE97-596-label")),
      },
      primary: {
        estimated_tax_payments: {
          federal: { payment: { amount: estimates.federal } },
          state: { payment: { amount: estimates.state, paid_in_tax_year: estimates.statePaidInTaxYear } },
          ...(estimates.estimateByState ? { by_state: estimates.estimateByState } : {}),
        },
        extension_payments: {
          federal: estimates.federalExt,
          state: estimates.stateExt,
          ...(estimates.extensionByState ? { by_state: estimates.extensionByState } : {}),
        },
        elections_and_disallowances: {
          localities: {
            federal: { refund_applied_from_last_years_tax_refund: estimates.federalApplied },
            all_states: { refund_applied_from_last_years_tax_refund: estimates.stateApplied },
          },
        },
      },
      flow: {
        credits: {
          payments: {
            is_estimated_payments_federal: Boolean(estimates.federal),
            is_estimated_payments_state: Boolean(estimates.state),
            is_extension_payments_federal: Boolean(estimates.federalExt),
            is_extension_payments_state: Boolean(estimates.stateExt),
            is_prior_year_refund_applied_federal: Boolean(estimates.federalApplied),
            is_prior_year_refund_applied_state: Boolean(estimates.stateApplied),
          },
        },
      },
      form_staging_data: {
        k1_related: { k1_forms },
      },
    },
  };
}

function prune(node) {
  if (Array.isArray(node)) {
    return node.map(prune).filter((x) => x != null && !(typeof x === "object" && !Array.isArray(x) && !Object.keys(x).length));
  }
  if (node && typeof node === "object") {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      if (v === undefined || v === null) continue;
      const cleaned = prune(v);
      if (cleaned === undefined) continue;
      if (typeof cleaned === "object" && !Array.isArray(cleaned) && !Object.keys(cleaned).length) continue;
      out[k] = cleaned;
    }
    return out;
  }
  return node;
}

// Same policy as lib/anonymize.js: first names + city/state/zip/DOB kept;
// last name Doe; SSN/phone/PIN/street faked; EINs kept; bank dropped.
function anonymizeExtract(raw, dump) {
  const tpSsn = "214-01-4482";
  const spSsn = "318-44-1907";
  const depSsn = "402-18-7731";
  const street = "84 Maple Dr";
  const phone = "5105550148";
  const pin = "482913";

  const originals = {
    lastName: raw.profile.client.taxpayer.last_name,
    streets: new Set(
      [
        raw.profile.client.address.street,
        ...raw.profile.f1099r.map((r) => r.payer_address?.street).filter(Boolean),
      ].filter((s) => /LUBBOCK/i.test(s))
    ),
    ssns: new Set(),
    phone: raw.profile.client.taxpayer.work_phone,
    pin: raw.profile.client.taxpayer.ip_pin,
  };
  const collectSsn = (v) => {
    if (v && /\d{3}-\d{2}-\d{4}/.test(v)) originals.ssns.add(v);
  };
  // IL property index number (Sch A Taxes) locates the real home; keep its shape, swap the digits.
  const propertyPins = new Set(
    (dump?.screens ?? []).flatMap((s) => (s.fields ?? []).filter((f) => f.attributes?.id === "OSIEdit333-259" && f.value).map((f) => String(f.value)))
  );
  const fakePropertyPin = (v) => v.replace(/\d/g, (d, i) => String((Number(d) + 3 + i) % 10));
  collectSsn(raw.profile.client.taxpayer.ssn);
  collectSsn(raw.profile.client.spouse.ssn);
  for (const d of raw.profile.dependents) collectSsn(d.ssn);
  for (const t of raw.profile.f1098t) collectSsn(t.student_ssn);
  // The scraper sometimes shows a different area number on a repeat of
  // the same person (111- vs 329-/596-). Same last four → same fake.
  for (const m of JSON.stringify(dump ?? raw).matchAll(/\b(\d{3}-\d{2}-\d{4})\b/g)) collectSsn(m[1]);

  const out = JSON.parse(JSON.stringify(raw));
  const p = out.profile;
  p.client.taxpayer.last_name = "Doe";
  p.client.spouse.last_name = "Doe";
  p.client.taxpayer.ssn = tpSsn;
  p.client.spouse.ssn = spSsn;
  p.client.taxpayer.work_phone = phone;
  p.client.taxpayer.ip_pin = pin;
  p.client.address.street = street;
  for (const d of p.dependents) {
    d.last_name = "Doe";
    d.ssn = depSsn;
  }
  for (const r of p.f1099r) {
    if (r.payer_address?.street && originals.streets.has(r.payer_address.street)) {
      r.payer_address.street = street;
    }
  }
  for (const t of p.f1098t) {
    if (t.student_last_name === originals.lastName) t.student_last_name = "Doe";
    if (t.student_ssn) t.student_ssn = tpSsn;
  }

  return {
    payload: prune(out),
    dumpReplacements: [
      ...[...originals.ssns].flatMap((ssn) => {
        const digits = ssn.replace(/\D/g, "");
        const last4 = digits.slice(-4);
        if (last4 === "2275") return [[ssn, tpSsn]];
        if (last4 === "5640") return [[ssn, spSsn]];
        if (last4 === "2740") return [[ssn, depSsn]];
        return [];
      }),
      ...[...originals.streets].map((s) => [s, street]),
      ...[...propertyPins].map((v) => [v, fakePropertyPin(v)]),
      [originals.phone, phone],
      [originals.pin, pin],
      [originals.lastName, "Doe"],
      ["314074269", ""],
      ["12337889", ""],
    ].filter(([a, b]) => a && a !== b),
  };
}

function applyDumpReplacements(text, pairs) {
  let out = text;
  const sorted = [...pairs].sort((a, b) => String(b[0]).length - String(a[0]).length);
  for (const [from, to] of sorted) {
    out = out.split(from).join(to);
  }
  return out;
}

export const PC_TO_FTUSA = {
  "primary.estimated_tax_payments.federal.payment.amount": { concept: "federal_estimated_amount", id: "first_est_amt" },
  "primary.estimated_tax_payments.state.payment.amount": { concept: "state_estimated_amount", id: "estimates" },
  "client.taxpayer.first_name": { concept: "taxpayer.first_name", id: "tp_f_name_e" },
  "client.taxpayer.middle_initial": { concept: "taxpayer.middle_name", id: "tp_m_i" },
  "client.taxpayer.last_name": { concept: "taxpayer.last_name", id: "tp_l_name_e" },
  "client.taxpayer.occupation": { concept: "taxpayer.occupation", id: "tp_occ" },
  "client.taxpayer.ssn": { concept: "taxpayer.ssn", id: "tp_ssn_e" },
  "client.taxpayer.dob": { concept: "taxpayer.date_of_birth", id: "tp_dob" },
  "client.address.street": { concept: "taxpayer.address.address_line_1", id: "tp_address" },
  "client.address.city": { concept: "taxpayer.address.city", id: "tp_city" },
  "client.address.state": { concept: "taxpayer.address.state", id: "tp_state" },
  "client.address.zip": { concept: "taxpayer.address.zip_code", id: "tp_zip" },
  "client.filing_status": { concept: "household.filing_status", id: "filing_status" },
  "client.spouse.first_name": { concept: "spouse.first_name", id: "sp_f_name_e" },
  "client.spouse.middle_initial": { concept: "spouse.middle_name", id: "sp_m_i" },
  "client.spouse.last_name": { concept: "spouse.last_name", id: "sp_l_name_e" },
  "client.spouse.occupation": { concept: "spouse.occupation", id: "sp_occ" },
  "client.spouse.ssn": { concept: "spouse.ssn", id: "sp_ssn_e" },
  "client.spouse.dob": { concept: "spouse.date_of_birth", id: "sp_dob" },
  "dependents.first_name": { concept: "dependent.first_name", id: "dp_f_name" },
  "dependents.last_name": { concept: "dependent.last_name", id: "dp_l_name" },
  "dependents.ssn": { concept: "dependent.ssn", id: "dp_ssn_e" },
  "dependents.dob": { concept: "dependent.age.birth_date", id: "dp_dob" },
  "dependents.relationship": { concept: "dependent.relationship_to_filer", id: "dp_relation" },
  "dependents.months_lived_at_home": {
    concept: "dependent.dependent_info.qualifiers.number_months_living_with_taxpayer",
    id: "dp_months",
  },
  "w2.w2_info.wages": { concept: "w2.wages", id: "wages" },
  "w2.w2_info.fit_withheld": { concept: "w2.fit_withheld", id: "fed_tax" },
  "w2.w2_info.state_tax_withheld": { concept: "w2.state_tax_withheld", id: "state_tax_0" },
  "f1099r.payer": { concept: "f1099r.payer.name", id: "pay_name" },
  "f1099r.payer_ein": { concept: "f1099r.payer.ein", id: "pay_id_e" },
  "f1099r.payer_address.street": { concept: "f1099r.payer.address.address_line_1", id: "pay_address" },
  "f1099r.payer_address.city": { concept: "f1099r.payer.address.city", id: "pay_city" },
  "f1099r.payer_address.state": { concept: "f1099r.payer.address.state", id: "pay_state" },
  "f1099r.payer_address.zip": { concept: "f1099r.payer.address.zip_code", id: "pay_zip" },
  "f1099r.box1_gross_distribution": { concept: "f1099r.gross_distribution_or_rollover", id: "gross_dist" },
  "f1099r.box2a_taxable_amount": { concept: "f1099r.taxable_amount", id: "taxable_dist" },
  "f1099r.box2b_taxable_amount_not_determined": {
    concept: "f1099r.is_taxable_amount_not_determined",
    id: "is_not_determined_0",
  },
  "f1099r.box4_federal_withholding": { concept: "f1099r.fit_withheld", id: "fed_tax" },
  "f1099r.box5_employee_contributions": { concept: "f1099r.employee_contributions", id: "emp_insur_prem" },
  "f1099r.box7_code_1": { concept: "f1099r.distribution_codes", id: "dist_code" },
  "f1099r.box7_ira_sep_simple": { concept: "f1099r.is_ira_sep_simple", id: "is_ira_sep_0" },
  "f1099r.is_total_distribution": { concept: "f1099r.is_total_distribution", id: "is_total_dist_1" },
  "f1099div.payer": { concept: "f1099div.payer.name", id: "pay_name" },
  "f1099div.box1a_ordinary_dividends": { concept: "f1099div.ordinary_dividends_amount", id: "ord_div" },
  "f1099div.box1b_qualified_dividends": { concept: "f1099div.qualified_dividends_amount", id: "qual_div" },
  "f1099div.box2a_total_capital_gain": { concept: "f1099div.capital_gain_distributions_amount", id: "cap_gain_dist" },
  "f1099div.box7_foreign_tax_paid": { concept: "f1099div.foreign_tax_paid_amount", id: "for_tax" },
  "f1099g.payer": { concept: "f1099g.payer.name", id: "payer_name" },
  "f1099g.payer_ein": { concept: "f1099g.payer.ein", id: "payer_id_e" },
  "f1099g.unemployment_compensation": { concept: "f1099g.unemployment_compensation", id: "unemp_comp" },
  "f1099g.fit_withheld": { concept: "f1099g.fit_withheld", id: "unemp_fed_tax" },
  "f1099g.state_refund": { concept: "f1099g.state_refund_amount", id: "state_ref" },
  "sch_c.business_activity": { concept: "schedule_c.description", id: "bus_activity" },
  "sch_c.business_code": { concept: "schedule_c.business_code", id: "bus_code" },
  "sch_c.business_name": { concept: "schedule_c.payer.name", id: "bus_name" },
  "sch_c.ein": { concept: "schedule_c.identification.ein_employer_identification_number", id: "bus_ein" },
  "sch_c.income_statement.income.total_gross_receipts_amount": {
    concept: "schedule_c.income_statement.income.total_gross_receipts_amount",
    id: "other_receipts_non_1099k",
  },
  "sch_c.income_statement.income.returns_and_allowances_amount": {
    concept: "schedule_c.income_statement.income.returns_and_allowances_amount",
    id: "temp_returns",
  },
  "sch_c.income_statement.expenses.advertising_amount": {
    concept: "schedule_c.income_statement.expenses.advertising_amount",
    id: "advertising",
  },
  "sch_c.income_statement.expenses.contract_labor_amount": {
    concept: "schedule_c.income_statement.expenses.contract_labor_amount",
    id: "contract_labor",
  },
  "sch_c.income_statement.expenses.legal_and_professional_service_amount": {
    concept: "schedule_c.income_statement.expenses.legal_and_professional_service_amount",
    id: "legal",
  },
  "sch_c.income_statement.expenses.office_expenses_amount": {
    concept: "schedule_c.income_statement.expenses.office_expenses_amount",
    id: "office",
  },
  "sch_c.income_statement.expenses.utilities_amount": {
    concept: "schedule_c.income_statement.expenses.utilities_amount",
    id: "utilities",
  },
  "sch_c.income_statement.expenses.other_expenses.amount": {
    concept: "schedule_c.income_statement.expenses.other_expenses.amount",
    id: "misc_amt",
  },
  "sch_c.income_statement.expenses.other_expenses.description": {
    concept: "schedule_c.income_statement.expenses.other_expenses.description",
    id: "misc_desc",
  },
  "sch_a.cash_contributions": { concept: "schedule_a.cash_contributions", id: "cash_cont" },
  "f1098t.institution_name": { concept: "education.payer.name", id: "schl_name" },
  "f1098t.institution_ein": { concept: "education.payer.ein", id: "schl_ein" },
  "f1098t.institution_address.street": { concept: "education.payer.address.address_line_1", id: "schl_address" },
  "f1098t.institution_address.city": { concept: "education.payer.address.city", id: "schl_city" },
  "f1098t.institution_address.state": { concept: "education.payer.address.state", id: "schl_state" },
  "f1098t.institution_address.zip": { concept: "education.payer.address.zip_code", id: "schl_zip" },
  "f1098t.qualified_tuition_and_fees": {
    concept: "education.payment_qualified_education_expense_amount",
    id: "qual_exp",
  },
};

export const CLIENT_DUMP_IDS = {
  "US-201-3-270": "client.resident_state",
  "US-201-4-choices": "client.full_year_resident",
  "US-201-11-271": "client.filing_status",
  "US-201-18-input": "client.taxpayer.first_name",
  "US-201-19-input": "client.taxpayer.last_name",
  "US-201-21-taxid": "client.taxpayer.ssn",
  "US-201-22-input": "client.taxpayer.occupation",
  "US-201-23-input": "client.taxpayer.dob",
  "US-201-29-input": "client.spouse.first_name",
  "US-201-30-input": "client.spouse.last_name",
  "US-201-32-taxid": "client.spouse.ssn",
  "US-201-33-input": "client.spouse.occupation",
  "US-201-34-input": "client.spouse.dob",
  "US-201-42-input": "client.address.street",
  "US-201-44-input": "client.address.city",
  "US-201-45-274": "client.address.state",
  "US-201-46-input": "client.address.zip",
  "US-201-53-input": "client.taxpayer.work_phone",
  "US-201-77-input": "client.taxpayer.ip_pin",
};

export const REPEAT_DUMP_IDS = {
  f1099int: {
    "OSIEdit1-22": "payer",
    "OSIEdit3-504-taxid": "payer_ein",
    "field-OSICtrlE6-55-label": "box1_interest_income",
    "field-OSICtrlE30-290-label": "box2_early_withdrawal_penalty",
    "field-OSICtrlE8-61-label": "box3_us_bond_interest",
    "field-OSICtrlE19-247-label": "box4_federal_withholding",
    "field-OSICtrlE11-111-label": "box8_tax_exempt_interest",
    "field-OSICtrlE12-117-label": "box9_private_activity_bond_interest",
    "field-OSICtrlE17-191-label": "box11_bond_premium",
    "field-OSICtrlE4-134-label": "box13_bond_premium_tax_exempt",
    "field-OSICtrlE20-250-label": "state_withholding",
  },
  w2: {
    "OSIEdit135-37": "employer",
    "OSIEdit44-39-taxid": "employer_ein",
    "OSIEdit2-52": "employer_address.street",
    "OSIEdit140-54": "employer_address.city",
    "OSIEdit138-56": "employer_address.state",
    "OSIEdit139-58": "employer_address.zip",
    "OSICheckBox24-90": "owner",
    "field-OSICtrlE235-555-label": "w2_info.wages",
    "field-OSICtrlE236-558-label": "w2_info.fit_withheld",
    "field-OSICtrlE237-561-label": "w2_info.social_security_wages",
    "field-OSICtrlE238-564-label": "w2_info.social_security_tax_withheld",
    "field-OSICtrlE239-567-label": "w2_info.medicare_wages",
    "field-OSICtrlE240-570-label": "w2_info.medicare_tax_withheld",
    "field-OSICtrlE241-573-label": "w2_info.social_security_tips",
    "field-OSICtrlE242-576-label": "w2_info.allocated_tips",
    "field-OSICtrlE243-579-label": "w2_info.dependent_care_benefits",
    "field-OSICtrlE244-582-label": "w2_info.nonqualified_plans",
    "OSICheckBox13-510": "w2_info.is_retirement_plan",
    "OSICheckBox3-506": "w2_info.is_statutory_employee",
    "OSICheckBox15-514": "w2_info.is_third_party_sick_pay",
    "field-OSICtrlE168-662-label": "w2_info.state_wages_if_different",
    "field-OSICtrlE169-665-label": "w2_info.state_tax_withheld",
    "field-OSICtrlE170-668-label": "w2_info.local_wages_if_different",
    "field-OSICtrlE171-671-label": "w2_info.local_tax_withheld",
    "OSIInPlaceGrid4-1862-input-idx-0": "w2_info.state",
    "OSIInPlaceGrid4-1865-input-idx-0": "w2_info.issuer_state_id_number",
  },
  f1099r: {
    "OSIEdit52-54": "payer",
    "OSIEdit8-34-taxid": "payer_ein",
    "OSIEdit11-40": "payer_address.street",
    "OSIEdit140-42": "payer_address.city",
    "OSIEdit138-44": "payer_address.state",
    "OSIEdit139-46": "payer_address.zip",
    "OSICheckBox7-154": "owner",
    "field-OSICtrlE2-117-label": "box1_gross_distribution",
    "field-OSICtrlE13-136-label": "box2a_taxable_amount",
    "OSICheckBox29-189": "box2b_taxable_amount_not_determined",
    "field-OSICtrlE85-139-label": "box4_federal_withholding",
    "field-OSICtrlE25-123-label": "box5_employee_contributions",
    "OSIEdit27-126-127": "box7_code_1",
    "OSIEdit89-145-146": "box7_code_2",
    "OSICheckBox2-158": "box7_ira_sep_simple",
    "OSICheckBox31-193": "is_total_distribution",
  },
  f1099div: {
    "OSIEdit60-60": "payer",
    "field-OSICtrlE24-187-label": "box1a_ordinary_dividends",
    "field-OSICtrlE3-163-label": "box1b_qualified_dividends",
    "field-OSICtrlE4-166-label": "box2a_total_capital_gain",
    "field-OSICtrlE11-321-label": "box4_federal_withholding",
    "field-OSICtrlE12-324-label": "state_withholding",
    "field-OSIText16-498-569-570": "box7_foreign_tax_paid",
    "OSIEdit31-547-548": "foreign_income_category",
  },
  f1099misc: {
    "OSIEdit19-141": "payer",
    "OSIEdit10-139-taxid": "payer_ein",
    "OSIEdit4-129": "payer_address.street",
    "OSIEdit31-173": "payer_address.city",
    "OSIEdit32-175-176": "payer_address.state",
    "OSIEdit33-178": "payer_address.zip",
    "OSICheckBox11-318": "owner",
    "field-OSIText3-439-459-460": "box1_nonemployee_compensation",
    "field-OSIText56-347-402-403": "box3_other_income",
    "OSIEdit121-313-314": "schedule_c",
  },
  f1099g: {
    "OSIEdit33-367": "payer",
    "OSIEdit14-389-taxid": "payer_ein",
    "OSIEdit16-393": "payer_address.street",
    "OSIEdit17-395": "payer_address.city",
    "OSIEdit18-397": "payer_address.state",
    "OSIEdit19-399": "payer_address.zip",
    "OSIEdit31-24": "owner",
    "field-OSIText3-63-81-82": "unemployment_compensation",
    "field-OSIText33-150-185-186": "state_refund",
    "field-OSIText6-43-195-196": "fit_withheld",
    "field-OSIText2-219-267-268": "state_tax_withheld",
    "OSIEdit9-223": "issuer_state_id_number",
  },
  sch_c: {
    "OSIEdit1-26": "business_activity",
    "OSIEdit2-28": "business_code",
    "OSIEdit3-30": "business_name",
    "OSIEdit6-32-taxid": "ein",
    "OSICheckBox31-345": "is_single_member_llc",
  },
  dependents: {
    "US-301-2-input": "first_name",
    "US-301-3-input": "last_name",
    "US-301-5-input": "dob",
    "US-301-8-taxid": "ssn",
    "US-301-9-309": "relationship",
    "US-301-10-input": "months_lived_at_home",
    "US-301-11-310": "type",
    "US-301-12-311": "eic",
    "US-301-13-312": "child_tax_credit",
    "US-301-14-313": "claimed_by",
  },
  f1098t: {
    "OSIEdit2-36": "owner",
    "OSIEdit3-30": "student_first_name",
    "OSIEdit4-32": "student_last_name",
    "OSIEdit5-34-taxid": "student_ssn",
    "OSIEdit57-162": "prior_years_aoc_claimed",
    "OSIEdit31-115": "institution_name",
    "OSIEdit44-125-taxid": "institution_ein",
    "OSIEdit27-113": "institution_address.street",
    "OSIEdit60-127": "institution_address.city",
    "OSIEdit61-129": "institution_address.state",
    "OSIEdit62-131": "institution_address.zip",
    "field-OSIText44-58-70-71": "qualified_tuition_and_fees",
  },
};

const SKIP_SCREEN =
  /Chevron|Select form|Manual Entry|Nothing to see|Paid Preparer|^Income$|^Deductions$|^Credits$|^State & Local$|^Miscellaneous Forms$|^Payments, Penalties|^Penalties and Interest/;
const JUNK_LABEL = /^(expanded detail input|tax id input|tax id dropdown|Select dropdown|Search)$|^OSIEdit/;

function dumpValue(f) {
  if (f.type === "checkbox") return f.checked === true;
  const v = f.displayValue ?? f.value;
  if (v == null || v === "" || v === "Select") return undefined;
  return money(v) ?? v;
}

function getByPcPath(payload, pcPath) {
  const parts = pcPath.replace(/\[(\d+)\]/g, ".$1").split(".");
  let cur = payload.profile;
  for (const p of parts) {
    if (cur == null) return undefined;
    cur = cur[p];
  }
  return cur;
}

function buildDictionary(dump, payload) {
  const fields = [];
  const seen = new Set();

  const push = (entry) => {
    const key = `${entry.pc ?? ""}|${entry.dump?.id ?? ""}|${entry.dump?.screen ?? ""}|${entry.index ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    fields.push(entry);
  };

  for (const s of dump.screens ?? []) {
    if (s.supersededBy) continue;
    if (s.key === "Client Information") continue;
    if (SKIP_SCREEN.test(s.key) || SKIP_SCREEN.test(s.title ?? "")) continue;
    const isSchCStmt = /Income Statement/.test(s.key);
    const form =
      s.key.startsWith("Pensions, IRAs") ? "f1099r"
      : s.key.startsWith("Dividend Income") ? "f1099div"
      : s.key.startsWith("Tax Refund, Unempl") ? "f1099g"
      : s.key.startsWith("SS Benefits") ? "f1099misc"
      : s.key.startsWith("Business Income (Sch C)") ? "sch_c"
      : s.key.startsWith("Education Credits") ? "f1098t"
      : s.key === "General" || s.key === "Client Information" ? "client"
      : s.key.startsWith("Dependents") ? "dependents"
      : s.key.startsWith("Itemized Deductions") ? "sch_a"
      : s.key.startsWith("S-Corp Info") ? "k1_s_corp"
      : null;
    const entryN = Number((s.key.match(/(?:Entry|Details) #(\d+)$/) || [])[1] ?? 0);
    const index = entryN > 0 ? entryN - 1 : undefined;

    for (const f of s.fields ?? []) {
      const id = f.attributes?.id;
      if (!id || /_choice$|QuickEntry-grid-search/.test(id)) continue;
      if (isPriorYearCol(f.grid?.column)) continue;
      const value = dumpValue(f);
      if (value === undefined || value === false) continue;
      if (/^QuickEntry-/.test(id) && /Quick Entry:/.test(s.title ?? s.key)) continue;

      let pc;
      if (form === "client") pc = CLIENT_DUMP_IDS[id];
      else if (form === "sch_a" && /cash contributions/i.test(f.grid?.row ?? "")) {
        pc = "sch_a.cash_contributions";
      } else if (form === "sch_c" && isSchCStmt && f.grid?.column === "Federal") {
        const row = cleanRow(f.grid.row);
        const incomePath = SCH_C_INCOME_ROWS[row];
        const exp = SCH_C_EXPENSE_ROWS[row];
        if (incomePath) pc = index != null ? `sch_c.${index}.income_statement.${incomePath}` : `sch_c.income_statement.${incomePath}`;
        else if (exp) pc = index != null ? `sch_c.${index}.income_statement.expenses.${exp}` : `sch_c.income_statement.expenses.${exp}`;
        else if (typeof value === "number") {
          const others = getByPcPath(payload, index != null ? `sch_c.${index}.income_statement.expenses.other_expenses` : "sch_c.income_statement.expenses.other_expenses") ?? [];
          const oi = others.findIndex((o) => o.description === row);
          if (oi >= 0) pc = `sch_c.${index}.income_statement.expenses.other_expenses.${oi}.amount`;
        }
      } else if (form && REPEAT_DUMP_IDS[form]?.[id]) {
        pc = index != null ? `${form}.${index}.${REPEAT_DUMP_IDS[form][id]}` : `${form}.${REPEAT_DUMP_IDS[form][id]}`;
      }
      const stem = pc
        ?.replace(/^(f1099r|f1099div|f1099misc|f1099g|sch_c|f1098t|dependents)\.\d+\./, "$1.")
        ?.replace(/other_expenses\.\d+\./, "other_expenses.");
      const ftusa = stem ? PC_TO_FTUSA[pc] || PC_TO_FTUSA[stem] : undefined;
      const payloadValue = pc ? getByPcPath(payload, pc) : undefined;
      if (!pc && form === "f1099r") continue;
      if (!pc && JUNK_LABEL.test(f.label || "") && !f.grid?.row) continue;
      if (!pc) continue;

      const label = !JUNK_LABEL.test(f.label || "") ? f.label : cleanRow(f.grid?.row) || f.label;
      push({
        pc,
        value: payloadValue !== undefined ? payloadValue : value,
        dump: { id, label, type: f.type, screen: s.key, title: s.title || undefined },
        ...(index != null ? { index } : {}),
        ...(ftusa ? { ftusa } : {}),
      });
    }
  }

  const mapped = fields.filter((f) => f.pc && f.ftusa).length;
  return {
    _comment:
      "ProConnect valued fields from the dump. Named Sch C / Sch A lines use grid.row; unlabeled OSI and prior-year columns are dropped.",
    _meta: {
      source: dump.meta?.source,
      dumpExtractedAt: dump.meta?.extractedAt,
      engagementId: payload.engagementId,
      screens: dump.screens?.length ?? 0,
      fieldCount: fields.length,
      mappedToFtusa: mapped,
    },
    fields,
  };
}

// Payload arrays extract builds by hand; keyed entries are attached to them by entry index.
const KEYED_ARRAYS = {
  dependents: "dependents",
  w2: "w2",
  f1099int: "f1099int",
  f1099r: "f1099r",
  f1099div: "f1099div",
  f1099g: "f1099g",
  ss_misc: "f1099misc",
  sch_c: "sch_c",
  sch_e: "sch_e",
  f1098t: "f1098t",
  sch_d: "f1099b",
  f1095a: "f1095a",
  f2441_providers: "f2441_providers",
  f2441_dependents: "f2441_dependents",
};
const SENSITIVE_LABEL = /social security|ssn|taxid|tax id|telephone|phone|e-mail|email|theft protection pin|\bpin\b|driver'?s license|state id #|routing|account number|bank account|^preparer|^designee/i;
const SSN_LIKE = /\b\d{3}-?\d{2}-?\d{4}\b/;

function keyedValue(f) {
  if (f.type === "checkbox" || f.type === "radio") return f.checked === true ? true : undefined;
  const v = f.displayValue ?? f.value;
  if (v == null || v === "" || v === "Select") return undefined;
  const raw = String(v).replace(/,/g, "").trim();
  if (/^0\d+$/.test(raw)) return raw;
  return money(v) ?? v;
}

// Every dumped value under its mapping/pc-federal-dictionary.json key. Root forms go to
// profile._keyed; Entry #n / Quick Entry row n of repeat forms to profile.pc_items[form][n-1]._keyed.
export function buildKeyed(dump, dictionary, payload, dumpReplacements = []) {
  const rows = new Map(dictionary.fields.map((r) => [`${r.form}|${r.dumpId}`, r]));
  const root = {};
  const items = {};
  const formsWithEntries = new Set(
    (dump.screens ?? []).filter((s) => entryOf(s)).map((s) => formOf(s).form)
  );
  // Values extract already places come from the anonymized payload; the rest get the dump's
  // replacements and drop anything that still looks like PII.
  const scrub = (row, value, index) => {
    if (row.pc) {
      const m = row.pc.match(/^(dependents|w2|f1099int|f1099r|f1099div|f1099misc|f1099g|sch_c|f1098t)\.(.+)$/);
      const anon = getByPcPath(payload, m ? `${m[1]}.${index ?? 0}.${m[2]}` : row.pc);
      if (anon !== undefined) return anon;
    }
    if (typeof value !== "string") return value;
    let out = value;
    for (const [from, to] of dumpReplacements) out = out.split(from).join(to);
    // A property index number "(PIN)" is a parcel id (anonymized via dumpReplacements), not an identity PIN.
    const labelText = `${row.label ?? ""} ${row.section ?? ""} ${row.dumpId}`.replace(/property index number \(pin\)/i, "");
    if (SENSITIVE_LABEL.test(labelText) || SSN_LIKE.test(out)) return undefined;
    return out;
  };
  let unknown = 0;
  const recaptured = recapturedScreens(dump);

  for (const s of dump.screens ?? []) {
    if (DICT_SKIP_SCREEN.test(s.key) || !s.fields?.length || recaptured.has(s)) continue;
    const { form } = formOf(s);
    const entry = entryOf(s);
    // A repeat form's landing page repeats Entry #1; only use it when there are no entry screens.
    if (!entry && formsWithEntries.has(form) && !SINGLE_INSTANCE.has(form)) continue;
    for (const f of s.fields) {
      const id = f.attributes?.id;
      if (!id) continue;
      const qe = id.match(/idx-(\d+)/);
      const row = rows.get(`${form}|${qe ? id.replace(/idx-\d+/, "idx-0") : id}`);
      if (!row) {
        if (keyedValue(f) !== undefined) unknown++;
        continue;
      }
      const index = SINGLE_INSTANCE.has(form) ? null : entry ? entry - 1 : qe && row.quickEntry ? Number(qe[1]) : row.repeat ? 0 : null;
      const raw = keyedValue(f);
      if (raw === undefined) continue;
      const value = scrub(row, raw, index);
      if (value === undefined) continue;
      if (index == null) {
        root[row.key] ??= value;
        continue;
      }
      items[form] ??= [];
      items[form][index] ??= { _keyed: {} };
      items[form][index]._keyed[row.key] ??= value;
    }
  }
  for (const list of Object.values(items)) for (let i = 0; i < list.length; i++) list[i] ??= { _keyed: {} };

  const profile = payload.profile;
  profile._keyed = root;
  profile.pc_items = items;
  const misaligned = [];
  for (const [form, arrayName] of Object.entries(KEYED_ARRAYS)) {
    const arr = profile[arrayName];
    if (!items[form] || !Array.isArray(arr)) continue;
    if (arr.length !== items[form].length) {
      misaligned.push(`${form}: ${items[form].length} keyed vs ${arr.length} ${arrayName}`);
      continue;
    }
    arr.forEach((item, i) => {
      item._keyed = items[form][i]._keyed;
    });
  }
  return { rootCount: Object.keys(root).length, itemForms: Object.fromEntries(Object.entries(items).map(([k, v]) => [k, v.length])), unknown, misaligned };
}

async function main() {
  const argv = process.argv.slice(2);
  const anonymizeDump = argv.includes("--anonymize-dump");
  const aprilIdx = argv.findIndex((a) => a === "--april-id" || a.startsWith("--april-id="));
  const aprilIdArg = aprilIdx < 0 ? null : argv[aprilIdx].split("=")[1] || argv[aprilIdx + 1];
  const args = argv.filter((a, i) => a !== "--keep-dump" && a !== "--anonymize-dump" && i !== aprilIdx && !(aprilIdx >= 0 && !argv[aprilIdx].includes("=") && i === aprilIdx + 1));
  const dumpPath = path.resolve(
    ROOT,
    args[0] ?? dumpForAprilId(aprilIdArg) ?? latestScrapeDump() ?? "dumps/pc_dump.json"
  );
  const keepDump = !anonymizeDump || dumpPath.startsWith(SCRAPE_OUT + path.sep);
  const dump = JSON.parse(await readFile(dumpPath, "utf8"));
  const extras = supplementalDumpsForAprilId(aprilIdArg ?? dump.meta?.aprilId, dumpPath).map((p) =>
    JSON.parse(readFileSync(p, "utf8"))
  );
  const merged = extras.length ? mergeDumpScreens(dump, extras) : dump;
  const raw = buildRaw(merged);
  const { payload, dumpReplacements } = anonymizeExtract(raw, dump);
  const pcDictionary = JSON.parse(await readFile(path.join(ROOT, "mapping", "pc-federal-dictionary.json"), "utf8"));
  const keyed = buildKeyed(merged, pcDictionary, payload, dumpReplacements);
  const k1Forms = (((payload.profile.form_staging_data ??= {}).k1_related ??= {}).k1_forms ??= []);
  k1Forms.push(...partnershipK1From(payload.profile.pc_items?.k1_partnership, merged));

  const federalRows = pcFederalSummaryRows(dump.checkReturn);
  const taxable = federalRows.find((r) => /^taxable income$/i.test(r.title ?? ""));
  if (federalRows.length) {
    payload.profile.federal_summary = {
      taxable_income: taxable?.amount ?? null,
      rows: federalRows,
    };
  }

  // Runs are named by the client's April ID (scraper prompt / --april-id); engagementId stays for tracing.
  const aprilId = aprilIdArg ?? dump.meta?.aprilId ?? null;
  if (aprilId) payload.aprilId = aprilId;
  const runId = aprilId ?? payload.engagementId ?? "proconnect";
  const defaultOut = path.join(ROOT, "runs", runId, "payload.json");
  const outPath = path.resolve(args[1] ?? defaultOut);
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(payload, null, 2)}\n`);

  const dict = buildDictionary(merged, payload);
  const dictPath = path.join(path.dirname(outPath), "pc-dictionary.json");
  await writeFile(dictPath, `${JSON.stringify(dict, null, 2)}\n`);
  await writeFile(path.join(ROOT, "mapping", "pc-dictionary.json"), `${JSON.stringify(dict, null, 2)}\n`);

  const summaries = await writePcCheckReturnSummaries(dump, path.dirname(outPath), US_STATE_CODE_TO_NAME);

  if (!keepDump) {
    const dumpText = await readFile(dumpPath, "utf8");
    await writeFile(dumpPath, applyDumpReplacements(dumpText, dumpReplacements));
  }

  console.log(`Wrote ${outPath}`);
  console.log(`Wrote ${dictPath}`);
  if (summaries.federal) console.log(`Wrote pc-federal-summary.csv (${summaries.federal} rows)`);
  else console.log(dump.checkReturn ? `! Check return captured but no summary rows parsed${summaries.error ? ` (${summaries.error})` : ""}` : "(no Check return capture in this dump)");
  for (const st of summaries.states) {
    console.log(st.state && st.rows ? `Wrote pc-state-summary-${st.state}.csv (${st.rows} rows)` : `! state summary "${st.label}" ${st.state ? "had no rows" : "names no state"}`);
  }
  console.log(`Wrote ${path.join(ROOT, "mapping", "pc-dictionary.json")}`);
  if (!keepDump) console.log(`Anonymized PII in ${dumpPath}`);
  console.log(
    JSON.stringify(
      {
        filing_status: payload.profile.client.filing_status,
        f1099r: payload.profile.f1099r.length,
        f1099div: payload.profile.f1099div.length,
        f1099g: payload.profile.f1099g.length,
        f1099misc: payload.profile.f1099misc.length,
        sch_c: payload.profile.sch_c.length,
        sch_e: payload.profile.sch_e.length,
        f1095a: payload.profile.f1095a.length,
        f1099hc: payload.profile.f1099hc.length,
        f2441_providers: payload.profile.f2441_providers.length,
        k1_s_corp: payload.profile.form_staging_data?.k1_related?.k1_forms?.filter((k) => k.k1_type === "S_CORPORATION").length ?? 0,
        k1_partnership: payload.profile.form_staging_data?.k1_related?.k1_forms?.filter((k) => k.k1_type === "PARTNERSHIP").length ?? 0,
        f1098t: payload.profile.f1098t.length,
        dependents: payload.profile.dependents.length,
        federal_estimated: payload.profile.primary?.estimated_tax_payments?.federal?.payment?.amount ?? 0,
        state_estimated: payload.profile.primary?.estimated_tax_payments?.state?.payment?.amount ?? 0,
        dictionaryFields: dict._meta.fieldCount,
        keyedRoot: keyed.rootCount,
        keyedItems: keyed.itemForms,
        keyedUnknownIds: keyed.unknown,
        ...(keyed.misaligned.length ? { keyedMisaligned: keyed.misaligned } : {}),
        mappedToFtusa: dict._meta.mappedToFtusa,
      },
      null,
      2
    )
  );
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) await main();
