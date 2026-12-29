#!/usr/bin/env node
// Builds mapping/pc-federal-dictionary.json: every federal ProConnect input
// from an empty-return screen dump, flattened to one row per (form, DOM id).
// Rows carry the payload `pc` path when extract-pc-dump already places them,
// and the FTUSA concept/ids when bindings.json binds that path.
//
//   node mapping/build-pc-dictionary.js [dumps/empty_pc_dump.json] [--supplement dumps/other_dump.json ...] [--extend dumps/newer_empty_dump.json ...]
//
// Extend dumps are newer empty-return scrapes read like the primary but after the supplements,
// so they only add (form, id) rows the existing dumps never had and existing keys don't move.
// Supplement dumps (valued returns) add screens the empty dump never opened,
// e.g. Dependents and 1099-R/DIV detail entries. Their values are not copied.

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLIENT_DUMP_IDS,
  REPEAT_DUMP_IDS,
  SCH_C_EXPENSE_ROWS,
  SCH_C_INCOME_ROWS,
} from "../lib/extract-pc-dump.js";
import bindings from "./bindings.json" with { type: "json" };
import ftusaDict from "../ftusa/ftusa-dictionary.json" with { type: "json" };

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const OUT = join(HERE, "pc-federal-dictionary.json");

// Form slug per ProConnect nav title; `pcForm` is the extract-pc-dump namespace.
export const FORMS = {
  "General": { form: "client", pcForm: "client" },
  "Client Information": { form: "client", pcForm: "client" },
  "Dependents": { form: "dependents", pcForm: "dependents" },
  "Misc. Info./Direct Deposit": { form: "misc_info" },
  "2025 Estimated Payments": { form: "estimates_2025" },
  "Penalties and Interest (2210)": { form: "f2210" },
  "Extensions (4868, 2350, 8868)": { form: "extensions" },
  "Wages, Salaries, Tips (W-2)": { form: "w2", pcForm: "w2" },
  "Interest Income (1099-INT, 1099-OID)": { form: "f1099int", pcForm: "f1099int" },
  "Dividend Income (1099-DIV)": { form: "f1099div", pcForm: "f1099div" },
  "Pensions, IRAs (1099-R)": { form: "f1099r", pcForm: "f1099r" },
  "Gambling Winnings / Losses (W-2G)": { form: "w2g" },
  "SS Benefits, Alimony, Misc. Income": { form: "ss_misc", pcForm: "f1099misc" },
  "Tax Refund, Unempl. Comp. (1099-G)": { form: "f1099g", pcForm: "f1099g" },
  "Education Distributions (1099-Q)": { form: "f1099q" },
  "ABLE Distributions (1099-QA)": { form: "f1099qa" },
  "Business Income (Sch C)": { form: "sch_c", pcForm: "sch_c" },
  "S-Corp Info (1120S K-1)": { form: "k1_s_corp", pcForm: "k1_s_corp" },
  "Rental and Royalty Income (Sch E)": { form: "sch_e" },
  "Farm Income (Sch F, 4835)": { form: "sch_f" },
  "Depreciation": { form: "f4562" },
  "Adjustments to Income": { form: "adjustments" },
  "Itemized Deductions (Sch A)": { form: "sch_a", pcForm: "sch_a" },
  "Moving Expenses (3903)": { form: "f3903" },
  "Investment Interest (4952)": { form: "f4952" },
  "Business Use of Home (8829)": { form: "f8829" },
  "Vehicle/Emp. Bus. Expense (2106)": { form: "f2106" },
  "General Business and Vehicle Cr.": { form: "f3800" },
  "Fuel Tax Credit (4136)": { form: "f4136" },
  "Adoption Credit (8839)": { form: "f8839" },
  "Education Credits (1098-T, 8863)": { form: "f1098t", pcForm: "f1098t" },
  // Children of the collapsed "Premium Tax Credit (1095-A, 8962)" / "Dependent Care Credit (2441)" groups.
  "Premium Tax Credit": { form: "f8962" },
  "Form 1095-A - Health Insurance Marketplace Statement": { form: "f1095a" },
  "Children, Dependents": { form: "f2441_dependents" },
  "Care Providers": { form: "f2441_providers" },
  "MA Schedule HC": { form: "ma_hc" },
  "Alt. ID for the Exemp. Credit": { form: "alt_id_exemp_credit" },
  "GAForm 500-NOL": { form: "ga_form_500_nol" },
  "Kentucky Inventory Tax Credit": { form: "ky_inventory_tax_credit" },
  "Kentucky Inventory Tax Credit Worksheet (WKS INV)": { form: "ky_inventory_tax_wks" },
  "Michigan": { form: "michigan" },
  "Michigan Net Operatiing Loss Schedule MI-1045": { form: "mi_1045_nol" },
  "Missouri Form MO-2ENT (E-file only)": { form: "mo_2ent" },
  "New York EZ ITC & EIC Credits (Form IT-603)": { form: "ny_it603_ez_itc_eic" },
  "Ohio Credits": { form: "ohio_credits" },
  "CA Form 3805Z - Wks I, Sec B, Part I": { form: "ca_3805z_wks_i_b_i" },
  "CA Form 3805Z- Wks I, Sec B, Part II": { form: "ca_3805z_wks_i_b_ii" },
  "CA Form 3805Z - Wks I, Sec B, Part III": { form: "ca_3805z_wks_i_b_iii" },
  "HI Credit for Renewable Energy Technologies": { form: "hi_renewable_energy" },
  "HI Credit for Renewable Energy Technologies (N-342A e-File Only)": { form: "hi_renewable_energy_n342a" },
  "NY Conservation Easement Credit (IT-242) Easement Identity Info.": { form: "ny_it242_easement_id" },
  "NY Conservation Easement Credit (IT-242) Individual": { form: "ny_it242_individual" },
  "NY Conservation Easement Credit (IT-242) Passthrough": { form: "ny_it242_passthrough" },
  "IL Cred for Qualified Ed - Children": { form: "il_cred_qual_ed_children" },
  "IL Cred for Qualified Ed - Schools": { form: "il_cred_qual_ed_schools" },
  "MA Lead Paint Credit": { form: "ma_lead_paint_credit" },
  "MA Lead Paint Credit for Passthru Entities": { form: "ma_lead_paint_passthru" },
  "ME 1099ME Withholding from Pship": { form: "me_1099me_pship" },
  "ME 1099ME Withholding from Scorp": { form: "me_1099me_scorp" },
  "ME 1099ME Withholding from Trust": { form: "me_1099me_trust" },
  "MI First-Time Home Buyer Savings": { form: "mi_home_buyer_savings" },
  "MI First-Time Home Buyer Withdrawals": { form: "mi_home_buyer_withdrawals" },
  "NY Mortgage Credit (IT-256) - Ind": { form: "ny_it256_ind" },
  "NY Mortgage Credit (IT-256) - K-1": { form: "ny_it256_k1" },
  "CTC, EIC, Oth Credits": { form: "credits" },
  "Credit to Holders of Tax Credit Bonds (8912)": { form: "f8912" },
  "Alternative Minimum Tax (6251)": { form: "f6251" },
  "Household Employment Tax (Sch H)": { form: "sch_h" },
  "Children Under 18 (8615)": { form: "f8615" },
  "Parent's Election (8814)": { form: "f8814" },
  "Elections": { form: "elections" },
  "Foreign Withholding (RRB-1042S, 1042-S, SSA-1042S)": { form: "f1042s" },
  "Statement of Withholding on Dispositions (8288-A)": { form: "f8288a" },
  "Foreign Partner's Information Statement (8805)": { form: "f8805" },
  "Tentative Refund (1045)/Net Operating Loss (172)": { form: "f1045" },
  "Claim for Refund (843)": { form: "f843" },
  "Discharge of Indebtedness (982)": { form: "f982" },
  "Deceased Taxpayer (1310)": { form: "f1310" },
  "Multiple Support (2120)": { form: "f2120" },
  "Notice Concerning Fiduciary Rel. (56)": { form: "f56" },
  "Power of Att. (2848)/Info Auth (8821)": { form: "f2848" },
  "Disclosure Stmt. (8275, 8275-R)": { form: "f8275" },
  "Release of Exemption (8332)": { form: "f8332" },
  "Injured Spouse Allocation (8379)": { form: "f8379" },
  "Asset Acquisition Statement (8594)": { form: "f8594" },
  "Change of Address (8822, 8822-B)": { form: "f8822" },
  "Treaty-Based Rtn. (8833)": { form: "f8833" },
  "Pre-Screening Notice for Emp (8850)": { form: "f8850" },
  "Innocent Spouse Relief (8857)": { form: "f8857" },
  "EIC/CTC/ODC/AOC After Disallowances (8862)": { form: "f8862" },
  "Installment Agreement (9465)": { form: "f9465" },
  "Employer I.D. No. App. (SS-4)": { form: "ss4" },
  "Ind Taxpayer I.D. No. App. (W-7)": { form: "w7" },
  "Shareholder Return PFIC/QEF (8621)": { form: "f8621" },
  "Int. Comp/ Look-Back Method (8697)": { form: "f8697" },
  "Transferor of Prop to Foreign Corp (926)": { form: "f926" },
  "Limitation on Business Interest Expense (8990)": { form: "f8990" },
  "Global Intangible Low-Taxed Income (8992)": { form: "f8992" },
  "Qualified Opportunity Fund Investments (8997)": { form: "f8997" },
  "EECB Deduction (7205)": { form: "f7205" },
  "Partner's Report of Property Distr. (7217)": { form: "f7217" },
  "Trump Account Election (4547)": { form: "f4547" },
  "2026 Estimated Tax (1040-ES)": { form: "f1040es" },
  "Withholding Certificate (W-4/W-4P/W-4R)": { form: "w4" },
  "Federal Net Operating Loss": { form: "nol" },
  "Prior Year Form 172": { form: "f172_prior" },
  "Schedule D/4797/etc.": { form: "sch_d" },
  "Form 2439": { form: "f2439" },
  "Partnership Info (1065 K-1)": { form: "k1_partnership" },
  "Estate or Trust Info (1041 K-1)": { form: "k1_trust" },
  "REMIC Information": { form: "remic" },
  "Oil & Gas - Set Information": { form: "oil_gas_set" },
  "Oil & Gas - Property Information": { form: "oil_gas_property" },
  // Children of the collapsed "Direct Input (4562)" group.
  "Direct Input": { form: "f4562_direct" },
  "Direct Input (continued)": { form: "f4562_direct_cont" },
  // Children of the collapsed "Noncash Contributions (8283)" group.
  "Donee Information": { form: "f8283_donee" },
  "Donated Property of $5,000 or Less (Section A)": { form: "f8283_a" },
  "Donated Property Over $5,000 (Section B)": { form: "f8283_b" },
  "Form 2555 General Info": { form: "f2555_general" },
  "Foreign Wages (2555)": { form: "f2555_wages" },
  "Health Savings Accounts (8889)": { form: "f8889" },
  "Medical Savings Accounts (8853)": { form: "f8853_msa" },
  "L/T Care Insurance Contracts (8853)": { form: "f8853_ltc" },
  "Foreign Tax Credit (1116)": { form: "f1116" },
  "Foreign Tax Credit C/O (1116)": { form: "f1116_co" },
  "Foreign Tax Credit C/O - AMT (1116)": { form: "f1116_co_amt" },
  "Retirement Plan Taxes (5329)": { form: "f5329" },
  "Early Roth Distributions (5329)": { form: "f5329_roth" },
  "Self-Employment Tax (Schedule SE)": { form: "sch_se" },
  "Tax on Acc Dist of Trusts (4970)": { form: "f4970" },
  "Schedule J, Recapture, Other Taxes": { form: "other_taxes" },
  "Deduction Recoveries Worksheet (Form 8960)": { form: "f8960" },
  "Original Prior Year 965 Tax Liabilities": { form: "f965_original" },
  "Transfers In of 965 Tax Liabilities": { form: "f965_transfers" },
  "Recapture, Payments, and Penalties (4255)": { form: "f4255" },
  "Federal Prior Year Summary": { form: "prior_year" },
  "Nonresident Alien (1040-NR)": { form: "f1040nr" },
  "Foreign Partner's Interests Transferred (Sch P)": { form: "f1040nr_sch_p" },
  "General Information and Federal (1040X)": { form: "f1040x" },
  "Change in Accounting Meth (3115)": { form: "f3115" },
  "Change in Depr or Amort (3115)": { form: "f3115_depr" },
  "Request for Copy of Tax Return (4506)": { form: "f4506" },
  "Request for Transcript of Tax Return (4506-T)": { form: "f4506t" },
  "Information of U.S. Persons": { form: "f5471" },
  "Sch B - US Shareholder (5471)": { form: "f5471_sch_b" },
  "Sch. E - Income, War Profits, and Excess Profits Taxes Paid or Accrued (5471)": { form: "f5471_sch_e" },
  "Sch. G-1 - Cost Sharing Arrangement (5471)": { form: "f5471_sch_g1" },
  "Sch. H - Current Earnings and Profits (5471)": { form: "f5471_sch_h" },
  "Sch. H-1 - Pro Rata Share for Corporate AMT (5471)": { form: "f5471_sch_h1" },
  "Sch I - Stockholder's Inc. (5471)": { form: "f5471_sch_i" },
  "Sch I-1 - Glo. Intangible Low-Taxed Inc. (5471)": { form: "f5471_sch_i1" },
  "Sch J - Acc. E&P of Controlled Foreign Corp. (5471)": { form: "f5471_sch_j" },
  "Sch. O - Pt. I U.S. Officers (5471)": { form: "f5471_sch_o1" },
  "Sch. O - Pt. II Sec. A (5471)": { form: "f5471_sch_o2a" },
  "Sch. O - Pt. II Sec. B (5471)": { form: "f5471_sch_o2b" },
  "Sch. O - Pt. II Sec. C/D (5471)": { form: "f5471_sch_o2cd" },
  "Sch. O - Pt. II Sec. E (5471)": { form: "f5471_sch_o2e" },
  "Sch P - Previously Taxed Earnings and Profits (5471)": { form: "f5471_sch_p" },
  "Sch Q - CFC Income by CFC Income Groups (5471)": { form: "f5471_sch_q" },
  "Sch R - Distributions From a Foreign Corporation (5471)": { form: "f5471_sch_r" },
  "Tax Shelter Statement (8886)": { form: "f8886" },
  "Entities & Individuals Involved in Reportable Transaction": { form: "f8886_entities" },
  "Foreign Bank Account (114)": { form: "fbar" },
  "Statement of Foreign Assets (8938)": { form: "f8938" },
  "Identity Theft Affidavit": { form: "f14039" },
  "Business Identity Theft Affidavit": { form: "f14039b" },
  // Children of the collapsed "Certain Excise Taxes (4720)" group.
  "Miscellaneous": { form: "f4720" },
  "Tax Activity": { form: "f4720_activity" },
  "Persons Taxed": { form: "f4720_persons" },
  "4720 Amended Return": { form: "f4720_amended" },
};

