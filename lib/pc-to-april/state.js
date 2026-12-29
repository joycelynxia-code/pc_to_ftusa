import { keyedByDumpId, loadDictionary } from "./apply-rules.js";
import { lookupCounty } from "./counties.js";
import { getByPath, money, selectCode, setByPath, usDateToIso } from "./util.js";

// State-specific MEC/HCC flags April asks besides all_states.is_minimum_essential_coverage.
const STATE_COVERAGE_PATH = {
  MD: "state_md.is_healthcare_coverage",
  VT: "state_vt.is_minimum_essential_coverage",
};

// PC's State & Local "household covered all months" answer → every person on the return.
function applyStateHealthCoverage(pc, april, state) {
  const covered = pc.state_health_coverage?.household_covered_all_year;
  if (covered !== true && covered !== false) return;
  const joint = april.household?.filing_status?.federal === "MFJ";
  const people = [april.primary, joint ? april.spouse : null, ...(april.related_parties ?? [])].filter(Boolean);
  const statePath = STATE_COVERAGE_PATH[state];
  for (const person of people) {
    const paths = ["all_states.is_minimum_essential_coverage", ...(statePath ? [statePath] : [])];
    for (const rel of paths) {
      const path = `affordable_care_act.localities.${rel}`;
      if (getByPath(person, path) == null) setByPath(person, path, covered);
    }
  }
}

// New York section of PC's Client Information.
const NY_CLIENT = {
  schoolDistrictName: "NY-234-6-input",
  schoolDistrict: "NY-234-7-input",
  resident: "NY-234-8-294",
  nycQuarters: "NY-234-9-choices",
  nycDays: "NY-234-10-input",
  yonkersQuarters: "NY-234-11-choices",
};

// "NYC/Yonkers Resident" ("2 = NYC full year") plus the living-quarters / days-in-NYC fields
// PC shows for part-year and nonresidents.
function applyNyLocalResidency(pc, april) {
  const v = (id) => keyedByDumpId(pc, "client", id);
  const text = String(v(NY_CLIENT.resident) ?? "").trim();
  const nycQuarters = v(NY_CLIENT.nycQuarters) === true;
  const yonkersQuarters = v(NY_CLIENT.yonkersQuarters) === true;
  const nycDays = money(v(NY_CLIENT.nycDays));
  if (!text && !nycQuarters && !yonkersQuarters && nycDays == null) return;
  const nyc = /\bNYC\b|new york city/i.test(text) || nycQuarters;
  const yonkers = /yonkers/i.test(text) || yonkersQuarters;
  const fullYear = /full/i.test(text);
  // PC's "Number of Days Spent in NYC" wins when entered; full-year NYC otherwise means 365.
  const days = nycDays ?? (nyc && fullYear ? 365 : undefined);
  const values = {
    is_lived_in_new_york_city: nyc,
    ...(days != null ? { days_lived_in_new_york_city: days } : {}),
    is_lived_in_yonkers: yonkers,
    ...(yonkers && fullYear ? { months_lived_in_yonkers: 12 } : {}),
  };
  const joint = april.household?.filing_status?.federal === "MFJ";
  for (const person of [april.primary, joint ? april.spouse : null].filter(Boolean)) {
    for (const [leaf, value] of Object.entries(values)) {
      const path = `residency_info.localities.state_ny.${leaf}`;
      if (getByPath(person, path) == null) setByPath(person, path, value);
    }
  }
}

// PC "School District #" is "071 = Brooklyn"; April keys districts by name (STATE_NY_CLARKSTOWN).
function applyNySchoolDistrict(pc, april) {
  const v = (id) => keyedByDumpId(pc, "client", id);
  const name = String(v(NY_CLIENT.schoolDistrictName) ?? String(v(NY_CLIENT.schoolDistrict) ?? "").replace(/^\s*\d+\s*=\s*/, "")).trim();
  const key = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  const path = "primary.other_state_adjustments_or_info.all_states.school_district";
  if (key && getByPath(april, path) == null) setByPath(april, path, `STATE_NY_${key}`);
}

// Sch A Taxes tab "IL Property Tax Credit {IL}" rows: PIN and county of the principal residence,
// whose real estate tax is the Sch A principal-residence line.
const IL_SCH_A = {
  principalResidenceTax: "field-OSICtrlE15-224-label",
  pin: "OSIEdit333-259",
  county: "OSIEdit314-256-257",
};