// Every detail tab is labelled "Entry #1"; these forms still hold one instance per return.
export const SINGLE_INSTANCE = new Set([
  "client", "misc_info", "estimates_2025", "f2210", "extensions", "adjustments", "sch_a", "f4952",
  "credits", "f6251", "sch_h", "f8615", "elections", "f982", "f1310", "f8379", "f8822", "f8857",
  "f8862", "f9465", "ss4", "f8990", "f7205", "f1045", "f8962", "f1040es", "f1040x",
]);

// Nav nodes that don't navigate: section headers and collapsible groups re-capture the prior page.
export const SKIP_SCREEN =
  /^Chevron |^Select form$|^Manual Entry Forms$|^Paid Preparer's Due Diligence|^(Income|Deductions|Credits|Taxes|Other|State & Local|Miscellaneous Forms|Payments, Penalties & Extensions|Modifications|Contributions|Other Credits|Other State Tax Credit|Part-Yr\.\/Nonres\. Information)$/;
// Newer scrapes record collapsible groups without the "Chevron" prefix; they still re-capture
// the page before them, so a non-tab screen whose inputs equal the previous screen's is skipped.
export function recapturedScreens(dump) {
  const out = new Set();
  const ids = (s) => (s.fields ?? []).map((f) => f.attributes?.id ?? "").join("|");
  const screens = dump.screens ?? [];
  for (let i = 1; i < screens.length; i++) {
    const s = screens[i];
    if (s.detailsGroup || s.contentChanged !== false || !s.fields?.length) continue;
    if (ids(s) === ids(screens[i - 1])) out.add(s);
  }
  return out;
}