function applyIlPropertyTax(pc, april) {
  const v = (id) => keyedByDumpId(pc, "sch_a", id);
  const paid = money(v(IL_SCH_A.principalResidenceTax));
  if (!(paid > 0)) return;
  const base = "primary.other_state_adjustments_or_info.state_il";
  if (getByPath(april, `${base}.property_taxes`)?.length) return;
  const pin = v(IL_SCH_A.pin);
  const county = lookupCounty("IL", v(IL_SCH_A.county))?.april;
  setByPath(april, `${base}.is_owned_illinois_home_and_paid_property_tax`, true);
  setByPath(april, `${base}.property_taxes`, [{
    property_tax_paid: paid,
    ...(pin ? { parcel_number: String(pin) } : {}),
    ...(county ? { county } : {}),
  }]);
}

function stateCode(raw) {
  const st = selectCode(raw);
  const code = st == null ? "" : String(st).replace(/\s*=.*/, "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : undefined;
}

function pushNexus(nexus, raw) {
  const st = stateCode(raw);
  if (st && !nexus.includes(st)) nexus.push(st);
}

function addFormStates(nexus, rows) {
  for (const row of rows ?? []) {
    if (money(row?.state_tax_withheld) > 0 || money(row?.state_amount) > 0) pushNexus(nexus, row.state);
  }
}

// MA Retirement Payments #tp_nr_retire: portion paid for MA work. No April field; 0 until a PC source is mapped.
function applyMaNonresidentRetirement(april) {
  for (const who of ["primary", "spouse"]) {
    const path = `${who}.retirement.localities.state_ma.nonresident_source_retirement_amt`;
    if (getByPath(april, path) == null) setByPath(april, path, 0);
  }
}

// CA Head of Household Filing Status Schedule (FTB 3532) "Marital status" → April's ca_hoh_type
// (UNMARRIED_ENTIRE_YEAR / LEGALLY_SEPARATED / ANNULMENT), by PC's option wording.
function applyCaHohType(pc, april) {
  const path = "primary.other_state_adjustments_or_info.state_ca.hoh_type";
  if (getByPath(april, path) != null) return;
  const text = String(keyedByDumpId(pc, "ca_head_of_household_filing_status", "OSIEdit27-90-91") ?? "");
  const type = /annul/i.test(text) ? "ANNULMENT"
    : /separat|divorc/i.test(text) ? "LEGALLY_SEPARATED"
    : /not legally married|unmarried|single/i.test(text) ? "UNMARRIED_ENTIRE_YEAR"
    : null;
  if (type) setByPath(april, path, type);
}

// PC State & Local > Part-Yr./Nonres. Information has one form per state (ca_part_year_nonres_info, …).
const RESIDENCY = { F: "FULL_YEAR", P: "PART_YEAR", N: "NONRESIDENT" };
// CA asks domicile instead of a residency code: domiciled in CA with no CA residency period is full-year.
const CA_DOMICILE = { primary: "OSIEdit49-204-205", spouse: "OSIEdit50-207-208" };

function residencyOfText(text) {
  const t = String(text).trim();
  if (/part[- ]?year|first year/i.test(t)) return "P";
  if (/non-?domiciliary/i.test(t)) return null;
  if (/non-?resident|reciprocal/i.test(t)) return "N";
  if (/full[- ]?year resident|^resident\b/i.test(t)) return "F";
  return null;
}

// "Taxpayer: 1=part-year resident, 2=nonresident" → { 1: "P", 2: "N" }; null for other coded fields.
function residencyCodes(label) {
  const map = {};
  for (const [, code, text] of String(label ?? "").matchAll(/(?<![-\d])(\d+)\s*=\s*([^,]+)/g)) {
    const r = residencyOfText(text);
    if (r) map[code] = r;
  }
  return Object.keys(map).length ? map : null;
}

function partYearRows(state) {
  const form = new RegExp(`^${state.toLowerCase()}_part_year_n`);
  return loadDictionary().fields.filter((r) => form.test(r.form));
}

const personOf = (row) => (/spouse/i.test(row.column ?? "") || /^spouse\b/i.test(row.label ?? "") || /__spouse(_\d+)?$/.test(row.key) ? "spouse" : "primary");

function stateResidency(pc, state, person) {
  const rows = partYearRows(state).filter((r) => personOf(r) === person);
  const val = (r) => keyedByDumpId(pc, r.form, r.dumpId);
  const filledVal = (r) => { const v = val(r); return v != null && v !== "" && v !== false && !/^select$/i.test(String(v)); };
  let code;
  for (const r of rows) {
    const codes = residencyCodes(r.label);
    if (!codes || !filledVal(r)) continue;
    code = codes[String(selectCode(val(r))).trim()];
    if (code) break;
  }
  const dates = {};
  let hasDate = false;
  const movedIn = rows.some((r) => r.type === "checkbox" && /moved into/i.test(r.label ?? "") && val(r) === true);
  for (const r of rows) {
    if (r.type === "checkbox" || !/^(from|to)$|date moved|date of change/i.test(r.label ?? "") || !filledVal(r)) continue;
    hasDate = true;
    // Dates spent in another state, or a period of nonresidency, mark a part-year return but aren't this state's residency.
    if (/other_state|nonresidency/.test(r.key)) continue;
    const iso = usDateToIso(String(val(r)).trim());
    const leaf = /^from$|moved in/i.test(r.label) ? "start" : /^to$|moved out/i.test(r.label) ? "end"
      : /\(or out of\)/i.test(r.label) ? (movedIn ? "start" : "end") : null;
    if (leaf && !dates[leaf]) dates[leaf] = iso;
  }
  if (!code && hasDate) code = "P";
  if (!code && state === "CA") {
    const domicile = selectCode(keyedByDumpId(pc, "ca_part_year_nonres_info", CA_DOMICILE[person]));
    if (domicile && !/^select$/i.test(domicile)) code = String(domicile).trim().toUpperCase() === "CA" ? "F" : "N";
  }
  return code ? { status: RESIDENCY[code], ...dates } : null;
}

// Without PC Part-Yr./Nonres. answers, FTUSA's residencyCodeForState falls back to the home address.
function applyStateResidency(pc, april, nexus) {
  const joint = april.household?.filing_status?.federal === "MFJ";
  for (const state of nexus) {
    for (const person of joint ? ["primary", "spouse"] : ["primary"]) {
      const r = stateResidency(pc, state, person);
      if (!r) continue;
      const base = `${person}.residency_info.localities.state_${state.toLowerCase()}`;
      setByPath(april, `${base}.residency_status`, r.status);
      if (r.start) setByPath(april, `${base}.residency_start_date`, r.start);
      if (r.end) setByPath(april, `${base}.residency_end_date`, r.end);
    }
  }
}

export function convertState(pc, april) {
  const state = stateCode(pc.client?.resident_state) ?? stateCode(pc.client?.address?.state);
  const nexus = [...(april.household?.state_nexus ?? [])];
  pushNexus(nexus, state);
  for (const st of pc.state_returns ?? []) pushNexus(nexus, st);
  // PC's per-state income tax summaries list exactly the returns filed; only without them, infer extra
  // states from W-2 box 15 / 1099 state withholding (ME resident + MA wages).
  if (!pc.state_returns_from_summaries) {
    for (const job of april.form_staging_data?.jobs ?? []) addFormStates(nexus, job.w2_info?.state_input_form_info);
    for (const form of april.form_staging_data?.retirement?.f1099r_forms ?? []) addFormStates(nexus, form.state_input_form_info);
    for (const person of [april.primary, april.spouse]) {
      for (const form of person?.government_payments?.f1099g_forms ?? []) addFormStates(nexus, form.state_input_form_info);
    }
  }
  if (nexus.length) setByPath(april, "household.state_nexus", nexus);
  if (pc.client?.va_locality_code) {
    setByPath(april, "primary.address.residency_address.county", pc.client.va_locality_code);
  }
  const existing = getByPath(pc, "primary.other_state_adjustments_or_info");
  if (existing) setByPath(april, "primary.other_state_adjustments_or_info", existing);
  if (pc.client?.full_year_resident != null) {
    setByPath(april, "flow.residency.is_full_year_resident", pc.client.full_year_resident === true);
  }
  applyStateHealthCoverage(pc, april, state);
  applyStateResidency(pc, april, nexus);
  if (state === "NY") {
    applyNyLocalResidency(pc, april);
    applyNySchoolDistrict(pc, april);
  }
  if (state === "IL") applyIlPropertyTax(pc, april);
  if (nexus.includes("CA")) applyCaHohType(pc, april);
  applyMaNonresidentRetirement(april);
  const realEstate = getByPath(april, "primary.deductions.real_estate_taxes_amt");
  if (realEstate != null && getByPath(april, "primary.residency_info.localities.state_nj.property_tax_amount") == null) {
    setByPath(april, "primary.residency_info.localities.state_nj.property_tax_amount", realEstate);
    setByPath(april, "primary.residency_info.localities.state_nj.is_property_taxes_paid", true);
  }
}