const JUNK_LABEL = /^(expanded detail input|tax id input|tax id dropdown|Select dropdown|Search|)$|^OSI|^QuickEntry-|^US-\d/;
const NOISE_COLUMN = /^NOTE|^Note:|^View All$|^New Tab$|^Entering |^Consent |^Include |^Nonbusiness |^General Information/;
const NOISE_SECTION = /^(New Tab|Federal|Federal & State|Taxpayer|Spouse|Direct|Date)$|^NOTE/;
const PRIOR_YEAR = /prior year|\(PYA\)/i;
// Valued dumps put payer names in grid column headers; only trust structural columns there.
const KNOWN_COLUMN = /^(Taxpayer|Spouse|Federal|Vehicle \d+|Code|Amount|Direct|Indirect|State|Local)$/;
// A bare key means the Federal column; other columns get a __suffix.
const FEDERAL_COLUMN = /^federal(\s+amounts?)?$/i;
const STATE_COLUMN = /^(state|st\.)\b/i;
const TAX_YEAR = 2025;

// Year rows/columns ("2024", "2024 Amounts") shift every season; key them relative to TAX_YEAR.
function relativeYear(s) {
  return String(s ?? "").replace(/^((?:19|20)\d\d)\b/, (y) => (Number(y) === TAX_YEAR ? "cy" : `py${TAX_YEAR - Number(y)}`));
}

function cleanText(s) {
  return String(s ?? "")
    .replace(/\s*\((?:Click|click) on button to expand[^)]*\)?/g, "")
    .replace(/\s*\[(?:Override|Adjust)\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// IRS box / line / column reference from a "(5A) Ordinary dividends" or "(b) Name" label.
export function lineOf(...texts) {
  for (const t of texts) {
    const m = cleanText(t).match(/^\((\d+[A-Za-z]?|[a-z])\)\s/);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

function slug(s, max = 48) {
  const out = cleanText(s)
    .toLowerCase()
    .replace(/^\((\w{1,3})\)\s*/, "$1_")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return out.length > max ? out.slice(0, max).replace(/_[^_]*$/, "") : out;
}

export function formOf(screen) {
  const title = screen.path?.[0] ?? screen.key;
  if (FORMS[title]) return FORMS[title];
  // State & Local screens: "AL Income", "WI Sch. VC". Keep slugs unique enough
  // that two titles don't collapse (overrides live in FORMS).
  if (/^[A-Z]{2}\s/.test(title)) return { form: slug(title, 40) };
  return { form: slug(title, 24), unknownForm: true };
}

function tabOf(screen) {
  const p = screen.path ?? [];
  if (p[1] !== "Details" || !p[2] || p[2] === "Details") return null;
  return p[2];
}

export function entryOf(screen) {
  const m = (screen.key ?? "").match(/Entry #(\d+)$/);
  return m ? Number(m[1]) : null;
}

// Dropdown choices ({ value, text }) from every dump that captured them, by value, first text wins.
// null when neither side has any (dumps scraped before options were recorded).
function mergeOptions(a, b) {
  const out = [...(a ?? [])];
  const seen = new Set(out.map((o) => o.value));
  for (const o of b ?? []) {
    if (o == null || seen.has(o.value)) continue;
    seen.add(o.value);
    out.push({ value: o.value, text: o.text });
  }
  return out.length ? out : null;
}

// Text typed into a dump's inputs; a dropdown option equal to one is the return's own data.
function typedValues(dump) {
  const out = new Set();
  for (const s of dump.screens ?? []) {
    for (const f of s.fields ?? []) {
      if (f.type !== "select" && typeof f.value === "string" && f.value.trim().length > 2) out.add(f.value.trim());
    }
  }
  return out;
}

// PC's fixed choices only: no "Select" placeholder, no "name or number" pick-lists (they list the
// return's own Sch C / 2555 / dependent entries) and no option repeating a value typed into the return.
function staticOptions(f, typed) {
  if (!f.options?.length || /name or number/i.test(f.label ?? "")) return null;
  const out = f.options.filter((o) => {
    const text = String(o?.text ?? "").trim();
    return text && !/^select$/i.test(text) && !typed.has(text);
  });
  return out.length ? out : null;
}

// Only control state is a PC default; text values in the "empty" return are client PII (name).
function defaultOf(f) {
  if (f.type === "checkbox" || f.type === "radio") return f.checked === true ? true : undefined;
  if (f.type !== "select") return undefined;
  const v = f.displayValue ?? f.value;
  if (v == null || v === "" || v === "Select") return undefined;
  return v;
}

// All-caps lines are column headers (TAXPAYER, SPOUSE) except form-number sub-headers like "1099-NEC" / "1099-MISC".
const FORM_HEADING = /^(?=.*-)(?=.*[A-Z])(?:[A-Z]{1,4}-)?\d{1,4}(?:-[A-Z0-9]+)?$/;

// Section headings aren't on the fields; they're the rawText lines skipped between consecutive labels.
function headingsFromRawText(screen, screenLabels) {
  const lines = String(screen.rawText ?? "").split("\n").map(cleanText).filter(Boolean);
  const out = new Map();
  let ptr = 0;
  let heading = null;
  let lastText = null;
  for (const f of screen.fields ?? []) {
    const text = cleanText(f.grid?.row ?? (JUNK_LABEL.test(f.label ?? "") ? "" : f.label));
    // City / State / ZIP cells share one line; matching again would jump to the next section's copy.
    if (!text || (/ \/ /.test(text) && text === lastText)) {
      out.set(f, heading);
      continue;
    }
    lastText = text;
    const j = lines.findIndex((l, i) => i >= ptr && (l === text || l.startsWith(text)));
    if (j >= 0) {
      const skipped = lines
        .slice(ptr, j)
        .filter((l) => l.length <= 60 && (l !== l.toUpperCase() || FORM_HEADING.test(l)) && !/^Details: |^NOTE/i.test(l) && !screenLabels?.has(l));
      if (skipped.length) heading = skipped[skipped.length - 1];
      ptr = j + 1;
    }
    out.set(f, heading);
  }
  return out;
}

// Quick Entry grids: column headers are the rawText lines between "NO." and the first row number.
function quickEntryHeaders(screen) {
  const lines = String(screen.rawText ?? "").split("\n").map((l) => l.trim());
  const start = lines.indexOf("NO.");
  if (start < 0) return [];
  const headers = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\d+$/.test(l)) break;
    if (l) headers.push(l.charAt(0) + l.slice(1).toLowerCase());
  }
  return headers;
}

// Unlabeled siblings (City / State / ZIP) follow the gridded field that names their row.
function resolveLabels(screen, screenLabels, primary) {
  const fields = screen.fields ?? [];
  const headings = headingsFromRawText(screen, screenLabels);
  const qeHeaders = quickEntryHeaders(screen);
  // Current-year cells often carry noise sections/columns; their prior-year siblings in the same row name both.
  const rowInfo = new Map();
  for (const f of fields) {
    const row = f.grid?.row ? cleanText(f.grid.row) : null;
    if (!row) continue;
    const info = rowInfo.get(row) ?? { section: null, pyCols: [], primary: 0 };
    if (!info.section && f.grid.section && !NOISE_SECTION.test(f.grid.section)) info.section = cleanText(f.grid.section);
    if (PRIOR_YEAR.test(f.grid.column ?? "")) {
      const c = f.grid.column.replace(/prior year amounts?|prior year|\(PYA\)/gi, "").trim();
      info.pyCols.push({ TP: "Taxpayer", SP: "Spouse" }[c] ?? c);
    } else info.primary++;
    rowInfo.set(row, info);
  }
  const primarySeen = new Map();
  let rowCtx = null;
  // Unlabeled box inputs (1099-R boxes 8-11) follow their "(N) ..." text line; non-focusable ones are
  // a sibling column of the row before them, so only focusable inputs take the next box line.
  const lines = String(screen.rawText ?? "").split("\n").map(cleanText).filter(Boolean);
  const claimed = new Set(fields.map((f) => cleanText(f.grid?.row ?? f.label)).filter(Boolean));
  let cursor = -1;
  const syncCursor = (text) => {
    // Several inputs share one row line (City / State / ZIP); a later identical line belongs to another section.
    if (cursor >= 0 && (lines[cursor] === text || lines[cursor].startsWith(text))) return;
    const j =lines.findIndex((l, i) => i > cursor && (l === text || l.startsWith(text)));
    if (j >= 0) cursor = j;
  };
  const nextBoxLine = () => {
    for (let i = cursor + 1; i < Math.min(lines.length, cursor + 3); i++) {
      if (!/^\(\d+[a-z]?\) /.test(lines[i])) continue;
      if (claimed.has(lines[i])) return null;
      cursor = i;
      return lines[i];
    }
    return null;
  };
  const isColumnHeader = (l) => /[A-Z]/.test(l ?? "") && l === l.toUpperCase();
  const isBareInput = (f) => f && !f.grid && (JUNK_LABEL.test(f.label ?? "") || f.label === f.attributes?.id);
  // Grid rows after `cursor` up to the next claimed line: [{ i, row, section, headers }].
  const pendingGridRows = () => {
    const out = [];
    let section = null;
    let headers = [];
    for (let i = cursor + 1; i < lines.length; i++) {
      const l = lines[i];
      if (isColumnHeader(l)) {
        headers.push(l);
        continue;
      }
      if (isColumnHeader(lines[i + 1])) {
        section = l;
        headers = [];
        continue;
      }
      if (claimed.has(l)) break;
      out.push({ i, row: l, section, headers });
    }
    return out;
  };
  // A gridded row's cells are all seen; bare inputs after it belong to later grid rows, not to it.
  const rowComplete = (ctx) =>
    ctx.synthetic ? ctx.n + 1 >= ctx.perRow : (rowInfo.get(ctx.row)?.primary ?? 0) > 0 && ctx.n + 1 >= rowInfo.get(ctx.row).primary;
  return fields.map((f, idx) => {
    const g = f.grid;
    let rawLabel = JUNK_LABEL.test(f.label ?? "") || f.label === f.attributes?.id ? null : cleanText(f.label);
    // Ungridded cells of a later grid section (No Tax on Tips rows) would otherwise inherit the previous row.
    let gridRow = null;
    if (!rawLabel && !g && rowCtx && !/ \/ /.test(rowCtx.row) && rowComplete(rowCtx)) {
      // Only when a new grid section (heading + column headers) starts after the last gridded row.
      const all = pendingGridRows().map((p) => (p.section || !rowCtx.synthetic ? p : { ...p, section: rowCtx.section, headers: rowCtx.headers }));
      const ok = (p) => p.section && p.headers.includes("TAXPAYER") && !/^NOTE/i.test(p.row);
      const stop = all.findIndex((p) => !ok(p));
      const pending = stop < 0 ? all : all.slice(0, stop);
      if (pending.length) {
        let run = 0;
        while (isBareInput(fields[idx + run])) run++;
        gridRow = pending[0];
        cursor = gridRow.i;
        const perRow = run % pending.length === 0 ? run / pending.length : 1;
        rowCtx = { row: gridRow.row, n: 0, synthetic: true, perRow, section: gridRow.section, headers: gridRow.headers };
      }
    }
    if (gridRow) {
      // handled below via rowCtx.synthetic
    } else if (rawLabel || g?.row) syncCursor(cleanText(g?.row ?? rawLabel));
    else if (f.attributes?.["data-focusable"] !== "false" && !(rowCtx && / \/ /.test(rowCtx.row))) {
      rawLabel = nextBoxLine();
      if (rawLabel) rowCtx = null;
    }
    if (rowCtx?.synthetic && !rawLabel && !g) {
      const n = gridRow ? 0 : rowCtx.n + 1;
      if (!gridRow) rowCtx = { ...rowCtx, n };
      const column = rowCtx.headers.includes("TAXPAYER") ? ["Taxpayer", "Spouse"][n] ?? null : null;
      return { f, label: rowCtx.row, row: rowCtx.row, column, section: rowCtx.section, part: n };
    }
    if (rowCtx?.synthetic) rowCtx = null;
    let row = g?.row ? cleanText(g.row) : null;
    let part = null;
    if (row) {
      rowCtx = rowCtx?.row === row ? { row, n: rowCtx.n + 1 } : { row, n: 0 };
      part = rowCtx.n;
    } else if (!rawLabel && rowCtx) {
      row = rowCtx.row;
      rowCtx = { row, n: rowCtx.n + 1 };
      part = rowCtx.n;
    } else if (rawLabel) {
      rowCtx = null;
    }
    const parts = row && / \/ /.test(row) ? row.split(" / ").map((s) => s.trim()) : null;
    // PC lays out City / State / ZIP like a grid row, so its grid section/column are whatever heading
    // sits above; rowInfo is shared by every address block on the screen. The screen text has the real one.
    const addressRow = !!(g && parts);
    const info = row && g && !addressRow ? rowInfo.get(row) : null;
    let column = g?.column && !NOISE_COLUMN.test(g.column) && g.column.length <= 60 ? cleanText(g.column) : null;
    if (column && (!primary || addressRow) && !KNOWN_COLUMN.test(column)) column = null;
    if (!column && info && g && !PRIOR_YEAR.test(g.column ?? "")) {
      const k = primarySeen.get(row) ?? 0;
      primarySeen.set(row, k + 1);
      const named = info.pyCols.filter(Boolean);
      if (named.length === info.primary && named.length > 1) column = named[k] ?? null;
    }
    const gridSection = g?.section && !NOISE_SECTION.test(g.section) ? cleanText(g.section) : null;
    const section = g && !addressRow ? gridSection ?? info?.section ?? null : headings.get(f) ?? null;
    let label = rawLabel ?? row ?? f.attributes?.["aria-label"] ?? "";
    if (!rawLabel && parts && part != null && parts[part]) label = parts[part];
    else if (!rawLabel && row && part > 0 && !column) label = `${row} (${part + 1})`;
    if (f.table && /QuickEntry-/.test(f.attributes?.id ?? "")) {
      const h = qeHeaders[(f.table.columnIndex ?? 0) - 1];
      if (h) label = h;
      return { f, label, row: null, column: null, section: null, part: null };
    }
    const federal = FEDERAL_COLUMN.test(column ?? "");
    return { f, label, row, column: federal ? null : column, federal, section, part };
  });
}

function pcPathFor({ pcForm, id, row, column, tab }) {
  if (!pcForm) return null;
  if (pcForm === "client") return CLIENT_DUMP_IDS[id] ?? null;
  if (pcForm === "sch_c" && tab === "Income Statement" && row && !column) {
    if (SCH_C_INCOME_ROWS[row]) return `sch_c.income_statement.${SCH_C_INCOME_ROWS[row]}`;
    if (SCH_C_EXPENSE_ROWS[row]) return `sch_c.income_statement.expenses.${SCH_C_EXPENSE_ROWS[row]}`;
  }
  if (pcForm === "sch_a" && /cash contributions/i.test(row ?? "")) return "sch_a.cash_contributions";
  const rel = REPEAT_DUMP_IDS[pcForm]?.[id];
  return rel ? `${pcForm}.${rel}` : null;
}

// bindings.json is concept -> pc (relative to the repeat's pcItems path); invert to full pc -> concepts.
function invertBindings() {
  const repeats = bindings._repeats ?? {};
  const byPc = new Map();
  for (const [concept, spec] of Object.entries(bindings)) {
    if (concept.startsWith("_") || typeof spec?.pc !== "string") continue;
    const head = concept.split(".")[0];
    const itemsPath = repeats[head]?.pcItems?.path;
    const full = itemsPath && !spec.pc.startsWith(`${itemsPath}.`) ? `${itemsPath}.${spec.pc}` : spec.pc;
    const norm = full.replace(/^dependents\b/, "dependents").replace(/^f1099misc\b/, "f1099misc");
    if (!byPc.has(norm)) byPc.set(norm, []);
    byPc.get(norm).push(concept);
  }
  return byPc;
}

function ftusaFor(concepts) {
  if (!concepts?.length) return undefined;
  return concepts.map((c) => {
    const ids = ftusaDict.byConcept?.[c] ?? (ftusaDict.concepts?.[c]?.ftusaId ? [ftusaDict.concepts[c].ftusaId] : []);
    const screen = ftusaDict.concepts?.[c]?.screen;
    return { concept: c, ids, ...(screen ? { screen } : {}) };
  });
}

async function loadJson(p) {
  return JSON.parse(await readFile(resolve(ROOT, p), "utf8"));
}

async function main() {
  const argv = process.argv.slice(2);
  // Command-line order is claim order: the first dump to see a field names its key, so new dumps go last.
  const added = [];
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--supplement") added.push({ path: argv[++i], primary: false });
    else if (argv[i] === "--extend") added.push({ path: argv[++i], primary: true, extend: true });
    else positional.push(argv[i]);
  }
  const primaryPath = positional[0] ?? "dumps/empty_pc_dump.json";
  const dumps = [{ path: primaryPath, dump: await loadJson(primaryPath), primary: true }];
  for (const d of added) dumps.push({ ...d, dump: await loadJson(d.path) });
  for (const d of dumps) {
    d.recaptured = recapturedScreens(d.dump);
    d.typed = typedValues(d.dump);
  }

  const pcToConcepts = invertBindings();
  const labelsByScreen = new Map();
  for (const { dump, recaptured } of dumps) {
    for (const s of dump.screens ?? []) {
      if (recaptured.has(s)) continue;
      const set = labelsByScreen.get(s.key) ?? new Set();
      for (const f of s.fields ?? []) if (f.label && !JUNK_LABEL.test(f.label)) set.add(cleanText(f.label));
      labelsByScreen.set(s.key, set);
    }
  }
  const rows = new Map();
  const keys = new Set();
  const skippedScreens = [];
  const unknownForms = new Set();
  const visitedForms = new Map();

  // Supplement entries #2+ mostly repeat entry #1's ids; they run after every dump so they only add ids
  // nothing else has (NY W-2 "New York City income tax withheld") and never rename existing keys.
  const work = [];
  const deferred = [];
  for (const d of dumps) {
    // Tabbed entry screens first so a form's landing page (same fields, no tab) doesn't claim them.
    const screens = [...(d.dump.screens ?? [])].sort((a, b) => Number(!a.detailsGroup) - Number(!b.detailsGroup));
    for (const s of screens) (!d.primary && entryOf(s) > 1 ? deferred : work).push({ ...d, s });
  }
  for (const { primary, extend, recaptured, typed, s } of [...work, ...deferred]) {
    if (SKIP_SCREEN.test(s.key) || !s.fields?.length || recaptured.has(s)) {
      skippedScreens.push(s.key);
      continue;
    }
    const { form, pcForm, unknownForm } = formOf(s);
    if (unknownForm) unknownForms.add(s.path?.[0] ?? s.key);
    const tab = tabOf(s);
    const entry = entryOf(s);
    const title = s.path?.[0] ?? s.key;
    const fv = visitedForms.get(form) ?? { title, tabs: new Set(), views: new Set(), sources: new Set() };
    if (tab) fv.tabs.add(tab);
    if (s.view) fv.views.add(s.view);
    fv.sources.add(primary ? "empty" : "supplement");
    visitedForms.set(form, fv);

    for (const r of resolveLabels(s, labelsByScreen.get(s.key), primary)) {
      const { f, label, column, section } = r;
      const row = r.row && r.row !== label ? r.row : null;
      const id = f.attributes?.id;
      if (!id || /_choice$|QuickEntry-grid-search/.test(id)) continue;
      if (/QuickEntry-.*idx-[1-9]/.test(id) || /^Filter by |^QuickEntry-.*placeholder/.test(f.label ?? "")) continue;
      if (f.type === "hidden" || f.visible === false) continue;
      if (PRIOR_YEAR.test(f.grid?.column ?? "")) continue;
      const rowKey = `${form}|${id}`;
      const unlabeled = !label || JUNK_LABEL.test(label) || label === id;
      // Labeled keys never move; an id-slug key gives way when a newer empty scrape labels the field.
      const prev = rows.get(rowKey);
      if (prev && !(extend && prev.unlabeled && !unlabeled)) {
        // The row stays as first seen, but every dump's dropdown choices count.
        const options = mergeOptions(prev.options, staticOptions(f, typed));
        if (options) prev.options = options;
        continue;
      }
      if (prev) keys.delete(prev.key);
      const quick = s.view === "quick-entry" || /^QuickEntry-/.test(id);
      let base = [form, tab && slug(tab, 24), quick && "quick_entry", section && slug(section, 24), slug(relativeYear(row), 40), unlabeled ? slug(id) : slug(relativeYear(label))]
        .filter(Boolean)
        .join(".");
      if (column) base += `__${slug(relativeYear(column), 24)}`;
      let key = base || `${form}.${slug(id)}`;
      for (let n = 2; keys.has(key); n++) key = `${base}_${n}`;
      keys.add(key);

      const line = lineOf(unlabeled ? "" : label, r.row ?? "");
      const pc = pcPathFor({ pcForm, id, row: r.row, column, tab });
      const ftusa = ftusaFor(pc ? pcToConcepts.get(pc) : null);
      const def = primary ? defaultOf(f) : undefined;
      rows.set(rowKey, {
        key,
        form,
        formTitle: title,
        ...(tab ? { tab } : {}),
        ...(section ? { section } : {}),
        ...(row ? { row } : {}),
        label: unlabeled ? null : label,
        ...(line ? { line } : {}),
        ...(unlabeled ? { unlabeled: true } : {}),
        ...(column ? { column } : r.federal ? { column: "Federal" } : {}),
        ...(STATE_COLUMN.test(column ?? "") ? { scope: "state" } : {}),
        type: f.type,
        ...(quick ? { quickEntry: true } : {}),
        ...(entry && !SINGLE_INSTANCE.has(form) ? { repeat: true } : {}),
        ...(f.disabled ? { disabled: true } : {}),
        ...(def !== undefined ? { default: def } : {}),
        ...(mergeOptions(prev?.options, staticOptions(f, typed)) ? { options: mergeOptions(prev?.options, staticOptions(f, typed)) } : {}),
        ...(f.attributes?.name && f.type === "radio" ? { radioGroup: f.attributes.name } : {}),
        dumpId: id,
        screen: s.key,
        ...(prev ? (prev.source ? { source: prev.source } : {}) : primary ? (extend ? { source: "extend" } : {}) : { source: "supplement" }),
        ...(prev ? { relabeledFrom: prev.key } : {}),
        ...(pc ? { pc } : {}),
        ...(ftusa ? { ftusa } : {}),
      });
    }
  }

  const fields = [...rows.values()];
  // Lists many dropdowns share (state codes on ~4,000 rows) are stored once in optionSets; rows name them.
  const listUse = new Map();
  for (const f of fields) {
    if (!f.options) continue;
    const sig = JSON.stringify(f.options);
    listUse.set(sig, (listUse.get(sig) ?? 0) + 1);
  }
  const optionSets = {};
  const setIdBySig = new Map();
  [...listUse.entries()].filter(([, n]) => n >= 5).sort((a, b) => b[1] - a[1]).forEach(([sig], i) => {
    setIdBySig.set(sig, `set${i + 1}`);
    optionSets[`set${i + 1}`] = { used: listUse.get(sig), options: JSON.parse(sig) };
  });
  for (const f of fields) {
    const id = f.options && setIdBySig.get(JSON.stringify(f.options));
    if (!id) continue;
    delete f.options;
    f.optionSet = id;
  }
  const forms = {};
  for (const [form, v] of visitedForms) {
    const fs = fields.filter((f) => f.form === form);
    forms[form] = {
      title: v.title,
      tabs: [...v.tabs],
      views: [...v.views],
      fieldCount: fs.length,
      withPc: fs.filter((f) => f.pc).length,
      withFtusa: fs.filter((f) => f.ftusa).length,
      ...(v.sources.has("empty") ? {} : { supplementOnly: true }),
      ...(v.views.has("quick-entry") && !v.tabs.size && !fs.some((f) => !f.quickEntry) ? { quickEntryOnly: true } : {}),
    };
  }

  const dict = {
    _comment:
      "Flattened federal ProConnect input catalog, one row per (form, dumpId). `key` is a stable slug for joining to FTUSA concepts (ftusa/ftusa-dictionary.json); `pc` is the payload path extract-pc-dump already writes; `ftusa` comes from mapping/bindings.json. Dropdown rows carry `options` ({ value, text }) or, for lists many rows share, an `optionSet` id into `optionSets`. Regenerate with: node mapping/build-pc-dictionary.js",
    _meta: {
      generatedAt: new Date().toISOString(),
      sources: dumps.map((d) => ({ path: d.path, extractedAt: d.dump.meta?.extractedAt, primary: d.primary, ...(d.extend ? { extend: true } : {}) })),
      fieldCount: fields.length,
      formCount: Object.keys(forms).length,
      withPc: fields.filter((f) => f.pc).length,
      withFtusa: fields.filter((f) => f.ftusa).length,
      unlabeled: fields.filter((f) => f.unlabeled).length,
      quickEntryOnlyForms: Object.entries(forms).filter(([, v]) => v.quickEntryOnly).map(([k]) => k),
      unknownForms: [...unknownForms],
      dumpErrors: dumps.flatMap((d) => d.dump.errors ?? []),
    },
    forms,
    optionSets,
    fields,
  };

  await writeFile(OUT, `${JSON.stringify(dict, null, 2)}\n`);
  console.log(`Wrote ${OUT}`);
  console.log(JSON.stringify(dict._meta, null, 2));
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (isCli) await main();
