// Named function registry referenced by `mapping/fields.json`'s
// `transform`/`derivedFrom`/`loop.computedItems`/`loop.addButton` entries,
// so the mapping itself stays pure, JSON-serializable data. Every function
// here is a mechanical port of logic that used to live inline in
// crosswalk/*.js field descriptors — see git history (crosswalk/personal.js,
// w2.js, w2g.js, 1099r.js, 1099b.js, investment-routing.js) for the
// original confirmed/unconfirmed provenance comments on each piece of
// logic ported below.

import fs from "fs";
import path from "path";
import { getByPath } from "./util.js";

// STATE_ND_<DISTRICT> → 5-digit ND-1 code (nd_school_district_code_table.csv).
const ND_SCHOOL_DISTRICTS = JSON.parse(fs.readFileSync(new URL("./nd-school-districts.json", import.meta.url), "utf8"));

// SCDOR county numbers as shown on FTUSA #county_code (Abbeville=01 … York=46).
const SC_COUNTY_CODES = {
  ABBEVILLE: "01", AIKEN: "02", ALLENDALE: "03", ANDERSON: "04", BAMBERG: "05",
  BARNWELL: "06", BEAUFORT: "07", BERKELEY: "08", CALHOUN: "09", CHARLESTON: "10",
  CHEROKEE: "11", CHESTER: "12", CHESTERFIELD: "13", CLARENDON: "14", COLLETON: "15",
  DARLINGTON: "16", DILLON: "17", DORCHESTER: "18", EDGEFIELD: "19", FAIRFIELD: "20",
  FLORENCE: "21", GEORGETOWN: "22", GREENVILLE: "23", GREENWOOD: "24", HAMPTON: "25",
  HORRY: "26", JASPER: "27", KERSHAW: "28", LANCASTER: "29", LAURENS: "30",
  LEE: "31", LEXINGTON: "32", MCCORMICK: "33", MARION: "34", MARLBORO: "35",
  NEWBERRY: "36", OCONEE: "37", ORANGEBURG: "38", PICKENS: "39", RICHLAND: "40",
  SALUDA: "41", SPARTANBURG: "42", SUMTER: "43", UNION: "44", WILLIAMSBURG: "45",
  YORK: "46",
};

const SC_SOLAR_TYPES = {
  SOLAR_ENERGY_SYSTEM: "S", SOLAR_HYDROPOWER_SYSTEM: "H", GEOTHERMAL_MACHINERY: "G",
};

// FTUSA #county on PA General Information (live dump 2026-10-12): uppercase
// names, plus FOREIGN. Matches April STATE_PA_<COUNTY> after the prefix.
const PA_COUNTIES = new Set([
  "ADAMS", "ALLEGHENY", "ARMSTRONG", "BEAVER", "BEDFORD", "BERKS", "BLAIR",
  "BRADFORD", "BUCKS", "BUTLER", "CAMBRIA", "CAMERON", "CARBON", "CENTRE",
  "CHESTER", "CLARION", "CLEARFIELD", "CLINTON", "COLUMBIA", "CRAWFORD",
  "CUMBERLAND", "DAUPHIN", "DELAWARE", "ELK", "ERIE", "FAYETTE", "FOREST",
  "FRANKLIN", "FULTON", "GREENE", "HUNTINGDON", "INDIANA", "JEFFERSON",
  "JUNIATA", "LACKAWANNA", "LANCASTER", "LAWRENCE", "LEBANON", "LEHIGH",
  "LUZERNE", "LYCOMING", "MCKEAN", "MERCER", "MIFFLIN", "MONROE", "MONTGOMERY",
  "MONTOUR", "NORTHAMPTON", "NORTHUMBERLAND", "PERRY", "PHILADELPHIA", "PIKE",
  "POTTER", "SCHUYLKILL", "SNYDER", "SOMERSET", "SULLIVAN", "SUSQUEHANNA",
  "TIOGA", "UNION", "VENANGO", "WARREN", "WASHINGTON", "WAYNE", "WESTMORELAND",
  "WYOMING", "YORK",
]);

function isPaStateCode(s) {
  const v = String(s ?? "").trim().toUpperCase().replace(/\s+/g, "_");
  return v === "PA" || v === "PENNSYLVANIA";
}

function isPhiladelphiaPlace(s) {
  return /philadelphia|^phila\.?$|^phl$/i.test(String(s ?? "").trim());
}

function paAddressOutsidePhiladelphia(addr) {
  if (!addr || !isPaStateCode(addr.state)) return false;
  if (isPhiladelphiaPlace(addr.city)) return false;
  const pa = String(addr.county ?? "").match(/^STATE_PA_(.+)$/i);
  if (pa && isPhiladelphiaPlace(pa[1].replace(/_/g, " "))) return false;
  return Boolean(String(addr.city ?? "").trim()) || Boolean(pa);
}

function w2WorkedInPhiladelphia(w2) {
  for (const loc of w2?.locality_info ?? []) {
    if (isPhiladelphiaPlace(loc.locality_raw_name) || isPhiladelphiaPlace(loc.locality_name)) return true;
  }
  const emp = w2?.input_form_addressing_info?.issuer?.address ?? {};
  const hasPaWages = (w2?.state_input_form_info ?? []).some(
    (r) => isPaStateCode(r.state) && Number(r.state_amount) > 0
  );
  return isPhiladelphiaPlace(emp.city) && (isPaStateCode(emp.state) || hasPaWages);
}

function w2WorkedPaOutsidePhiladelphia(w2) {
  const hasPaWages = (w2?.state_input_form_info ?? []).some(
    (r) => isPaStateCode(r.state) && Number(r.state_amount) > 0
  );
  if (!hasPaWages) return false;
  if (w2WorkedInPhiladelphia(w2)) return false;
  for (const loc of w2?.locality_info ?? []) {
    const name = loc.locality_raw_name || loc.locality_name;
    if (name && !isPhiladelphiaPlace(name)) return true;
  }
  const emp = w2?.input_form_addressing_info?.issuer?.address ?? {};
  return isPaStateCode(emp.state) && Boolean(emp.city) && !isPhiladelphiaPlace(emp.city);
}

// April keeps a stale payment amount when the user later answers No, so the flow flag wins
// (8175e1c4: is_estimated_payments_federal false + federal amount 4000).
const FLAG_GATED_PATHS = {
  "primary.estimated_tax_payments.federal.payment.amount": "flow.credits.payments.is_estimated_payments_federal",
  "primary.estimated_tax_payments.state.payment.amount": "flow.credits.payments.is_estimated_payments_state",
};

// Schedule C `_get_expense`: amount is dropped when its expense_types flag is
// explicitly false (c558ec21: advertising 2500 + is_marketing_and_sales_exp false).
// Unset flags still fill — April computes the gate true from any amount > 0.
// Paths are relative to a schedule_c_businesses item.
export const SCHEDULE_C_EXPENSE_GATES = {
  "income_statement.expenses.advertising_amount": "income_statement.expenses.expense_types.is_marketing_and_sales_exp",
  "income_statement.expenses.commissions_and_fees_amount": "income_statement.expenses.expense_types.is_marketing_and_sales_exp",
  "income_statement.expenses.contract_labor_amount": "income_statement.expenses.expense_types.is_employees_contractors_exp",
  "income_statement.expenses.employee_benefit_program_amount": "income_statement.expenses.expense_types.is_employees_contractors_exp",
  "income_statement.expenses.wages_amount": "income_statement.expenses.expense_types.is_employees_contractors_exp",
  "income_statement.expenses.insurance_amount": "income_statement.expenses.expense_types.is_operational_exp",
  "income_statement.expenses.taxes_licenses_amount": "income_statement.expenses.expense_types.is_operational_exp",
  "income_statement.expenses.travel_amount": "income_statement.expenses.expense_types.is_operational_exp",
  "income_statement.expenses.utilities_amount": "income_statement.expenses.expense_types.is_operational_exp",
  "income_statement.expenses.meals.other_meals_expense_amount": "income_statement.expenses.expense_types.is_operational_exp",
  "income_statement.expenses.legal_and_professional_service_amount": "income_statement.expenses.expense_types.is_professional_or_office_exp",
  "income_statement.expenses.office_expenses_amount": "income_statement.expenses.expense_types.is_professional_or_office_exp",
  "income_statement.expenses.interest.mortgage_interest_paid_banks_amount": "income_statement.expenses.expense_types.is_professional_or_office_exp",
  "income_statement.expenses.interest.other_interest_expense_amount": "income_statement.expenses.expense_types.is_professional_or_office_exp",
  "income_statement.expenses.rental.machinery_and_equipment_rent_amount": "income_statement.expenses.expense_types.is_property_equipment_exp",
  "income_statement.expenses.rental.other_business_property_rent_amount": "income_statement.expenses.expense_types.is_property_equipment_exp",
  "income_statement.expenses.repairs_and_maintenance_amount": "income_statement.expenses.expense_types.is_property_equipment_exp",
  "income_statement.expenses.supplies_expense_amount": "income_statement.expenses.expense_types.is_property_equipment_exp",
  "income_statement.expenses.other_expenses": "is_other_business_expenses",
};

export function isScheduleCExpenseGatedOff(item, path) {
  if (!item || !path) return false;
  const gate = SCHEDULE_C_EXPENSE_GATES[path];
  if (!gate) return false;
  return getByPath(item, gate) === false;
}

// April IRS1040ScheduleCCalculator.create_forms_dataset returns [] unless
// bool(primary.life_events.sections_used.is_self_employment_selected).
// Leftover schedule_c_businesses (b44938e3: "sample maker" + flag false)
// must not be entered.
export function isSelfEmploymentGatedOff(profile) {
  if (profile?._source === "proconnect") return !(profile.sch_c?.length > 0);
  return !profile?.primary?.life_events?.sections_used?.is_self_employment_selected;
}

const SCHEDULE_C_ARRAY_PATH = "form_staging_data.schedule_c_businesses";

function scheduleCBusinessesFrom(profile) {
  if (isSelfEmploymentGatedOff(profile)) return [];
  if (profile?._source === "proconnect") return profile.sch_c ?? [];
  return profile?.form_staging_data?.schedule_c_businesses ?? [];
}

// 1099-MISC boxes 1–15 that carry an amount. Box 4 is withholding (not
// income); 7 / 13 are checkboxes. Zero / null / absent → ignore the form.
const MISC_BOX_INCOME_PATHS = [
  "rent_amt",
  "royalties_amt",
  "box3_other_income",
  "manual_entry.amount",
  "fishing_boat_amt",
  "medical_and_health_payments_amt",
  "substitute_payments_in_lieu_of_div_int_amt",
  "crop_insurance_proceeds_amt",
  "crop_insurance_amt",
  "paid_to_attorney_amt",
  "fish_purchased_for_resale_amt",
  "section_409a_deferral_amt",
  "excess_golden_parachute_pmt_amt",
  "nonqualified_deferred_comp_amt",
];

function miscFormHasBoxIncome(item) {
  if (!item || typeof item !== "object") return false;
  return MISC_BOX_INCOME_PATHS.some((p) => Number(getByPath(item, p)) > 0);
}

function isMiscFormsPath(path) {
  return /(?:^|\.)(?:f1099misc_forms|f1099_forms)$/.test(path);
}

function gatedProfileArray(profile, path) {
  if (path === SCHEDULE_C_ARRAY_PATH) return scheduleCBusinessesFrom(profile);
  if (path === "form_staging_data.jobs" && profile?._source === "proconnect") return profile.w2 ?? [];
  return getByPath(profile, path);
}

function readGated(root, path, profile) {
  const flag = FLAG_GATED_PATHS[path];
  if (flag && getByPath(profile, flag) === false) return null;
  return getByPath(root, path);
}

// runs/<id>/federal.xml and state.xml from the CSV xml_federal / xml_state
// columns (written by session-dir.js before fill). Cached per path+tag.
const xmlTagCache = new Map();

function xmlTagValues(runDir, fileName, tag) {
  if (!runDir || !fileName || !tag) return [];
  const xmlPath = path.join(runDir, fileName);
  const cacheKey = `${xmlPath}::${tag}`;
  if (xmlTagCache.has(cacheKey)) return xmlTagCache.get(cacheKey);
  let values = [];
  try {
    const xml = fs.readFileSync(xmlPath, "utf8");
    const re = new RegExp(`<${tag}>([^<]*)</${tag}>`, "g");
    let m;
    while ((m = re.exec(xml)) !== null) {
      const n = Number(String(m[1]).replace(/,/g, "").trim());
      if (!Number.isNaN(n)) values.push(n);
    }
    // NY MeF (IT-201) uses <TAG claimed="123"/> instead of <TAG>123</TAG>
    if (values.length === 0) {
      const claimedRe = new RegExp(`<${tag}\\s+[^>]*\\bclaimed="([^"]+)"`, "g");
      while ((m = claimedRe.exec(xml)) !== null) {
        const n = Number(String(m[1]).replace(/,/g, "").trim());
        if (!Number.isNaN(n)) values.push(n);
      }
    }
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    values = [];
  }
  xmlTagCache.set(cacheKey, values);
  return values;
}

// True when state.xml (or federal.xml) contains an opening tag matching any
// of `tags` (e.g. IT112R for NY resident credit for taxes paid to another
// state). Unlike xmlTagValues, this is a form-presence check — no numeric
// child required.
// Sum of <tag> inside any <Additions> block (CA Sch CA column C) — the actual
// add-back, unlike sibling <TaxExempt>, which is federal tax-exempt interest.
function xmlAdditionsTagValue(runDir, fileName, tag) {
  if (!runDir) return null;
  let xml;
  try {
    xml = fs.readFileSync(path.join(runDir, fileName), "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
  const vals = [...xml.matchAll(/<Additions>([\s\S]*?)<\/Additions>/g)]
    .flatMap(([, body]) => [...body.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, "g"))])
    .map(([, v]) => Number(String(v).replace(/,/g, "").trim()))
    .filter((n) => !Number.isNaN(n));
  return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
}

function xmlHasAnyOpeningTag(runDir, fileName, tags) {
  if (!runDir || !fileName || !tags?.length) return false;
  const xmlPath = path.join(runDir, fileName);
  const cacheKey = `${xmlPath}::has::${tags.join("|")}`;
  if (xmlTagCache.has(cacheKey)) return xmlTagCache.get(cacheKey);
  let found = false;
  try {
    const xml = fs.readFileSync(xmlPath, "utf8");
    found = tags.some((tag) => new RegExp(`<${tag}[\\s>]`, "i").test(xml));
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  xmlTagCache.set(cacheKey, found);
  return found;
}

// Raw inner XML of every <tag>…</tag> block (e.g. one SchNJ1065K1 per NJK-1).
function xmlBlocks(runDir, fileName, tag) {
  if (!runDir) return [];
  try {
    const xml = fs.readFileSync(path.join(runDir, fileName), "utf8");
    return [...xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => m[1]);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    return [];
  }
}

const NJ_HCC_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "June", "July", "Aug", "Sep", "Oct", "Nov", "Dec"];

function xmlChildText(block, tag) {
  const m = block?.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return m ? m[1].trim() : null;
}

function federalXmlTagValues(runDir, tag) {
  return xmlTagValues(runDir, "federal.xml", tag);
}

function carLoanInterestRows(ctx) {
  const rows = [];
  for (const person of ["primary", "spouse"]) {
    const d = ctx.profile?.[person]?.other_deductions_and_credits?.car_loan_interest_deduction;
    if (Array.isArray(d)) rows.push(...d);
    else if (d != null && typeof d === "object") rows.push(d);
  }
  return rows;
}

const PC_ENERGY_PART_I_KEYS = [
  "solar_electric_property_costs",
  "solar_water_heating_property_costs",
  "small_wind_property_costs",
  "qualified_geothermal_heat_pump_property_costs",
  "qualified_battery_storage_technology_costs_3",
].flatMap((k) => [`credits.home.eic.${k}__taxpayer`, `credits.home.eic.${k}__spouse`]);
const PC_ENERGY_FUEL_CELL_KEYS = ["credits.home.eic.fuel_cell_property_costs__taxpayer", "credits.home.eic.fuel_cell_property_costs__spouse"];
const PC_ENERGY_AUDIT_KEYS = ["credits.home.home_energy_audits.home_energy_audits", "credits.home.home_energy_audits.home_energy_audits.home_energy_audits_2"];
// 5695 Part II grid rows; slugs carry the builder's section labels (paired by OSIInPlaceGrid id).
const PC_ENERGY_IMPROVEMENT_ROWS = [
  ["insulation_meets_iecc.improvement_type", "insulation_meets_iecc.amount"],
  ["taxpayer.improvement_type", "taxpayer.amount"],
  ["mortgage_interest.improvement_type", "mortgage_interest.amount"],
  ["mortgage_interest.improvement_type_2", "mortgage_interest.amount_2"],
  ["mortgage_interest.improvement_type_3", "mortgage_interest.amount_3"],
  ["mortgage_interest.improvement_type_4", "mortgage_interest.amount_4"],
];

function pcAnyPositive(profile, keys) {
  return keys.some((k) => Number(profile?._keyed?.[k]) > 0);
}

// PC improvement-type option text is unconfirmed (no filled dump), so match on keywords.
function pcImprovementCode(text) {
  const t = String(text ?? "").toLowerCase();
  if (/biomass/.test(t)) return "BIOMASS";
  if (/heat pump/.test(t)) return /water heater/.test(t) ? "HEAT_PUMP_WATER_HEATER" : "HEAT_PUMP";
  if (/water heater/.test(t)) return "WATER_HEATER";
  if (/furnace|boiler/.test(t)) return "FURNACE";
  if (/air condition/.test(t)) return "CENTRAL_AIR";
  if (/window|skylight/.test(t)) return "WINDOW";
  if (/door/.test(t)) return "DOOR";
  if (/insulat/.test(t)) return "INSULATION";
  return null;
}

function pcEnergyImprovementCodes(profile) {
  const codes = new Set();
  for (const [typeKey, amountKey] of PC_ENERGY_IMPROVEMENT_ROWS) {
    if (!(Number(profile?._keyed?.[`credits.home.${amountKey}`]) > 0)) continue;
    const code = pcImprovementCode(profile._keyed[`credits.home.${typeKey}`]);
    if (code) codes.add(code);
  }
  return codes;
}

// April energy_credit paths the Home Energy Credit hub tiles test → the PC equivalent.
function pcEnergyPathClaimed(profile, aprilPath) {
  if (aprilPath === "energy_efficiency.insulation_amt") return pcEnergyImprovementCodes(profile).has("INSULATION");
  if (aprilPath === "fuel_cell") return pcAnyPositive(profile, PC_ENERGY_FUEL_CELL_KEYS);
  if (aprilPath === "energy_efficiency.is_home_audit") return pcAnyPositive(profile, PC_ENERGY_AUDIT_KEYS);
  return false;
}

function pcHasEnergyCredit(profile) {
  return (
    pcAnyPositive(profile, [...PC_ENERGY_PART_I_KEYS, ...PC_ENERGY_FUEL_CELL_KEYS, ...PC_ENERGY_AUDIT_KEYS, "credits.home.credit_for_enabling.cost_of_enabling_property"]) ||
    PC_ENERGY_IMPROVEMENT_ROWS.some(([, amountKey]) => Number(profile?._keyed?.[`credits.home.${amountKey}`]) > 0)
  );
}

function parseIt272Students(runDir) {
  if (!runDir) return [];
  const xmlPath = path.join(runDir, "state.xml");
  const cacheKey = `${xmlPath}::it272students`;
  if (xmlTagCache.has(cacheKey)) return xmlTagCache.get(cacheKey);
  let students = [];
  try {
    const xml = fs.readFileSync(xmlPath, "utf8");
    const it272 = xml.match(/<IT272\b[\s\S]*?<\/IT272>/i)?.[0] ?? "";
    // One student per IT272PARTnSTUDENT (Part 1, Part 2, …)
    const partRe = /<IT272PART(\d+)STUDENT>([\s\S]*?)<\/IT272PART\1STUDENT>/gi;
    let m;
    while ((m = partRe.exec(it272)) !== null) {
      const part = Number(m[1]);
      const claimed = (tag) => {
        const cm = m[2].match(new RegExp(`<${tag}\\s+[^>]*\\bclaimed="([^"]+)"`, "i"));
        return cm ? cm[1] : null;
      };
      students.push({
        part,
        firstName: claimed("FIRST_NAME"),
        lastName: claimed("LAST_NAME"),
        college: claimed("CLGE_NAME"),
        ein: claimed("EIN_ID"),
        tuition: claimed("CLGE_TUIT_AMT"),
      });
    }
    students.sort((a, b) => a.part - b.part);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
    students = [];
  }
  xmlTagCache.set(cacheKey, students);
  return students;
}

// Box 14 items have no fixed shape across employers/payroll providers — the
// same withholding shows up as "SDI", "CASDI" (confirmed live: California
// SDI reported as one concatenated word, no space), "CA SDI", "State
// Disability Ins.", "MAPFML" / "MA PFML" (family leave), etc. Matched by
// regex, case-insensitive, not exact equality — `keyword` may be a plain
// token ("SDI") or an alternation ("PFML|PFL|FLI|FML"). "CASDI" contains
// "SDI" as a literal substring, so a plain /SDI/i test already catches it
// without needing word boundaries or a fixed list of known spellings.
export function matchesBox14Keyword(description, keyword) {
  if (!description) return false;
  return new RegExp(keyword, "i").test(description);
}

// --- transforms: (value) => value ---

export const transforms = {
  isoDateToUsDate(iso) {
    if (!iso) return null;
    const [y, m, d] = iso.split("-");
    return `${m}/${d}/${y}`;
  },

  digitsOnly(value) {
    return value == null ? null : String(value).replace(/\D/g, "");
  },

  // ProConnect relationship select ("Daughter") → April/FTUSA enum key.
  pcRelationship(value) {
    if (value == null || value === "") return null;
    return String(value)
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, "_");
  },

  // W-2 Tips and Overtime gating radios: a missing/zero amount means "No,"
  // not "leave unanswered" (confirmed via payloads/joxia188.json).
  positiveAmountToBool(value) {
    return (value ?? 0) > 0;
  },

  isActiveParticipation(value) {
    return String(value ?? "").toUpperCase() === "ACTIVE";
  },

  rentalTypeCode(value) {
    const k = String(value ?? "")
      .toUpperCase()
      .replace(/-/g, "_");
    const map = {
      SINGLE_FAMILY: "1",
      MULTI_FAMILY: "2",
      MULTIFAMILY: "2",
      VACATION: "3",
      SHORT_TERM: "3",
      VACATION_SHORT_TERM: "3",
      COMMERCIAL: "4",
      LAND: "5",
      SELF_RENTAL: "7",
      OTHER: "8",
    };
    return map[k] ?? null;
  },

  // Companion to positiveAmountToBool — only fill the amount field once its
  // gating radio resolves to Yes; a 0/null amount collapses to null so we
  // never type into a field still hidden behind "No".
  positiveAmountOrNull(value) {
    return value > 0 ? value : null;
  },

  equalsTwelve(value) {
    return value === 12;
  },

  // CA Child Care #qp_percent_{i}: months lived / 12 → percent
  // (12 → 100). Page help: enter 100 if they lived with you all year.
  monthsToLivedPercent(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round((n / 12) * 100);
  },

  // NY City residency radios (tp/sp_nyc_residency): 365 → Full-year (F),
  // 1–364 → Part-year (P), 0/null → Nonresident (N).
  // NYC/Yonkers count as full-year residents at 6+ months (183+ days).
  nycResidencyCode(value) {
    const days = Number(value);
    if (!Number.isFinite(days) || days <= 0) return "N";
    if (days >= 184) return "F";
    return "P";
  },

  // ISO date → FTUSA month/day/year select values ("01".."12", "01".."31", "2025").
  isoDateMonth(value) {
    const m = /^\d{4}-(\d{2})-\d{2}/.exec(String(value ?? ""));
    return m ? m[1] : null;
  },

  isoDateDay(value) {
    const m = /^\d{4}-\d{2}-(\d{2})/.exec(String(value ?? ""));
    return m ? m[1] : null;
  },

  // Idaho grocery credit: qualifying months = 12 minus months incarcerated.
  twelveMinusMonths(value) {
    const n = Number(value);
    if (value == null || value === "" || !Number.isFinite(n)) return null;
    return String(Math.max(0, 12 - Math.min(12, n)));
  },

  isoDateYear(value) {
    const m = /^(\d{4})-\d{2}-\d{2}/.exec(String(value ?? ""));
    return m ? m[1] : null;
  },

  // Retirement Savings Credit counts a full-time student at 5+ months.
  atLeastFiveMonths(value) {
    return Number(value) >= 5;
  },

  daysToMonths(value) {
    const days = Number(value);
    if (!Number.isFinite(days) || days <= 0) return null;
    return String(Math.min(12, Math.max(1, Math.round(days / 30.42))));
  },

  yonkersResidencyCode(value) {
    const months = Number(value);
    if (!Number.isFinite(months) || months <= 0) return "N";
    if (months >= 6) return "F";
    return "P";
  },

  // NY W-2 locality dropdown (#temp_ny_local_name_{i}): April locality_raw_name
  // is often "NYC" / "Yonkers"; FTUSA options are "NEW YORK CITY" / "YONKERS".
  nycLocalityName(value) {
    if (value == null || value === "") return null;
    const s = String(value).trim().toUpperCase().replace(/\./g, "");
    if (s === "NYC" || s === "NEW YORK CITY" || s === "NEW YORK" || /\bNEW YORK CITY\b/.test(s) || s === "CITY OF NEW YORK") {
      return "NEW YORK CITY";
    }
    if (s === "YONKERS" || /\bYONKERS\b/.test(s)) return "YONKERS";
    return String(value).trim();
  },

  orZero(value) {
    return value ?? 0;
  },

  enumNotNone(value) {
    if (value == null || value === "") return false;
    return String(value).toUpperCase() !== "NONE";
  },

  // FTUSA #sdi_amt0 rejects amounts > 9999 (Save stays on SDI / SUI).
  clampAt9999(value) {
    if (value == null || value === "") return value;
    const n = Number(value);
    if (!Number.isFinite(n)) return value;
    return n > 9999 ? 9999 : n;
  },

  // Dependent "Student Dependent" is_student radio — April
  // basic_info.education.student_status is "FULL_TIME" | "NONE" (payload.json
  // John Long / related_parties).
  isFullTimeStudentStatus(value) {
    return value === "FULL_TIME";
  },

  isPresent(value) {
    return value != null;
  },

  isAbsent(value) {
    return value == null;
  },

  // isPresent treats [] as present; list-backed Yes/No questions need an actual item.
  hasItems(value) {
    return Array.isArray(value) && value.length > 0;
  },

  // April SCREAMING_SNAKE / SCREAMING enums → lowercase search text for
  // radio-by-label (HOUSEHOLD → "household", PUBLICLY_TRADED_STOCK →
  // "publicly traded stock"). Used so runtime label matching can find
  // FTUSA options we have not hard-coded by id.
  enumCodeToSearchText(value) {
    if (value == null || value === "") return null;
    return String(value).replace(/_/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  },

  // Sch C #misc_desc: FTUSA rejects "." and ":" (Save stays on Business
  // Expenses). Strip those chars. bf79b82c: "Etc." / "Supplies: Wires".
  ftusaMiscDesc(value) {
    if (value == null || value === "") return value;
    return String(value).replace(/[.:]/g, "").replace(/\s+/g, " ").trim();
  },

  // Same as enumCodeToSearchText but Title Case for free-text description
  // fields (HOUSEHOLD → "Household").
  enumCodeToTitleCase(value) {
    const lower = transforms.enumCodeToSearchText(value);
    if (!lower) return null;
    return lower.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  },

  greaterThanZero(value) {
    return value > 0;
  },

  // ND school district select values are the ND-1 code with a dash (27002 → "27-002").
  ndSchoolDistrictCode(value) {
    const code = ND_SCHOOL_DISTRICTS[value];
    return code ? `${code.slice(0, 2)}-${code.slice(2)}` : null;
  },

  // NE property tax county select uses "01".."93".
  twoDigit(value) {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? String(n).padStart(2, "0") : null;
  },

  // SC #county_code values are 01–46 (alphabetical), plus 99/88.
  scCountyCode(value) {
    if (!value) return null;
    const name = String(value).replace(/^STATE_SC_/, "").replace(/_/g, " ").trim().toUpperCase();
    return SC_COUNTY_CODES[name] ?? null;
  },

  scSolarType(value) {
    return SC_SOLAR_TYPES[String(value ?? "").toUpperCase()] ?? null;
  },

  // VT town selects are uppercase labels (SOUTH BURLINGTON).
  vtTownName(value) {
    if (!value) return null;
    return String(value).replace(/_/g, " ").replace(/\s+/g, " ").trim().toUpperCase();
  },

  // MN charitable subtraction asks "more than $500 in donations".
  greaterThan500(value) {
    return Number(value) > 500;
  },

  // WI municipality select is uppercase city/village/town names.
  // STATE_WI_ADAMS_COUNTY_FRIENDSHIP → FRIENDSHIP
  wiMunicipalityName(value) {
    const name = transforms.municipalityCodeToName(value);
    return name ? String(name).toUpperCase() : name;
  },

  // STATE_WI_ADAMS_FRIENDSHIP → "Adams Friendship" (radio-by-label token-matches "Adams-Friendship").
  wiSchoolDistrictSearch(value) {
    if (value == null || value === "") return null;
    const s = String(value).trim();
    if (/^\d{3,4}$/.test(s)) return s.padStart(4, "0");
    const raw = s.replace(/^STATE_[A-Z]{2}_/, "").replace(/_/g, " ").replace(/\s+/g, " ").trim();
    return raw
      .split(" ")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(" ");
  },

  // AL transfer-student grade select uses K / 1..12.
  alGradeCode(value) {
    if (value == null || value === "") return null;
    const s = String(value).toUpperCase().replace(/^GRADE_/, "");
    if (s === "K" || s === "KINDERGARTEN") return "K";
    const n = Number(s);
    return Number.isInteger(n) && n >= 1 && n <= 12 ? String(n) : null;
  },

  // f1099b's sold_date: defaults to year-end when april has no explicit
  // disposal date.
  soldDateOrDefault(value) {
    return value ? transforms.isoDateToUsDate(value) : "12/31/2025";
  },

  // april returns an array of box-7 codes (e.g. ["J"], or ["1","B"] for a
  // combo code) with numeric codes spelled out as words ("ONE".."NINE");
  // FTUSA's dist_code select takes a single value, one option per code OR
  // combo (e.g. "1B"). Combo codes aren't exercised by any known fixture —
  // each code is translated individually and joined, rather than guessing
  // further.
  distributionCodesToOption(codes) {
    const numberWords = {
      ONE: "1", TWO: "2", THREE: "3", FOUR: "4", FIVE: "5",
      SIX: "6", SEVEN: "7", EIGHT: "8", NINE: "9",
    };
    return (codes ?? []).map((code) => numberWords[code] ?? code).join("");
  },

  // stuck.json 2026-09-21 ("Distribution from an Inherited IRA"): box-7 code
  // 4 = Death. Interim rule per instructions — treat this 1099-R as an
  // inherited-IRA distribution when its distribution_codes includes 4
  // (spelled "FOUR" or "4"), else No. Revisit if a real inherited-IRA
  // fixture surfaces a more specific April source.
  hasDistributionCode4(codes) {
    return (codes ?? []).some((code) => code === "4" || code === "FOUR");
  },

  not(value) {
    return !value;
  },

  // Missing stays false (unlike `not`), so an unanswered April bool can't flip a Yes.
  isExplicitFalse(value) {
    return value === false;
  },

  // f1099b_info.purchase_date_or_various is "VARIOUS" or an actual date
  // string — the authoritative signal for Stock or Investment Sale
  // Information's is_specific_date (corrected 2026-09-21: previously
  // derived from date_acquired's mere presence, which happens to give the
  // same answer when date_acquired is null for a VARIOUS row, but isn't
  // the real signal per instructions).
  isNotVariousPurchase(value) {
    return value !== "VARIOUS";
  },

  // Coerce missing/null April bools to false so required FTUSA Yes/No radios
  // still get an answer (e.g. is_five_percent only present on actual-expense
  // vehicle rows).
  // 2025 dependent filing thresholds (FTUSA Dependent Filing Requirement): earned > $15,750;
  // gross > max($1,350, earned up to $15,300 + $450). No April unearned amount, so gross = earned.
  dependentEarnedOverFilingThreshold(value) {
    return value == null || value === "" ? null : Number(value) > 15750;
  },

  dependentGrossOverFilingThreshold(value) {
    if (value == null || value === "") return null;
    const v = Number(value);
    return v > Math.max(1350, Math.min(v, 15300) + 450);
  },

  boolOrFalse(value) {
    return Boolean(value);
  },

  // K-1 participation_type PASSIVE → No (inactive); anything else → Yes.
  isNotPassiveParticipation(value) {
    return String(value ?? "").toUpperCase() !== "PASSIVE";
  },

  // Schedule K-1 codes: CODE_A → A; CODE_V_QBI → V (FTUSA Box 17 "V:
  // Section 199A"); CODE_C → C. Leading letter run only — not V_QBI.
  // IN W-2 Box 20 county code ("29") → FTUSA option prefix "29 - " (e.g. "29 - Hamilton").
  inCountyCodeOption(value) {
    const code = String(value ?? "").trim();
    return /^\d{1,2}$/.test(code) ? `${code.padStart(2, "0")} - ` : null;
  },

  isFullYearCoverage(value) {
    return value == null ? null : String(value).toUpperCase() === "FULL_YEAR";
  },

  k1CodeLetter(value) {
    const raw = String(value ?? "");
    if (raw === "") return null;
    const m = raw.match(/^CODE_([A-Z]+)/i);
    if (m) return m[1].toUpperCase();
    const letters = raw.match(/^([A-Z]+)/i);
    return letters ? letters[1].toUpperCase() : raw;
  },

  // CA HOH marital-status select (#hoh_tp_marital_status): Married when federal
  // filing status is MFJ/MFS (or long forms); otherwise Single (HOH, Single, etc.).
  filingStatusToHohMarital(value) {
    const s = String(value ?? "").toUpperCase();
    if (
      s === "MFJ" ||
      s === "MARRIED_FILING_JOINTLY" ||
      s === "MFS" ||
      s === "MARRIED_FILING_SEPARATELY"
    ) {
      return "Married";
    }
    return "Single";
  },

  // Oregon prior-year filing-status select: S/M/D/H/Q.
  filingStatusToOrLetter(value) {
    const s = String(value ?? "").toUpperCase();
    if (s === "S" || s === "SINGLE") return "S";
    if (s === "M" || s === "MFJ" || s === "MARRIED_FILING_JOINTLY") return "M";
    if (s === "D" || s === "MFS" || s === "MARRIED_FILING_SEPARATELY") return "D";
    if (s === "H" || s === "HOH" || s === "HEAD_OF_HOUSEHOLD") return "H";
    if (s === "Q" || s === "QSS" || s === "QUALIFYING_SURVIVING_SPOUSE" || s === "QW") return "Q";
    return null;
  },

  // FTUSA asks for 100% of business meals; April's other_meals_expense_amount
  // is the post-50%-limitation (deductible) figure — double it on the way in.
  // 0/null stays null so we do not type #meals (hidden behind is_meals No).
  timesTwo(value) {
    if (value == null || value === "") return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    return n * 2;
  },

  // Schedule C principal-business-code radios are id'd bus_code-<NAICS>
  // (e.g. bus_code-561730). April stores the bare code string.
  busCodeRadioId(code) {
    return code == null || code === "" ? null : `bus_code-${code}`;
  },

  // #state_or_locality on State or Local Tax Refund uses full names as
  // option values ("California"), while April stores 2-letter codes ("CA").
  stateCodeToFullName(value) {
    if (value == null || value === "") return value;
    const key = String(value).trim().toUpperCase();
    return US_STATE_CODE_TO_NAME[key] ?? value;
  },

  // April's county value is formatted "STATE_XX_COUNTYNAME" (e.g.
  // "STATE_CA_ALAMEDA", "STATE_CA_CONTRA_COSTA" — confirmed live multi-word
  // counties are underscore-joined) — FTUSA's county <select> expects the
  // plain, properly-capitalized name ("Alameda", "Contra Costa": confirmed
  // against a live CA county option-list dump). Strips everything through
  // the second underscore (not a literal "STATE_XX_" match, so a county
  // name containing its own underscore stays intact), then title-cases
  // each underscore-separated word and joins with spaces. Plain per-word
  // title-casing is wrong for some real county names (STATE_IL_MCHENRY is
  // actually "McHenry", not "Mchenry") — COUNTY_NAME_OVERRIDES covers known
  // exceptions; add to it as more are confirmed live rather than trying to
  // pre-populate every state's full county list up front.
  stateCountyCodeToCountyName(value) {
    if (!value) return value;
    const match = value.match(/^[^_]*_[^_]*_(.+)$/);
    const raw = match ? match[1] : value;
    return raw.split("_").map(titleCaseCountyWord).join(" ");
  },

  // STATE_VA_* → FTUSA VA FIPS (option value). Independent cities are 5xx/6xx/7xx/8xx;
  // appending "County" would miss BUENA VISTA CITY / ALEXANDRIA CITY / etc.
  vaCountyOrCityName(value) {
    if (!value) return value;
    const key = String(value).toUpperCase().trim();
    return VA_LOCALITY_FIPS[key] ?? value;
  },

  // MO county options spell saints "St. Louis County" / "St. Genevieve" (incl. Ste. Genevieve).
  moCountyName(value) {
    const name = transforms.stateCountyCodeToCountyName(value);
    if (!name) return name;
    const st = name.replace(/^Ste?\.? /i, "St. ");
    return /^St\. Louis$/i.test(st) ? "St. Louis County" : st;
  },

  stateCountyCodeToUpperName(value) {
    if (!value) return value;
    const match = value.match(/^[^_]*_[^_]*_(.+)$/);
    return (match ? match[1] : value).replace(/_/g, " ").toUpperCase();
  },

  // STATE_NJ_ATLANTIC_COUNTY_GALLOWAY_TOWNSHIP → "Galloway Township"
  municipalityCodeToName(value) {
    if (!value) return value;
    const raw = value.includes("_COUNTY_") ? value.split("_COUNTY_").pop() : value;
    return raw.split("_").map(titleCaseCountyWord).join(" ");
  },
};

// Exported (not just used internally by stateCodeToFullName) so engine.js's
// generic `select` matcher can try "acronym first, full name as fallback"
// for ANY select whose resolved value happens to be a 2-letter state code —
// see the applyMappedField comment on candidate-based matching for why:
// FTUSA's own <option> format (code vs. full name) isn't consistent across
// every state-ish select, and guessing wrong via a blind transform picked
// "Delaware" for "WA" (substring match: "delaWAre").
export const US_STATE_CODE_TO_NAME = {
  AL: "Alabama",
  AK: "Alaska",
  AZ: "Arizona",
  AR: "Arkansas",
  CA: "California",
  CO: "Colorado",
  CT: "Connecticut",
  DE: "Delaware",
  DC: "District of Columbia",
  FL: "Florida",
  GA: "Georgia",
  HI: "Hawaii",
  ID: "Idaho",
  IL: "Illinois",
  IN: "Indiana",
  IA: "Iowa",
  KS: "Kansas",
  KY: "Kentucky",
  LA: "Louisiana",
  ME: "Maine",
  MD: "Maryland",
  MA: "Massachusetts",
  MI: "Michigan",
  MN: "Minnesota",
  MS: "Mississippi",
  MO: "Missouri",
  MT: "Montana",
  NE: "Nebraska",
  NV: "Nevada",
  NH: "New Hampshire",
  NJ: "New Jersey",
  NM: "New Mexico",
  NY: "New York",
  NC: "North Carolina",
  ND: "North Dakota",
  OH: "Ohio",
  OK: "Oklahoma",
  OR: "Oregon",
  PA: "Pennsylvania",
  RI: "Rhode Island",
  SC: "South Carolina",
  SD: "South Dakota",
  TN: "Tennessee",
  TX: "Texas",
  UT: "Utah",
  VT: "Vermont",
  VA: "Virginia",
  WA: "Washington",
  WV: "West Virginia",
  WI: "Wisconsin",
  WY: "Wyoming",
};

const US_STATE_NAME_TO_CODE = Object.fromEntries(
  Object.entries(US_STATE_CODE_TO_NAME).map(([code, name]) => [name.toUpperCase(), code])
);
const US_STATE_NAMES_LONGEST_FIRST = Object.keys(US_STATE_NAME_TO_CODE).sort((a, b) => b.length - a.length);
const US_STATE_ABBREV_WORD = /\b(AL|AK|AZ|AR|CA|CO|CT|DC|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/;

function stateCodeFromText(text) {
  if (text == null || text === "") return null;
  const s = String(text);
  for (const name of US_STATE_NAMES_LONGEST_FIRST) {
    if (new RegExp(`\\b${name}\\b`, "i").test(s)) return US_STATE_NAME_TO_CODE[name];
  }
  return s.match(US_STATE_ABBREV_WORD)?.[1] ?? null;
}

const COUNTY_NAME_OVERRIDES = {
  MCHENRY: "McHenry",
};

// April USCountyType STATE_VA_* → FreeTaxUSA #county_code option values (VA locality FIPS).
// Appomattox is FTUSA's misspelled "APPOMATOX COUNTY" (011). DC → OUT OF STATE (300).
const VA_LOCALITY_FIPS = {
  STATE_VA_ACCOMACK: "001",
  STATE_VA_ALBEMARLE: "003",
  STATE_VA_ALEXANDRIA: "510",
  STATE_VA_ALLEGHANY: "005",
  STATE_VA_AMELIA: "007",
  STATE_VA_AMHERST: "009",
  STATE_VA_APPOMATTOX: "011",
  STATE_VA_ARLINGTON: "013",
  STATE_VA_AUGUSTA: "015",
  STATE_VA_BATH: "017",
  STATE_VA_BEDFORD: "019",
  STATE_VA_BLAND: "021",
  STATE_VA_BOTETOURT: "023",
  STATE_VA_BRISTOL: "520",
  STATE_VA_BRUNSWICK: "025",
  STATE_VA_BUCHANAN: "027",
  STATE_VA_BUCKINGHAM: "029",
  STATE_VA_BUENA_VISTA: "530",
  STATE_VA_CAMPBELL: "031",
  STATE_VA_CAROLINE: "033",
  STATE_VA_CARROLL: "035",
  STATE_VA_CHARLES_CITY: "036",
  STATE_VA_CHARLOTTE: "037",
  STATE_VA_CHARLOTTESVILLE: "540",
  STATE_VA_CHESAPEAKE: "550",
  STATE_VA_CHESTERFIELD: "041",
  STATE_VA_CLARKE: "043",
  STATE_VA_COLONIAL_HEIGHTS: "570",
  STATE_VA_COVINGTON: "580",
  STATE_VA_CRAIG: "045",
  STATE_VA_CULPEPER: "047",
  STATE_VA_CUMBERLAND: "049",
  STATE_VA_DANVILLE: "590",
  STATE_VA_DICKENSON: "051",
  STATE_VA_DINWIDDIE: "053",
  STATE_VA_DISTRICT_OF_COLUMBIA: "300",
  STATE_VA_EMPORIA: "595",
  STATE_VA_ESSEX: "057",
  STATE_VA_FAIRFAX_CITY: "600",
  STATE_VA_FAIRFAX_COUNTY: "059",
  STATE_VA_FALLS_CHURCH: "610",
  STATE_VA_FAUQUIER: "061",
  STATE_VA_FLOYD: "063",
  STATE_VA_FLUVANNA: "065",
  STATE_VA_FRANKLIN_CITY: "620",
  STATE_VA_FRANKLIN_COUNTY: "067",
  STATE_VA_FREDERICK: "069",
  STATE_VA_FREDERICKSBURG: "630",
  STATE_VA_GALAX: "640",
  STATE_VA_GILES: "071",
  STATE_VA_GLOUCESTER: "073",
  STATE_VA_GOOCHLAND: "075",
  STATE_VA_GRAYSON: "077",
  STATE_VA_GREENE: "079",
  STATE_VA_GREENSVILLE: "081",
  STATE_VA_HALIFAX: "083",
  STATE_VA_HAMPTON: "650",
  STATE_VA_HANOVER: "085",
  STATE_VA_HARRISONBURG: "660",
  STATE_VA_HENRICO: "087",
  STATE_VA_HENRY: "089",
  STATE_VA_HIGHLAND: "091",
  STATE_VA_HOPEWELL: "670",
  STATE_VA_ISLE_OF_WIGHT: "093",
  STATE_VA_JAMES_CITY: "095",
  STATE_VA_KING_AND_QUEEN: "097",
  STATE_VA_KING_GEORGE: "099",
  STATE_VA_KING_WILLIAM: "101",
  STATE_VA_LANCASTER: "103",
  STATE_VA_LEE: "105",
  STATE_VA_LEXINGTON: "678",
  STATE_VA_LOUDOUN: "107",
  STATE_VA_LOUISA: "109",
  STATE_VA_LUNENBURG: "111",
  STATE_VA_LYNCHBURG: "680",
  STATE_VA_MADISON: "113",
  STATE_VA_MANASSAS: "683",
  STATE_VA_MANASSAS_PARK: "685",
  STATE_VA_MARTINSVILLE: "690",
  STATE_VA_MATHEWS: "115",
  STATE_VA_MECKLENBURG: "117",
  STATE_VA_MIDDLESEX: "119",
  STATE_VA_MONTGOMERY: "121",
  STATE_VA_NELSON: "125",
  STATE_VA_NEWPORT_NEWS: "700",
  STATE_VA_NEW_KENT: "127",
  STATE_VA_NORFOLK: "710",
  STATE_VA_NORTHAMPTON: "131",
  STATE_VA_NORTHUMBERLAND: "133",
  STATE_VA_NORTON: "720",
  STATE_VA_NOTTOWAY: "135",
  STATE_VA_ORANGE: "137",
  STATE_VA_PAGE: "139",
  STATE_VA_PATRICK: "141",
  STATE_VA_PETERSBURG: "730",
  STATE_VA_PITTSYLVANIA: "143",
  STATE_VA_POQUOSON: "735",
  STATE_VA_PORTSMOUTH: "740",
  STATE_VA_POWHATAN: "145",
  STATE_VA_PRINCE_EDWARD: "147",
  STATE_VA_PRINCE_GEORGE: "149",
  STATE_VA_PRINCE_WILLIAM: "153",
  STATE_VA_PULASKI: "155",
  STATE_VA_RADFORD: "750",
  STATE_VA_RAPPAHANNOCK: "157",
  STATE_VA_RICHMOND_CITY: "760",
  STATE_VA_RICHMOND_COUNTY: "159",
  STATE_VA_ROANOKE_CITY: "770",
  STATE_VA_ROANOKE_COUNTY: "161",
  STATE_VA_ROCKBRIDGE: "163",
  STATE_VA_ROCKINGHAM: "165",
  STATE_VA_RUSSELL: "167",
  STATE_VA_SALEM: "775",
  STATE_VA_SCOTT: "169",
  STATE_VA_SHENANDOAH: "171",
  STATE_VA_SMYTH: "173",
  STATE_VA_SOUTHAMPTON: "175",
  STATE_VA_SPOTSYLVANIA: "177",
  STATE_VA_STAFFORD: "179",
  STATE_VA_STAUNTON: "790",
  STATE_VA_SUFFOLK: "800",
  STATE_VA_SURRY: "181",
  STATE_VA_SUSSEX: "183",
  STATE_VA_TAZEWELL: "185",
  STATE_VA_VIRGINIA_BEACH: "810",
  STATE_VA_WARREN: "187",
  STATE_VA_WASHINGTON: "191",
  STATE_VA_WAYNESBORO: "820",
  STATE_VA_WESTMORELAND: "193",
  STATE_VA_WILLIAMSBURG: "830",
  STATE_VA_WINCHESTER: "840",
  STATE_VA_WISE: "195",
  STATE_VA_WYTHE: "197",
  STATE_VA_YORK: "199",
};

function titleCaseCountyWord(word) {
  const upper = word.toUpperCase();
  if (COUNTY_NAME_OVERRIDES[upper]) return COUNTY_NAME_OVERRIDES[upper];
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

// --- derive: (ctx, args) => value, where ctx = { profile, item } ---

const SPOUSE_FILING_STATUSES = new Set([
  "MARRIED_FILING_JOINTLY", "MFJ",
  "MARRIED_FILING_SEPARATELY", "MFS",
]);

export function hasSpouseOnReturn(profile) {
  if (profile?._source === "proconnect") return SPOUSE_FILING_STATUSES.has(profile.client?.filing_status);
  return SPOUSE_FILING_STATUSES.has(profile.household?.filing_status?.federal);
}

// ProConnect payloads record ownership as owner: "taxpayer" | "spouse" | "joint".
function pcOwnerFlag(profile, owner) {
  if (!hasSpouseOnReturn(profile)) return null;
  if (owner === "spouse") return "S";
  if (owner === "joint") return "B";
  return "T";
}

// FTUSA child-care expense inputs label each dependent "FIRST M LAST" (upper).
// Normalize so "Raelynn E Anstead" ↔ "RAELYNN E ANSTEAD".
function normalizePersonName(s) {
  return String(s ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function formatAprilPersonName(name) {
  if (!name) return "";
  return [name.first_name, name.middle_name, name.last_name].filter(Boolean).join(" ");
}

// FTUSA often anonymizes the last name (Alzebdieh → DOE). Match first name,
// and middle initial when both sides have one.
function personNameMatchesLabel(label, name) {
  const a = normalizePersonName(label).split(" ").filter(Boolean);
  const b = normalizePersonName(formatAprilPersonName(name)).split(" ").filter(Boolean);
  if (!a.length || !b.length || a[0] !== b[0]) return false;
  const mid = (tokens) => (tokens.length >= 3 ? tokens[1] : tokens.length === 2 && tokens[1].length === 1 ? tokens[1] : null);
  const aMid = mid(a);
  const bMid = mid(b);
  if (aMid && bMid && aMid !== bMid) return false;
  return true;
}

function educationalExpenseRows(profile) {
  // primary/spouse.educational_expenses is an object (state localities) in some payloads.
  return [
    profile?.form_staging_data?.educational_expenses,
    profile?.primary?.educational_expenses,
    profile?.spouse?.educational_expenses,
  ].flatMap((rows) => (Array.isArray(rows) ? rows : []));
}

function personById(profile, id) {
  if (!id) return null;
  if (profile?.primary?._id === id) return profile.primary;
  if (profile?.spouse?._id === id) return profile.spouse;
  return (profile?.related_parties ?? []).find((p) => p?._id === id) ?? null;
}

function sc1099rForOwner(profile, owner) {
  return (profile?.form_staging_data?.retirement?.f1099r_forms ?? []).filter(
    (f) => (resolveOwnerFlag(profile, f?.input_form_addressing_info?.recipients) ?? "T") === owner
  );
}

function rowsWithQualifiedEducationExpense(profile) {
  return educationalExpenseRows(profile).filter((row) =>
    (row.f1098t_forms ?? []).some((form) => form?.payment_qualified_education_expense_amount != null)
  );
}

// True when an INT/DIV/B form has any non-zero money amount. Skips
// uploaded_document (byte sizes) and addressing (ids/zips). Used to drop
// empty consolidated-1099 stubs before opening an investment visit.
function investmentFormHasReportableAmounts(item, kind) {
  const root = kind === "stockSales" ? item?.f1099b_info ?? item : item;
  const walk = (node, depth) => {
    if (node == null || depth > 6) return false;
    // Skip stubs and noise under $0.50 (e.g. NFS INT 0.07).
    if (typeof node === "number") return Number.isFinite(node) && Math.abs(node) >= 0.5;
    if (Array.isArray(node)) return node.some((x) => walk(x, depth + 1));
    if (typeof node !== "object") return false;
    for (const [k, v] of Object.entries(node)) {
      if (
        k === "uploaded_document" ||
        k === "input_form_addressing_info" ||
        k === "_id" ||
        k === "recipients" ||
        k === "account_number"
      ) {
        continue;
      }
      if (walk(v, depth + 1)) return true;
    }
    return false;
  };
  return walk(root, 0);
}

// IRS Schedule D Capital Loss Carryover Worksheet (lines 6 & 14) from prior-
// year April fields under primary.capital_gain_loss.carryover.prior_year:
//   short_term_capital_gain_loss → Sch D line 7
//   long_term_capital_gain_loss  → Sch D line 15
//   allowable_capital_loss       → Sch D line 21
//   taxable_income               → Form 1040 line 15 (null treated as 0)
// Returns positive ST/LT carryovers for FTUSA #short_carry_over / #long_carry_over.
function capitalLossCarryoverAmounts(profile) {
  const py =
    profile?.primary?.capital_gain_loss?.carryover?.prior_year ??
    profile?.form_staging_data?.capital_gain_loss?.carryover?.prior_year;
  if (!py || typeof py !== "object") return { short: 0, long: 0 };

  const stNet = Number(py.short_term_capital_gain_loss) || 0; // Sch D line 7
  const ltNet = Number(py.long_term_capital_gain_loss) || 0; // Sch D line 15
  const allowable = Number(py.allowable_capital_loss) || 0; // Sch D line 21
  const taxableIncome = py.taxable_income == null ? 0 : Number(py.taxable_income) || 0;

  // Worksheet only applies when line 21 is a loss (and overall loss wasn't
  // fully absorbed — we still run the arithmetic; gains yield zeros).
  if (allowable >= 0 && stNet >= 0 && ltNet >= 0) return { short: 0, long: 0 };

  // Line 1–4
  const line1 = taxableIncome;
  const line2 = allowable < 0 ? Math.abs(allowable) : 0;
  const line3 = Math.max(0, line1 + line2);
  const line4 = Math.min(line2, line3);

  // Lines 5–8 (short-term)
  let line5 = 0;
  let line8 = 0;
  if (stNet < 0) {
    line5 = Math.abs(stNet);
    const line6 = ltNet > 0 ? ltNet : 0;
    const line7 = line4 + line6;
    line8 = Math.max(0, line5 - line7);
  }

  // Lines 9–13 (long-term)
  let line13 = 0;
  if (ltNet < 0) {
    const line9 = Math.abs(ltNet);
    const line10 = stNet > 0 ? stNet : 0;
    const line11 = Math.max(0, line4 - line5);
    const line12 = line10 + line11;
    line13 = Math.max(0, line9 - line12);
  }

  return { short: line8, long: line13 };
}

// Resolves which of primary/spouse (or both) an income document belongs to,
// from its `...recipients` array — each entry is `{ _id }` referencing
// profile.primary._id or profile.spouse._id (anonymize.js keeps ids on
// `recipients[]` specifically so this keeps working post-anonymization).
// Returns null when there's no spouse on the return at all, since FTUSA
// never renders the ts_flag field in that case — callers pass this straight
// through radio-enum's null-means-skip handling.
export function resolveOwnerFlag(profile, recipients) {
  if (!hasSpouseOnReturn(profile)) return null;
  const ids = (recipients ?? []).map((r) => r?._id).filter(Boolean);
  const isPrimary = ids.includes(profile.primary?._id);
  const isSpouse = ids.includes(profile.spouse?._id);
  if (isPrimary && isSpouse) return "B";
  if (isSpouse) return "S";
  return "T"; // defaults to the primary when recipients is empty/missing
}

export const ownerFlagIds = { T: "ts_flag-T", S: "ts_flag-S", B: "ts_flag-B" };

function ownerFirstName(profile, owner) {
  if (profile?._source === "proconnect") {
    return owner === "S" ? profile.client?.spouse?.first_name : profile.client?.taxpayer?.first_name;
  }
  return owner === "S" ? profile.spouse?.basic_info?.name?.first_name : profile.primary?.basic_info?.name?.first_name;
}

const K1_INCOME_BOXES = ["ordinary_income_amt", "net_rental_income_amt", "other_rental_income_amt"];
const K1_SPLIT_HEADER_KEYS = [
  "k1_type", "beginning_date", "end_date", "is_final", "is_amended", "input_form_addressing_info",
  "issuer_name", "owner", "participation_type", "is_material_participation",
];
const k1SplitCache = new WeakMap();

function splitK1ByIncomeBox(form) {
  if (!form || typeof form !== "object") return [form];
  if (k1SplitCache.has(form)) return k1SplitCache.get(form);
  const boxes = K1_INCOME_BOXES.filter((k) => Number(form[k]));
  let out = [form];
  if (boxes.length > 1) {
    const [first, ...rest] = boxes;
    const primary = { ...form, _k1SplitBox: first };
    for (const k of rest) primary[k] = null;
    const header = Object.fromEntries(K1_SPLIT_HEADER_KEYS.filter((k) => k in form).map((k) => [k, form[k]]));
    if (form.partnership?.partner_type) header.partnership = { partner_type: form.partnership.partner_type };
    out = [primary, ...rest.map((k) => ({ ...header, [k]: form[k], _k1SplitBox: k }))];
  }
  k1SplitCache.set(form, out);
  return out;
}

function pcHomeOfficeRecord(ctx) {
  const item = ctx.item;
  if (item?.home_business && typeof item.home_business === "object") return item.home_business;
  if (
    item?.indirect_expenses ||
    item?.mortgage_interest != null ||
    item?.utilities != null ||
    item?.business_use_area_sqft != null
  ) {
    return item;
  }
  return ctx.profile?.form_8829 ?? {};
}

function pcHomeOfficeAmount(ctx, field) {
  const home = pcHomeOfficeRecord(ctx);
  return home.indirect_expenses?.[field] ?? home[field] ?? null;
}

export const derive = {
  hasSpouseOnReturn(ctx) {
    return hasSpouseOnReturn(ctx.profile);
  },

  // Generic "reach into the current item/profile by dot path" escape hatch
  // for values that aren't literal `april` passthroughs but also don't need
  // any real logic (e.g. a visit's own `kind` field).
  itemField(ctx, { path, scope = "item" }) {
    return getByPath(scope === "profile" ? ctx.profile : ctx.item, path);
  },

  // State Tax-Exempt Dividends follows Dividend Income's inline repeat.
  // walkUntil keeps the investment *visit* ({ items: [divForm] }), not the
  // 1099-DIV — april "exempt_interest_dividends_amount" was undefined and
  // #in_exempt saved empty (d6e0eadd Apex $122.73).
  itemOrFirstNested(ctx, { path }) {
    const direct = getByPath(ctx.item, path);
    if (direct != null) return direct;
    const nested = ctx.item?.items;
    if (Array.isArray(nested) && nested.length > 0) return getByPath(nested[0], path);
    return null;
  },

  // getByPath has no bracket/array-index support — this is the escape hatch
  // for "index 0 of an array field" cases (e.g. W-2G's single-row
  // state/locality passthroughs).
  arrayElementField(ctx, { arrayPath, index = 0, field }) {
    if (isScheduleCExpenseGatedOff(ctx.item, arrayPath)) return undefined;
    const arr = getByPath(ctx.item, arrayPath);
    const row = arr?.[index];
    if (!field) return row;
    // `field` may be a dotted path into the row (e.g. issuer nested under
    // input_form_addressing_info) — single-segment keys still work.
    return field.includes(".") ? getByPath(row, field) : row?.[field];
  },

  // The ts_flag ownership radio, present on every per-form income screen
  // once a spouse is on the return. `recipientsPath` is relative to
  // ctx.item (e.g. "input_form_addressing_info.recipients", or
  // "f1099b_info.input_form_addressing_info.recipients" for 1099-B, which
  // nests one level deeper).
  ownerFlagForRecipients(ctx, { recipientsPath }) {
    return resolveOwnerFlag(ctx.profile, getByPath(ctx.item, recipientsPath));
  },

  pcOwnerFlag(ctx, { ownerPath = "owner" }) {
    const item = ctx.item;
    if (item?.kind && Array.isArray(item.items)) {
      const flags = new Set(item.items.map((row) => pcOwnerFlag(ctx.profile, row.owner)));
      if (flags.size === 0) return null;
      if (flags.size > 1 || flags.has("B")) return "B";
      return [...flags][0];
    }
    return pcOwnerFlag(ctx.profile, getByPath(item, ownerPath));
  },

  // FTUSA's dist_code select has one option per code or combo; PC lists the two Box 7 codes
  // separately (D, 4). Most combos exist in both orders (4D / D4) but some only one way (Y4).
  pcDistributionCode(ctx) {
    const [c1, c2] = [ctx.item?.box7_code_1, ctx.item?.box7_code_2].map((c) => String(c ?? "").trim().toUpperCase());
    if (!c1 && !c2) return null;
    if (!c1 || !c2) return c1 || c2;
    return [c1 + c2, c2 + c1].find((combo) => FTUSA_DIST_CODES.has(combo)) ?? c1 + c2;
  },

  // A description box that only needs text when its PC amount is present (e.g. Other income: "Other income").
  pcTextIfKeyed(ctx, { keys, text }) {
    return (keys ?? []).some((k) => Number(ctx.item?._keyed?.[k] ?? ctx.profile?._keyed?.[k]) > 0) ? text : null;
  },

  // FTUSA asks tips/overtime per W-2 / 1099-NEC/MISC; ProConnect has one Schedule 1-A total per person.
  // The whole total goes on that person's first form in `listPath`; their other forms answer No.
  pc1099TipsOrOvertime(ctx, { keys, amount = false, listPath = "f1099misc" }) {
    const forms = getByPath(ctx.profile, listPath) ?? [];
    const formKey = (m) => [m?.payer ?? m?.employer, m?.payer_ein ?? m?.employer_ein, m?.box3_other_income, m?.schedule_c, m?.owner].join("|");
    const item = ctx.item;
    const none = amount ? null : false;
    if (!item || !forms.some((m) => formKey(m) === formKey(item))) return none;
    const owner = item.owner === "spouse" ? "spouse" : "taxpayer";
    const first = forms.find((m) => (m.owner === "spouse" ? "spouse" : "taxpayer") === owner);
    if (formKey(first) !== formKey(item)) return none;
    const total = Number(ctx.profile?._keyed?.[keys?.[owner]]) || 0;
    if (total <= 0) return none;
    return amount ? total : true;
  },

  // ProConnect has no rollover/inherited/QCD inputs; FTUSA's 1099-R follow-ups are answered
  // from the Box 7 codes (IRS 1099-R Table 1). Indirect rollovers and IRA→Roth conversions
  // share codes 1/2/7 with cash-outs, so they stay No.
  pcDistributionCodeRule(ctx, { rule }) {
    const codes = new Set([ctx.item?.box7_code_1, ctx.item?.box7_code_2].flatMap((c) => String(c ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "").split("")));
    const rolledOver = codes.has("G") || codes.has("H");
    const taxable = Number(ctx.item?.box2a_taxable_amount) || 0;
    switch (rule) {
      case "inherited": return codes.has("4");
      case "rollover": return rolledOver;
      case "rolloverAmount": return rolledOver ? ctx.item?.box1_gross_distribution ?? null : null;
      case "desRothRollover": return codes.has("H") || (codes.has("G") && codes.has("B"));
      case "pensionRothRollover": return codes.has("G") && !codes.has("B") && taxable > 0;
      case "qcd": return codes.has("Y");
      default: throw new Error(`pcDistributionCodeRule: unknown rule "${rule}"`);
    }
  },

  // PC 1099-R often has name/EIN only. FTUSA still requires a payer address
  // to Save — use the form's address when present, else the client's.
  pcPayerAddressPart(ctx, { part }) {
    const payer = ctx.item?.payer_address ?? {};
    const home = ctx.profile?.client?.address ?? {};
    const raw = payer[part] || home[part];
    if (raw == null || raw === "") return null;
    if (part === "zip") {
      const digits = String(raw).replace(/\D/g, "");
      return digits.slice(0, 5) || null;
    }
    return raw;
  },

  // Same payer can appear on several 1099-Rs (TSP-5503 / 5502 / 5501) with
  // the EIN filled on only one. FTUSA requires pay_id_e on every form.
  pcPayerEin(ctx) {
    const own = ctx.item?.payer_ein;
    if (own) return String(own).replace(/\D/g, "") || own;
    const base = String(ctx.item?.payer ?? "")
      .replace(/-\d{3,}$/, "")
      .trim()
      .toLowerCase();
    if (!base) return "123456789";
    const sib = (ctx.profile?.f1099r ?? []).find((row) => {
      if (!row?.payer_ein) return false;
      return (
        String(row.payer ?? "")
          .replace(/-\d{3,}$/, "")
          .trim()
          .toLowerCase() === base
      );
    });
    return sib?.payer_ein ? String(sib.payer_ein).replace(/\D/g, "") : "123456789";
  },

  // List screens reuse the same FTUSA form. A missing PC box must clear the
  // leftover from the previous 1099-R, not skip. G/H rollovers with no 2a → 0.
  pc1099rBoxOrEmpty(ctx, { field, rolloverZero } = {}) {
    const v = ctx.item?.[field];
    if (v != null && v !== "") return v;
    if (rolloverZero) {
      const code = String(ctx.item?.box7_code_1 ?? "").toUpperCase();
      if (code === "G" || code === "H") return 0;
    }
    return "";
  },

  // Form 8829 is the actual-expense method — never the simplified $5/sqft.
  pcHomeOfficeSimplified(ctx) {
    const home = pcHomeOfficeRecord(ctx);
    if (ctx.profile?.form_8829) return false;
    if (home.indirect_expenses || home.mortgage_interest != null || home.utilities != null) return false;
    if (/8829/i.test(String(home.form ?? ""))) return false;
    return true;
  },

  pcHomeOfficeStartDate(ctx) {
    return pcHomeOfficeRecord(ctx).date_placed_in_service || "01/01/2020";
  },

  pcHomeOfficeExpense(ctx, { field }) {
    return pcHomeOfficeAmount(ctx, field);
  },

  // Whole-home 8829 lines on FTUSA. Keep the amount on the regular field
  // (Deductible Mortgage Interest / Utilities) — excess is prior-year only.
  pcHomeOfficeIndirect(ctx, { field, excess } = {}) {
    if (excess) return null;
    return pcHomeOfficeAmount(ctx, field);
  },

  pcHomeOfficeMortgage(ctx, { excess } = {}) {
    return derive.pcHomeOfficeIndirect(ctx, { field: "mortgage_interest", excess });
  },

  // First listed office gets 100%; extras (duplicate Add) get 0 so columns total 100.
  pcHomeOfficeAllocPct(ctx) {
    return ctx.domIndex === 0 ? 100 : 0;
  },

  pcHomeOfficeSqft(ctx, { part }) {
    const home = pcHomeOfficeRecord(ctx);
    if (part === "business") return home.business_use_area_sqft ?? home.square_footage_used_for_business ?? null;
    if (part === "total") return home.total_area_sqft ?? home.square_footage_of_home ?? null;
    return null;
  },

  // Schedule C "who owns this business" (temp_ts_flag). business_owner_or_signer._id
  // is primary._id or spouse._id (payload.json). Missing id → primary.
  // Schedule E ts_flag: property_owner PRIMARY / SPOUSE / BOTH (80e019c6).
  ownerFlagForPropertyOwner(ctx) {
    if (!hasSpouseOnReturn(ctx.profile)) return null;
    const raw = String(ctx.item?.property_owner ?? "").trim().toUpperCase();
    if (raw === "SPOUSE" || raw === "S") return "S";
    if (raw === "BOTH" || raw === "JOINT" || raw === "B") return "B";
    return "T";
  },

  // K-1 ts_flag ← owner PRIMARY / SPOUSE / BOTH (e0aab11e S-corp PRIMARY).
  ownerFlagForK1Owner(ctx) {
    if (!hasSpouseOnReturn(ctx.profile)) return null;
    const raw = String(ctx.item?.owner ?? "").trim().toUpperCase();
    if (raw === "SPOUSE" || raw === "S") return "S";
    if (raw === "BOTH" || raw === "JOINT" || raw === "B") return "B";
    return "T";
  },

  ownerFlagForPersonId(ctx, { path = "business_owner_or_signer" } = {}) {
    if (!hasSpouseOnReturn(ctx.profile)) return null;
    const person = getByPath(ctx.item, path);
    const id = person?._id;
    return resolveOwnerFlag(ctx.profile, id ? [{ _id: id }] : []);
  },

  // Basic Business Information is_diff_address: true → No (-2). Same-as-home
  // when is_work_and_home_same_address, or when home_business exists even if
  // that flag is false (joxia220).
  // PC Sch C dumps have no business street — use the home address unless one exists.
  pcBusinessAddressSameAsHome(ctx) {
    const street = ctx.item?.address?.street ?? ctx.item?.business_address?.street;
    return !street;
  },

  pcBusinessActivity(ctx) {
    const activity = String(ctx.item?.business_activity ?? "").trim();
    return activity || String(ctx.item?.business_name ?? "").trim() || null;
  },

  businessAddressSameAsHome(ctx) {
    if (getByPath(ctx.item, "is_work_and_home_same_address") === true) return true;
    const home = getByPath(ctx.item, "home_business");
    return home != null && typeof home === "object";
  },

  // Same ts_flag radio when April only exposes form_owner_first_name (no
  // recipients[] ids) — e.g. primary.government_payments.f1099g_forms
  // (joxia207: "Emily" → T). Case-insensitive match to primary/spouse
  // first names; defaults to primary when missing/unmatched.
  ownerFlagForFormOwnerName(ctx, { path = "form_owner_first_name" } = {}) {
    if (!hasSpouseOnReturn(ctx.profile)) return null;
    const raw = String(getByPath(ctx.item, path) ?? "").trim().toLowerCase();
    if (!raw) return "T";
    const primary = String(ctx.profile.primary?.basic_info?.name?.first_name ?? "")
      .trim()
      .toLowerCase();
    const spouse = String(ctx.profile.spouse?.basic_info?.name?.first_name ?? "")
      .trim()
      .toLowerCase();
    if (spouse && raw === spouse) return "S";
    if (primary && raw === primary) return "T";
    return "T";
  },

  // Same ownership question asked once at the investment-account level
  // (ctx.item is a "visit" — { issuer, kind, items } — from
  // groupInvestmentAccountVisits). Collapses to "Both" on any disagreement
  // across the visit's items rather than guessing.
  visitOwnerFlag(ctx) {
    const visit = ctx.item;
    const items = visit?.items ?? [];
    if (ctx.profile?._source === "proconnect") {
      const flags = new Set(items.map((item) => pcOwnerFlag(ctx.profile, item.owner)));
      if (flags.size === 0) return null;
      if (flags.size > 1 || flags.has("B")) return "B";
      return [...flags][0];
    }
    const addressingOf = (item) =>
      visit.kind === "stockSales" ? item.f1099b_info?.input_form_addressing_info : item.input_form_addressing_info;
    const flags = new Set(items.map((item) => resolveOwnerFlag(ctx.profile, addressingOf(item)?.recipients)));
    if (flags.size === 0) return null;
    if (flags.size > 1 || flags.has("B")) return flags.has(null) ? null : "B";
    return [...flags][0];
  },

  // Type of 1099: PC forms have no input_form_type leaf.
  pc1099NecMiscType(ctx) {
    const item = ctx.item ?? {};
    if (item.nonemployee_compensation_amt != null || item.box1_nonemployee_compensation != null) {
      return "FORM_1099NEC";
    }
    return "FORM_1099MISC";
  },

  // 1098-E amount entry: label is "interest <FirstName> paid". Pick
  // primary/spouse.student_loans.f1098e_form.student_loan_interest_paid from
  // the name in the DOM label. 0 is a real value (must type it — blank
  // blocks Save). 9496152f: Marc 0, spouse 2668.08.
  studentLoanInterestForLabeledPerson(ctx) {
    const label = String(ctx.domLabel ?? "").toLowerCase();
    const primaryName = String(ctx.profile.primary?.basic_info?.name?.first_name ?? "")
      .trim()
      .toLowerCase();
    const spouseName = String(ctx.profile.spouse?.basic_info?.name?.first_name ?? "")
      .trim()
      .toLowerCase();
    const primaryAmt = getByPath(ctx.profile, "primary.student_loans.f1098e_form.student_loan_interest_paid");
    const spouseAmt = getByPath(ctx.profile, "spouse.student_loans.f1098e_form.student_loan_interest_paid");
    if (spouseName && label.includes(spouseName)) return spouseAmt ?? 0;
    if (primaryName && label.includes(primaryName)) return primaryAmt ?? 0;
    return primaryAmt ?? spouseAmt ?? 0;
  },

  // PC twin of studentLoanInterestForLabeledPerson: amounts come from the Adjustments
  // Taxpayer/Spouse columns, names from client.*.
  pcStudentLoanInterestForLabeledPerson(ctx) {
    const label = String(ctx.domLabel ?? "").toLowerCase();
    const name = (who) => String(ctx.profile.client?.[who]?.first_name ?? "").trim().toLowerCase();
    const amt = (who) => {
      const v = ctx.profile._keyed?.[`adjustments.education.education_related.total_qualified_student_loan_interest_paid__${who}`];
      const n = Number(String(v ?? "").replace(/[$,\s]/g, ""));
      return v == null || v === "" || !Number.isFinite(n) ? null : n;
    };
    if (name("spouse") && label.includes(name("spouse"))) return amt("spouse") ?? 0;
    if (name("taxpayer") && label.includes(name("taxpayer"))) return amt("taxpayer") ?? 0;
    return amt("taxpayer") ?? amt("spouse") ?? 0;
  },

  // W-2 intro (single/HOH/QSS): whether to say "yes, I have W-2s" at all —
  // derived from whether any jobs exist, not from a field value.
  w2IntroHasJobs(ctx) {
    if (ctx.profile?._source === "proconnect") return (ctx.profile.w2 ?? []).length > 0;
    return (ctx.profile.form_staging_data?.jobs ?? []).length > 0;
  },

  // Wash-sale Box 1g can't exceed the realized loss on the sale. April
  // sometimes reports a larger wash amount (seen live on test.low3:
  // wash 1697.42 vs loss cost-proceeds ≈ 1028.55) which FTUSA rejects with
  // a validation popup suggesting the loss figure. Clamp proactively.
  clampedWashSaleDisallowed(ctx) {
    const info = ctx.item?.f1099b_info ?? {};
    const wash = Number(info.wash_sale_loss_disallowed);
    if (!(wash > 0)) return null;
    const cost = Number(info.cost_or_other_basis) || 0;
    const proceeds = Number(info.proceeds) || 0;
    const loss = Math.max(0, cost - proceeds);
    const clamped = loss > 0 ? Math.min(wash, loss) : wash;
    // Floor to whole dollars — FTUSA's suggestion is often the truncated
    // loss (e.g. 1028.55 → 1028); rounding would bump some losses up a dollar.
    return Math.floor(clamped);
  },

  // 1099-INT Box 11/12/13 can't exceed the matching interest box (Box 1/3/8).
  // April sometimes has a larger premium (74eb9c84 PAYPAL: Box 11 500 > Box 1 200).
  clampedBondPremium(ctx, { premiumPath, incomePath }) {
    const item = ctx.item ?? {};
    const premiumRaw = getByPath(item, premiumPath);
    const premium = Number(premiumRaw);
    if (!(premium > 0)) return premiumRaw;
    const income = Number(getByPath(item, incomePath)) || 0;
    return Math.min(premium, income);
  },

  // Form 8949 adjustments on a 1099-B sale (f1099b_info.adjustments[{code,amt}]).
  // Non-null adjustments[] → is_adjustments Yes. Code B = "basis shown in
  // Box 1e is incorrect" → #is_temp_basis_adjustment_0 + #temp_corrected_basis.
  // RSU/ESPP sales: FTUSA already checks Yes + Box 1e-incorrect after
  // Employee Stock Yes — return undefined so we leave those and just Save.
  f1099bSaleIsRsuEspp(ctx) {
    if (ctx.item?.f1099b_info) return Boolean(ctx.item.f1099b_info.is_rsu_espp);
    const nested = ctx.item?.items;
    return Array.isArray(nested) && nested.some((s) => Boolean(s?.f1099b_info?.is_rsu_espp));
  },

  f1099bHasAnyAdjustment(ctx) {
    if (derive.f1099bSaleIsRsuEspp(ctx)) return undefined;
    return ctx.item?.f1099b_info?.adjustments != null;
  },

  f1099bHasAdjustmentCode(ctx, { code }) {
    if (derive.f1099bSaleIsRsuEspp(ctx)) return undefined;
    const want = String(code ?? "").toUpperCase();
    const adjs = ctx.item?.f1099b_info?.adjustments;
    if (!Array.isArray(adjs)) return false;
    return adjs.some((a) => String(a?.code ?? "").toUpperCase() === want);
  },

  f1099bAdjustmentAmt(ctx, { code }) {
    const want = String(code ?? "").toUpperCase();
    const adjs = ctx.item?.f1099b_info?.adjustments;
    if (!Array.isArray(adjs)) return null;
    const row = adjs.find((a) => String(a?.code ?? "").toUpperCase() === want);
    return row?.amt ?? null;
  },

  // FTUSA "Enter the correct basis amount". Prefer f1099b_info.adjusted_cost_basis
  // (01b6425c Morgan Stanley RSU: 211433.71). If missing, Box 1e + Form 8949
  // code-B amt (6cdd5836: 33340.2 + 11964.42 = 45304.62).
  f1099bCorrectedBasis(ctx, { code = "B" } = {}) {
    const info = ctx.item?.f1099b_info ?? ctx.item ?? {};
    const adjusted = Number(info.adjusted_cost_basis);
    if (Number.isFinite(adjusted)) return Math.round(adjusted * 100) / 100;
    const cost = Number(info.cost_or_other_basis);
    const adj = Number(derive.f1099bAdjustmentAmt(ctx, { code }));
    if (!Number.isFinite(cost) && !Number.isFinite(adj)) return null;
    const sum = (Number.isFinite(cost) ? cost : 0) + (Number.isFinite(adj) ? adj : 0);
    return Math.round(sum * 100) / 100;
  },

  // Employee Stock Yes/No ("Did this sale include employee stock?").
  // Appears between Investment Account Information and Entry Method while
  // ctx.item is still the stockSales *visit* ({ items: [sale,…] }), not the
  // sale — plain april `f1099b_info.is_rsu_espp` is undefined there → No.
  // On mid-return reattach, item is the profile root — fall back to any
  // investment_gain_loss row (6cdd5836 REGN is_rsu_espp true).
  isEmployeeStockRsuEspp(ctx) {
    if (ctx.item?.f1099b_info?.is_rsu_espp) return true;
    const nested = ctx.item?.items;
    if (Array.isArray(nested) && nested.some((s) => Boolean(s?.f1099b_info?.is_rsu_espp))) {
      return true;
    }
    const sales =
      ctx.profile?.form_staging_data?.capital_gain_loss?.capital_gain_loss_items?.investment_gain_loss ??
      [];
    return sales.some((s) => Boolean(s?.f1099b_info?.is_rsu_espp));
  },

  // Synthetic one-entry list when April only exposes a scalar (e.g. household
  // home_mortgage_interest_amt) instead of a per-form array. Returns [{}] so
  // runListLoop clicks Add once; entry screens keep resolving against profile.
  singletonWhenTruthy(ctx, { path, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    const v = getByPath(root, path);
    if (v == null || v === false || v === "") return [];
    if (typeof v === "number" && v === 0) return [];
    return [{}];
  },

  // Form 1095-A PTC forms live under primary|spouse.ptc_premium_tax_credit
  // (not form_staging_data). Concatenate both so MFJ with spouse-only forms
  // still enters. Fixtures today only populate primary (payload.json / low3 /
  // form1095.json).
  // "FIRST LAST" of the current loop item, for selects whose options are person names.
  itemFullName(ctx) {
    const n = ctx.item?.basic_info?.name ?? {};
    return [n.first_name, n.last_name].filter(Boolean).join(" ").toUpperCase() || null;
  },

  // AL School Transfer (AATC) credit: dependents who moved out of a failing school.
  alTransferStudents(ctx) {
    return (ctx.profile?.related_parties ?? []).filter((p) => p?.dependent_info?.localities?.state_al?.is_attended);
  },

  // sch_oc.credits[*].credit_type is itself an array of selected credit codes.
  alSchOcHasCredit(ctx, { type }) {
    const credits = ctx.profile?.primary?.other_state_adjustments_or_info?.state_al?.sch_oc?.credits ?? [];
    return credits.some((c) => [].concat(c?.credit_type ?? []).includes(type));
  },

  // A fixed code (e.g. K-1 box 14 code A) only when its amount exists; null leaves the select alone.
  constantIfPresent(ctx, { path, value, scope = "item" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    const v = getByPath(root, path);
    return v == null || v === "" ? null : value;
  },

  // Partnership K-1 Box 18 rows. April stores code A twice: partnership.tax_exempt_inc_nondeduct_expenses_amt
  // and scorp.shareholder_basis[] (A–C, shared with S-corp Box 16) — both are real entries.
  partnershipBox18Rows(ctx) {
    const rows = [];
    const amt = getByPath(ctx.item, "partnership.tax_exempt_inc_nondeduct_expenses_amt");
    if (Number(amt)) rows.push({ code: "A", amt });
    for (const r of getByPath(ctx.item, "scorp.shareholder_basis") ?? []) {
      const m = String(r?.code ?? "").match(/^CODE_([ABC])$/i);
      if (m && Number(r?.amt)) rows.push({ code: m[1].toUpperCase(), amt: r.amt });
    }
    return rows;
  },

  // Partnership K-1 Box 20 rows. Of the CODE_Z_* items only CODE_Z_QBI goes in Box 20;
  // the other Z items (W-2 wages, UBIA, …) are entered on a later QBI screen.
  partnershipBox20Rows(ctx) {
    return (getByPath(ctx.item, "other_information") ?? []).filter((r) => {
      if (r?.amt == null || r.amt === "") return false;
      const code = String(r.code ?? "").toUpperCase();
      return !code.startsWith("CODE_Z_") || code === "CODE_Z_QBI";
    });
  },

  // K-1 material participation: Yes only when participation_type is ACTIVE and
  // is_material_participation is true (PASSIVE + true still answers No).
  k1MaterialParticipation(ctx) {
    return String(ctx.item?.participation_type ?? "").toUpperCase() === "ACTIVE" && ctx.item?.is_material_participation === true;
  },

  // MI use tax splits purchases at $1,000; each state_use_tax.purchases[] row is
  // banded by its own value_of_use_tax_items.
  useTaxPurchasesInBand(ctx, { band }) {
    return ["primary", "spouse"]
      .flatMap((who) => getByPath(ctx.profile, `${who}.state_use_tax.purchases`) ?? [])
      .map((r) => Number(r?.value_of_use_tax_items))
      .filter((v) => v > 0 && (band === "over" ? v >= 1000 : v < 1000));
  },

  hasUseTaxPurchaseInBand(ctx, args) {
    return derive.useTaxPurchasesInBand(ctx, args).length > 0;
  },

  useTaxPurchaseSumInBand(ctx, args) {
    const vals = derive.useTaxPurchasesInBand(ctx, args);
    return vals.length ? vals.reduce((a, v) => a + v, 0) : null;
  },

  // Per-1099-R rows with FTUSA-internal id suffixes (mi_public_private183634):
  // the Nth matching input on the page is the Nth f1099r_forms entry.
  f1099rFieldAtDomIndex(ctx, { path }) {
    if (!Number.isInteger(ctx.domIndex) || ctx.domIndex < 0) return null;
    const form = getByPath(ctx.profile, "form_staging_data.retirement.f1099r_forms")?.[ctx.domIndex];
    return form ? getByPath(form, path) : null;
  },

  constantIfAnyPositive(ctx, { paths, value }) {
    return paths.some((p) => Number(getByPath(ctx.profile, p)) > 0) ? value : null;
  },

  // "How much of this was paid to <state>": only attributable when that state is the sole nexus.
  amountIfSoleNexus(ctx, { path, state }) {
    const nexus = ctx.profile?.household?.state_nexus ?? [];
    return nexus.length === 1 && nexus[0] === state ? getByPath(ctx.profile, path) : null;
  },

  valueIn(ctx, { path, values, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    return values.includes(getByPath(root, path));
  },

  // IL K-12 Education Expense Credit: dependents with out-of-pocket grade-school expenses.
  ilEducationStudents(ctx) {
    return (ctx.profile?.related_parties ?? []).filter(
      (p) => p?.dependent_info?.localities?.state_il?.dependent_grade_school_education?.is_paid_grade_school_expenses
    );
  },

  // FTUSA dependent selects read "CHANCE X DOE" with the last name anonymized; first name +
  // middle initial substring-matches the option.
  itemFirstAndMiddleInitial(ctx) {
    const n = ctx.item?.basic_info?.name ?? {};
    return [n.first_name, n.middle_name?.[0]].filter(Boolean).join(" ").toUpperCase() || null;
  },

  // Per-row inputs with FTUSA-internal id suffixes (f_name44881): row = position (domIndex).
  arrayItemAtDomIndex(ctx, { arrayPath, itemPath }) {
    const row = getByPath(ctx.profile, arrayPath)?.[ctx.domIndex ?? 0];
    const v = row == null ? null : getByPath(row, itemPath);
    return v == null || v === "" ? null : v;
  },

  // NE "Other subtractions" rows (description_N select + amt_N), built from April data:
  // 12 = Civil Service Retirement annuities (1099-R pension_type FEDERAL), 15 = National Guard pay.
  neSubtractionRow(ctx, { index, key }) {
    const p = ctx.profile ?? {};
    const csrs = (p.form_staging_data?.retirement?.f1099r_forms ?? [])
      .filter((r) => r?.localities?.all_states?.pension_type === "FEDERAL")
      .reduce((s, r) => s + (Number(r.taxable_amount) || 0), 0);
    const guard = ["primary", "spouse"].reduce((s, who) =>
      s + (Number(p[who]?.other_state_adjustments_or_info?.all_states?.national_guard_reserves_pay_amt) || 0), 0);
    const rows = [["12", csrs], ["15", guard]].filter(([, amt]) => amt > 0);
    const row = rows[index];
    if (!row) return null;
    return key === "code" ? row[0] : row[1];
  },

  // NE Property Tax Incentive Act credit: one entry when the filer opted in (property_tax_paid is a single object).
  nePropertyTaxItems(ctx) {
    const ne = ctx.profile?.primary?.other_state_adjustments_or_info?.state_ne;
    return ne?.is_property_tax_paid && ne.property_tax_paid ? [ne.property_tax_paid] : [];
  },

  // First item of a list with a positive amount at itemPath, then read `field` from it.
  firstItemWithPositive(ctx, { arrayPath, itemPath, field }) {
    const hit = (getByPath(ctx.profile, arrayPath) ?? []).find((x) => Number(getByPath(x, itemPath)) > 0);
    const v = hit ? getByPath(hit, field) : null;
    return v == null || v === "" ? null : v;
  },

  // minuend − subtrahend (profile paths); null unless the result is positive.
  differenceAtPaths(ctx, { minuend, subtrahend }) {
    const a = Number(getByPath(ctx.profile, minuend));
    if (!Number.isFinite(a)) return null;
    const d = a - (Number(getByPath(ctx.profile, subtrahend)) || 0);
    return d > 0 ? d : null;
  },

  // MO Pension Adjustments: split each owner's taxable 1099-R income by
  // localities.all_states.pension_type (government plans = public; IRAs/unknown = private).
  moPensionSplit(ctx, { owner, key }) {
    const PUBLIC = new Set(["PUBLIC", "QUALIFIED_PUBLIC", "FEDERAL", "MILITARY", "STATE_TEACHERS", "LOCAL_FIRE_POLICE",
      "PUBLIC_SAFETY", "CONTRIBUTORY_OTHER_STATE", "FIRST_RESPONDER_JOB_RELATED_INJURIES", "SURVIVORSHIP_BENEFITS"]);
    const profile = ctx.profile ?? {};
    let pub = 0, priv = 0;
    for (const r of profile.form_staging_data?.retirement?.f1099r_forms ?? []) {
      const who = resolveOwnerFlag(profile, r?.input_form_addressing_info?.recipients) ?? "T";
      if ((who === "B" ? "T" : who) !== owner) continue;
      const amt = Number(r?.taxable_amount) || 0;
      if (amt <= 0) continue;
      const type = r?.localities?.all_states?.pension_type;
      if (!r?.is_ira_sep_simple && PUBLIC.has(type)) pub += amt; else priv += amt;
    }
    if (key === "public") return pub > 0 ? pub : null;
    if (key === "private") return priv > 0 ? priv : null;
    if (!pub && !priv) return null;
    return pub && priv ? "B" : pub ? "U" : "P";
  },

  // MS taxes early retirement distributions (box 7 code 1/2/J); owner T = primary (also when no spouse).
  msEarlyDistributionAmount(ctx, { owner }) {
    const profile = ctx.profile ?? {};
    const forms = (profile.form_staging_data?.retirement?.f1099r_forms ?? []).filter((r) =>
      (r?.distribution_codes ?? []).some((c) => ["ONE", "TWO", "J"].includes(c)) &&
      (resolveOwnerFlag(profile, r?.input_form_addressing_info?.recipients) ?? "T") === owner);
    const total = forms.reduce((s, r) => s + (Number(r.taxable_amount) || 0), 0);
    return total > 0 ? total : null;
  },

  // W-2G winnings from outside MS (state_input_form_info, else issuer address) per owner.
  msNonMsGamblingWinnings(ctx, { owner }) {
    const profile = ctx.profile ?? {};
    const total = derive.reportedW2gForms(ctx)
      .filter((f) => (resolveOwnerFlag(profile, f?.input_form_addressing_info?.recipients) ?? "T") === owner)
      .filter((f) => (f?.state_input_form_info?.[0]?.state ?? f?.input_form_addressing_info?.issuer?.address?.state) !== "MS")
      .reduce((s, f) => s + (Number(f.reportable_winnings) || 0), 0);
    return total > 0 ? total : null;
  },

  // "Federal ID Numbers Sent to <state>": one EIN box per payer, labeled with the payer name.
  payerTinByLabel(ctx) {
    const label = String(ctx.domLabel ?? "").replace(/\(\d{2}-\d{7}\)/g, "").replace(/\s+/g, " ").trim().toUpperCase();
    if (!label) return null;
    const p = ctx.profile ?? {};
    const fsd = p.form_staging_data ?? {};
    const forms = [
      ...(fsd.interest_income?.f1099int_forms ?? []), ...(fsd.interest_income?.f1099oid_forms ?? []),
      ...(fsd.dividend_income?.f1099div_forms ?? []), ...(fsd.f1099misc_forms ?? []), ...(fsd.f1099nec_forms ?? []),
      ...(fsd.retirement?.f1099r_forms ?? []), ...(fsd.gambling_income?.w2g_forms ?? []),
      ...(p.primary?.government_payments?.f1099g_forms ?? []), ...(p.spouse?.government_payments?.f1099g_forms ?? []),
    ];
    const hit = forms.find((f) => String(f?.input_form_addressing_info?.issuer?.name ?? "").replace(/\s+/g, " ").trim().toUpperCase() === label);
    return hit?.input_form_addressing_info?.issuer?.tin_tax_identification_number ?? null;
  },

  // Sch M1NC rows are a list keyed by item_type (VALUE_1 postsecondary, VALUE_11 rural loan interest, …).
  mnNonconformityAmount(ctx, { itemType }) {
    const rows = (ctx.profile?.primary?.other_state_adjustments_or_info?.state_mn?.non_conformity ?? [])
      .filter((r) => r?.item_type === itemType && Number.isFinite(Number(r.amount)));
    return rows.length ? rows.reduce((s, r) => s + Number(r.amount), 0) : null;
  },

  mnEducationStudents(ctx) {
    return (ctx.profile?.related_parties ?? []).filter(
      (p) => p?.dependent_info?.localities?.state_mn?.dependent_k12_education?.is_paid_k12_expenses
    );
  },

  mnRenterCertificates(ctx) {
    return ctx.profile?.primary?.residency_info?.localities?.state_mn?.renter_info ?? [];
  },

  laEducationStudents(ctx) {
    return (ctx.profile?.related_parties ?? []).filter(
      (p) => p?.dependent_info?.localities?.state_la?.dependent_grade_school_education?.is_paid_grade_school_expenses
    );
  },

  // LA Retirement Subtractions: per-type 1099-R rows (localities.state_la.benefit_type).
  laRetirementForms(ctx, { type }) {
    return (ctx.profile?.form_staging_data?.retirement?.f1099r_forms ?? []).filter(
      (r) => r?.localities?.state_la?.benefit_type === type && Number(r.localities.state_la.benefit_amount) > 0
    );
  },

  laHasRetirementType(ctx, { type }) {
    return derive.laRetirementForms(ctx, { type }).length > 0;
  },

  // Follow-up screen ids (amount_399…) are row ids FTUSA allocates per checked box, so map by
  // position (domIndex) over the checked types, in FTUSA's fixed section order.
  laRetirementByPosition(ctx, { key, types }) {
    const order = types ?? ["LA_STATE_EMPLOYEE", "LA_STATE_TEACHERS", "FEDERAL", "OTHER"];
    const present = order.filter((type) => derive.laHasRetirementType(ctx, { type }));
    const type = present[ctx.domIndex ?? 0];
    if (!type) return null;
    const forms = derive.laRetirementForms(ctx, { type });
    if (key === "amount") return forms.reduce((s, r) => s + Number(r.localities.state_la.benefit_amount), 0);
    if (key === "date") {
      const d = forms.find((r) => r.localities.state_la.date_retired)?.localities.state_la.date_retired;
      return d ? transforms.isoDateToUsDate(d) : null;
    }
    if (key === "payer") return forms[0]?.input_form_addressing_info?.issuer?.name ?? null;
    return null;
  },

  // LA credits are split over two FTUSA screens by code (100-190 vs 2xx-5xx); row `index`
  // among the April credits whose code is offered on this screen.
  laNonrefundableCredit(ctx, { codes, index, key }) {
    const allowed = new Set((codes ?? []).map(String));
    const rows = (ctx.profile?.primary?.other_deductions_and_credits?.localities?.state_la?.non_refundable_credits ?? [])
      .filter((r) => allowed.has(String(r?.credit_code ?? "")));
    const v = rows[index]?.[key];
    return v == null || v === "" ? null : v;
  },

  // Idaho Elderly/Disabled Home rows (_0.._2): dependents flagged aged or developmentally disabled.
  idahoHomeMember(ctx, { index, key }) {
    const RELS = new Set(["SON", "DAUGHTER", "STEPCHILD", "FOSTER CHILD", "GRANDCHILD", "GRANDPARENT", "PARENT", "BROTHER", "HALF BROTHER", "STEPBROTHER", "SISTER", "HALF SISTER", "STEPSISTER", "UNCLE", "AUNT", "NEPHEW", "NIECE"]);
    const id = (p) => p?.basic_info?.disability?.localities?.state_id;
    const rows = (ctx.profile?.related_parties ?? []).filter((p) => id(p)?.is_maintained_home_aged_family_member || id(p)?.is_maintained_home_dev_disabled);
    const p = rows[index];
    if (!p) return null;
    const rel = String(p.relationship_to_filer ?? "").replace(/_/g, " ").toUpperCase();
    const months = Number(id(p)?.months_home_maintained);
    return {
      first_name: p.basic_info?.name?.first_name,
      last_name: p.basic_info?.name?.last_name,
      birth_date: p.basic_info?.age?.birth_date,
      ssn: p.identification?.ssn_social_security_number,
      relationship: RELS.has(rel) ? rel : "OTHER",
      is_disabled: id(p)?.is_maintained_home_dev_disabled ? "Y" : "N",
      months: Number.isFinite(months) ? String(Math.min(12, Math.max(0, months))).padStart(2, "0") : null,
    }[key] ?? null;
  },

  // GA IND-CR caregiving: one row per person April flags (dependents, spouse, primary "for yourself").
  gaCaregivingFamilyMembers(ctx) {
    const care = (person) => person?.other_state_adjustments_or_info?.state_ga?.ind_cr_credits?.caregiving_credit;
    const row = (person, relationship) => {
      const name = person?.basic_info?.name ?? {};
      const birth = person?.basic_info?.age?.birth_date;
      const age = birth ? 2025 - Number(birth.slice(0, 4)) : null;
      return {
        first_name: name.first_name,
        middle_initial: name.middle_name ? name.middle_name[0] : null,
        last_name: name.last_name,
        ssn: person?.identification?.ssn_social_security_number,
        relationship,
        is_age_62_or_older: age != null ? age >= 62 : null,
        is_disabled: Boolean(person?.basic_info?.disability?.is_disabled),
        disability_date: care(person)?.date_of_disability ?? person?.basic_info?.disability?.localities?.state_ga?.disability_date,
        expenses_amt: care(person)?.qualifying_expenses_paid_amount,
      };
    };
    const titleCase = (v) => String(v ?? "").toLowerCase().replace(/(^|_)(\w)/g, (_, sep, c) => (sep ? " " : "") + c.toUpperCase());
    const { primary, spouse, related_parties = [] } = ctx.profile ?? {};
    return [
      ...related_parties.filter((p) => care(p)?.is_qualifying_person).map((p) => row(p, titleCase(p.relationship_to_filer))),
      ...(care(spouse)?.is_qualifying_person ? [row(spouse, "Spouse")] : []),
      ...(care(primary)?.is_qualifying_person ? [row(primary, "Self")] : []),
    ];
  },

  f1095aForms(ctx) {
    return [
      ...(ctx.profile?.primary?.ptc_premium_tax_credit?.f1095a_forms ?? []),
      ...(ctx.profile?.spouse?.ptc_premium_tax_credit?.f1095a_forms ?? []),
    ];
  },

  // Form 1099-G unemployment forms live under
  // primary|spouse.government_payments.f1099g_forms (not form_staging_data).
  // Only when sections_used.is_unemployment_selected — the same array also
  // holds state-tax-refund 1099-Gs (tax_refund_year set; no unemployment
  // compensation). Filter those out so the unemployment list/hub never
  // treats a refund stub as an unemployment form (payload.json).
  f1099gForms(ctx) {
    return [...derive.f1099gFormsPrimary(ctx), ...derive.f1099gFormsSpouse(ctx)];
  },
  f1099gFormsPrimary(ctx) {
    if (!ctx.profile?.primary?.life_events?.sections_used?.is_unemployment_selected) {
      return [];
    }
    return (ctx.profile?.primary?.government_payments?.f1099g_forms ?? []).filter(
      (f) => f != null && f.unemployment_compensation != null
    );
  },
  f1099gFormsSpouse(ctx) {
    if (!ctx.profile?.primary?.life_events?.sections_used?.is_unemployment_selected) {
      return [];
    }
    return (ctx.profile?.spouse?.government_payments?.f1099g_forms ?? []).filter(
      (f) => f != null && f.unemployment_compensation != null
    );
  },

  // Your Income → Unemployment Compensation hub gate.
  hasUnemploymentIncome(ctx) {
    return Boolean(ctx.profile?.primary?.life_events?.sections_used?.is_unemployment_selected);
  },

  // State/local tax refund 1099-Gs (tax_refund_year set) — distinct from
  // unemployment 1099-Gs. If April only has prior_year_taxable_refund_amt
  // with no form stub, synthesize one item so the list still clicks Add.
  // Attach the household refund amount onto each item so the entry screen
  // can resolve refund_amt from ctx.item (joxia210: form stub has only
  // tax_refund_year; amount lives on government_payments).
  stateRefund1099gForms(ctx) {
    const amtPrimary = ctx.profile?.primary?.government_payments?.prior_year_taxable_refund_amt;
    const amtSpouse = ctx.profile?.spouse?.government_payments?.prior_year_taxable_refund_amt;
    const from = (who, amt) =>
      (ctx.profile?.[who]?.government_payments?.f1099g_forms ?? [])
        .filter((f) => f != null && f.tax_refund_year != null)
        .map((f) => ({
          ...f,
          prior_year_taxable_refund_amt: f.prior_year_taxable_refund_amt ?? amt,
        }));
    const forms = [...from("primary", amtPrimary), ...from("spouse", amtSpouse)];
    if (forms.length > 0) return forms;
    const amt = amtPrimary ?? amtSpouse;
    if (amt != null && Number(amt) > 0) {
      return [{ tax_refund_year: 2024, prior_year_taxable_refund_amt: Number(amt) }];
    }
    return [];
  },

  hasStateTaxRefund(ctx) {
    return derive.stateRefund1099gForms(ctx).length > 0;
  },

  // State or Local Tax Refund unlabeled year input — prefer ctx.item, else
  // first queued refund form (mid-screen restart with profile scope).
  stateRefundTaxYear(ctx) {
    if (ctx.item?.tax_refund_year != null) return ctx.item.tax_refund_year;
    return derive.stateRefund1099gForms(ctx)[0]?.tax_refund_year ?? 2024;
  },

  // Same for amount when item wasn't enriched (stuck scope only had year).
  stateRefundAmount(ctx) {
    if (ctx.item?.prior_year_taxable_refund_amt != null) {
      return ctx.item.prior_year_taxable_refund_amt;
    }
    return (
      ctx.profile?.primary?.government_payments?.prior_year_taxable_refund_amt ??
      ctx.profile?.spouse?.government_payments?.prior_year_taxable_refund_amt ??
      derive.stateRefund1099gForms(ctx)[0]?.prior_year_taxable_refund_amt ??
      null
    );
  },

  // Child Care Dependent Information: FTUSA shows one currency input per
  // dependent whose label is "FIRST M LAST" (e.g. "RAELYNN E ANSTEAD"). Ids
  // are dynamic (qp_exp_amtNNNN); match label → related_parties, then look up
  // form_staging_data.cdcc_child_dependent_care_credit[].dependent_care_qualified_expenses
  // by dependent_object_id. When related_parties lack _id (joxia207), fall
  // back to the same index in the staging array. No staging row → null.
  cdccQualifiedExpensesForLabeledDependent(ctx) {
    const label = normalizePersonName(ctx.domLabel);
    if (!label) return null;
    const parties = ctx.profile?.related_parties ?? [];
    const partyIndex = parties.findIndex(
      (p) => normalizePersonName(formatAprilPersonName(p?.basic_info?.name)) === label
    );
    if (partyIndex < 0) return null;
    const party = parties[partyIndex];
    const rows = ctx.profile?.form_staging_data?.cdcc_child_dependent_care_credit ?? [];
    let row = party?._id ? rows.find((r) => r?.dependent_object_id === party._id) : null;
    if (row) {
      const amt = row.dependent_care_qualified_expenses;
      return amt == null || amt === "" ? null : amt;
    }
    // Anonymized payloads drop related_parties._id, so dependent_object_id can't be matched;
    // April's Form 2441 QualifyingPersonGrp says who the expenses belong to (SSN, then first name).
    const persons = xmlBlocks(ctx.runDir, "federal.xml", "QualifyingPersonGrp");
    if (persons.length) {
      const ssn = String(party?.identification?.ssn_social_security_number ?? "").replace(/\D/g, "");
      const first = String(party?.basic_info?.name?.first_name ?? "").toLowerCase();
      const hit =
        persons.find((b) => ssn && xmlChildText(b, "QualifyingPersonSSN") === ssn) ??
        persons.find((b) => (xmlChildText(b, "PersonFirstNm") ?? "").toLowerCase() === first);
      const amt = hit ? Number(xmlChildText(hit, "QualifiedCareExpensesPaidAmt")) : null;
      return Number.isFinite(amt) && amt > 0 ? amt : null;
    }
    if (partyIndex < rows.length) row = rows[partyIndex];
    const amt = row?.dependent_care_qualified_expenses;
    return amt == null || amt === "" ? null : amt;
  },

  // MFS Child Care #is_mfs_cc_lived: a dependent with child care expenses lived with
  // the filer > 6 months. Anonymized payloads drop related_parties._id → any dependent.
  cdccChildLivedOverHalfYear(ctx) {
    const parties = ctx.profile?.related_parties ?? [];
    const careIds = new Set(
      (ctx.profile?.form_staging_data?.cdcc_child_dependent_care_credit ?? []).map((r) => r?.dependent_object_id)
    );
    const matched = parties.filter((p) => p?._id && careIds.has(p._id));
    return (matched.length ? matched : parties).some(
      (p) => Number(p?.dependent_info?.qualifiers?.number_months_living_with_taxpayer) > 6
    );
  },

  // College tuition Yes/No — path present on any 1098-T, not student_status
  // (both NONE here) and not is_educational_expenses_selected alone.
  hasQualifiedEducationExpenseAmount(ctx) {
    return rowsWithQualifiedEducationExpense(ctx.profile ?? {}).length > 0;
  },

  // MA Deductions #qualifying_tuition: Box 1 summed across every 1098-T.
  totalQualifiedEducationExpense(ctx) {
    const total = educationalExpenseRows(ctx.profile ?? {})
      .flatMap((row) => row.f1098t_forms ?? [])
      .reduce((sum, form) => sum + (Number(form?.payment_qualified_education_expense_amount) || 0), 0);
    return total > 0 ? total : null;
  },

  // College or School Information #is_1098t — Yes when f1098t_forms is
  // non-empty and payment_qualified_education_expense_amount has a value,
  // even if is_received_f1098t is false (b206aa5f: 1657.53 / false).
  has1098tFormWithQualifiedExpense(ctx) {
    if (ctx.profile?._source === "proconnect") {
      const row = ctx.item?.qualified_tuition_and_fees != null ? ctx.item : null;
      if (row) return Number(row.qualified_tuition_and_fees) > 0;
      return (ctx.profile.f1098t ?? []).some((t) => Number(t.qualified_tuition_and_fees) > 0);
    }
    const forms = ctx.item?.f1098t_forms ?? [];
    if (forms.length === 0) return false;
    return forms.some((form) => form?.payment_qualified_education_expense_amount != null);
  },

  pcAocClaimedAlready(ctx) {
    const n = ctx.item?.prior_years_aoc_claimed ?? ctx.profile?.f1098t?.[0]?.prior_years_aoc_claimed;
    return Number(n) >= 4;
  },

  hasAzOtherExemptions(ctx) {
    return (ctx.profile?.related_parties ?? []).some((p) =>
      (p?.dependent_info?.localities?.state_az?.exemptions ?? []).some(
        (e) => e?.is_c1_qualified || e?.is_c2_qualified || e?.is_required_help_daily_activities
      )
    );
  },

  // Choose Students: check the person whose student._id matches a 1098-T
  // that has payment_qualified_education_expense_amount. Missing amount →
  // no college expense (leave unchecked). No student._id → FULL_TIME /
  // HALF_TIME / months, else the taxpayer.
  collegeExpenseCheckboxForLabeledPerson(ctx) {
    const label = ctx.domLabel;
    if (!label) return false;
    const profile = ctx.profile ?? {};
    if (profile._source === "proconnect") {
      const t = (profile.f1098t ?? []).find((row) => Number(row.qualified_tuition_and_fees) > 0);
      if (!t) return false;
      const first = t.student_first_name || profile.client?.taxpayer?.first_name;
      const last = t.student_last_name || profile.client?.taxpayer?.last_name;
      return personNameMatchesLabel(label, { first_name: first, last_name: last });
    }
    const people = [
      {
        id: profile.primary?._id,
        name: profile.primary?.basic_info?.name,
        studentStatus: profile.primary?.basic_info?.education?.student_status,
        months: profile.primary?.basic_info?.education?.number_months_student,
        isPrimary: true,
      },
      {
        id: profile.spouse?._id,
        name: profile.spouse?.basic_info?.name,
        studentStatus: profile.spouse?.basic_info?.education?.student_status,
        months: profile.spouse?.basic_info?.education?.number_months_student,
        isPrimary: false,
      },
      ...(profile.related_parties ?? []).map((p) => ({
        id: p?._id,
        name: p?.basic_info?.name,
        studentStatus: p?.basic_info?.education?.student_status,
        months: p?.basic_info?.education?.number_months_student,
        isPrimary: false,
      })),
    ];
    const person = people.find((p) => personNameMatchesLabel(label, p.name));
    if (!person) return false;
    const withAmount = rowsWithQualifiedEducationExpense(profile);
    if (withAmount.length === 0) return false;
    if (person.id && withAmount.some((row) => row?.student?._id === person.id)) return true;
    const unlabeled = withAmount.some((row) => !row?.student?._id);
    if (!unlabeled) return false;
    // Only full-time students; the taxpayer is the fallback only when nobody is full-time (b206aa5f).
    if (person.studentStatus === "FULL_TIME") return true;
    return person.isPrimary && !people.some((p) => p.studentStatus === "FULL_TIME");
  },

  // Box 14 items have no fixed shape across employers/payroll providers —
  // the same withholding shows up as "SDI", "CA SDI", "State Disability
  // Ins.", etc. Per instructions: match by substring, case-insensitive,
  // not exact equality, so any of those spellings still resolves as SDI.
  // Used for both the "did this W-2 have any [SDI/VPDI]" gating radio and
  // for pulling the actual withheld amount — see "SDI / SUI Information
  // from W-2" in mapping/fields.json.
  hasBox14Keyword(ctx, { keyword }) {
    const items = ctx.item.w2_info?.box14_info ?? [];
    return items.some((row) => matchesBox14Keyword(row.description, keyword));
  },
  // For a shared gating question covering more than one distinct category
  // (e.g. "SDI / SUI Information from W-2" asks one Yes/No that gates both
  // the SDI amount AND the separate VPDI amount field) — SDI and VPDI are
  // NOT the same thing and are matched/typed independently everywhere else
  // (see box14AmountByKeyword below), but if the shared gate only checked
  // for "SDI", a W-2 with ONLY a VPDI entry would resolve the gate to No,
  // hiding (and therefore never filling) the VPDI amount field.
  hasAnyBox14Keyword(ctx, { keywords }) {
    const items = ctx.item.w2_info?.box14_info ?? [];
    return items.some((row) => keywords.some((keyword) => matchesBox14Keyword(row.description, keyword)));
  },
  box14AmountByKeyword(ctx, { keyword }) {
    const items = ctx.item.w2_info?.box14_info ?? [];
    const match = items.find((row) => matchesBox14Keyword(row.description, keyword));
    return match?.amount;
  },

  // Which state's disability insurance program this actually is — confirmed
  // live this is NOT always the employer's own mailing-address state (a
  // "CASDI" entry showed up on a W-2 whose employer address was in GA,
  // presumably a remote employee for a CA-based company; selecting "GA" as
  // the SDI state would be wrong, and very likely isn't even a valid
  // option since GA has no SDI program at all). Prefers a 2-letter state
  // code embedded directly in the matching Box 14 description itself
  // ("CASDI" -> CA, "CA VPDI" -> CA, with or without a space) over the
  // employer's address, falling back to the employer's state only when the
  // description has no such prefix (a bare "SDI"/"VPDI" with no state
  // named).
  stateForBox14Keyword(ctx, { keywords, fallbackPath, fallbackScope = "profile" }) {
    const items = ctx.item.w2_info?.box14_info ?? [];
    const match = items.find((row) => keywords.some((keyword) => matchesBox14Keyword(row.description, keyword)));
    const prefixed = match?.description?.match(/^([A-Za-z]{2})\s?(?:SDI|VPDI)/i);
    if (prefixed) return prefixed[1].toUpperCase();
    if (!fallbackPath) return undefined;
    // SDI/VPDI is about where the taxpayer lives/works, never the
    // employer's own mailing address — confirmed live (a "CASDI" entry on
    // a W-2 from a GA-addressed employer, presumably a remote employee for
    // a CA company): the employer's state is irrelevant here. Defaults to
    // the taxpayer's own residency state (fallbackScope: "profile") when
    // the description has no embedded state code to go by at all.
    return getByPath(fallbackScope === "profile" ? ctx.profile : ctx.item, fallbackPath);
  },

  // "Did you have any digital asset income?" (Cryptocurrency screen) — not
  // owner-specific in the DOM (a single Yes/No, no ts_flag captured), so
  // checked across both primary and spouse: a value on EITHER resolves to
  // Yes. Same 0/null => No convention used elsewhere in this file (Tips
  // and Overtime) — a zero amount is treated the same as no income, not
  // "leave unanswered."
  anyPositiveAmount(ctx, { paths, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    return paths.some((path) => !isScheduleCExpenseGatedOff(root, path) && (getByPath(root, path) ?? 0) > 0);
  },

  sumProfileAmounts(ctx, { paths, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    const nums = (paths ?? [])
      .map((path) => Number(getByPath(root, path)))
      .filter((n) => Number.isFinite(n) && n !== 0);
    return nums.length ? nums.reduce((a, n) => a + n, 0) : null;
  },

  // Boolean OR across several payload flags — e.g. the Homeowner deduction
  // tile applies if EITHER mortgage expenses OR real-estate/personal-
  // property taxes were selected (real estate taxes also separately gates
  // the Taxes Paid tile — one April flag can back more than one FTUSA tile).
  anyTrue(ctx, { paths, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    return paths.some((path) => Boolean(getByPath(root, path)));
  },

  // Sum itemPath across every item of one or more profile arrays; null when nothing numeric.
  sumItemField(ctx, { arrayPaths, itemPath }) {
    const nums = (arrayPaths ?? [])
      .flatMap((a) => gatedProfileArray(ctx.profile, a) ?? [])
      .map((it) => getByPath(it, itemPath))
      .filter((v) => v != null && v !== "" && Number.isFinite(Number(v)));
    return nums.length ? nums.reduce((a, v) => a + Number(v), 0) : null;
  },

  // Living apart now: didn't live together at year end (or at all). Unknown → null keeps FTUSA's default.
  livingApartFromSpouse(ctx) {
    const lws = getByPath(ctx.profile, "primary.basic_info.filing_status.determination_of_filing_status.living_with_spouse") ?? {};
    if (lws.is_last_day_of_year === false || lws.is_any_part_of_year === false) return true;
    if (lws.is_last_day_of_year === true) return false;
    return null;
  },

  // W-2Gs come from the forms array. Do not honor is_gambling_income=false
  // (b44938e3: flag false + FanDuel W-2Gs that still belong on the return).
  // Still drop the non-filing spouse's W-2Gs on MFS (a5a9c059).
  reportedW2gForms(ctx) {
    const profile = ctx.profile ?? {};
    const forms = profile.form_staging_data?.gambling_income?.w2g_forms ?? [];
    const spouseId = profile.spouse?._id;
    if (profile.household?.filing_status?.federal !== "MFS" || !spouseId) return forms;
    return forms.filter((f) => !(f?.input_form_addressing_info?.recipients ?? []).some((r) => r?._id === spouseId));
  },
  hasReportedW2gForms(ctx) {
    return derive.reportedW2gForms(ctx).length > 0;
  },

  // Your Income → Business Income + Sch C list. Flag falsy wins over leftover
  // schedule_c_businesses (same as April create_forms_dataset).
  scheduleCBusinesses(ctx) {
    return scheduleCBusinessesFrom(ctx.profile);
  },
  hasScheduleCIncome(ctx) {
    return derive.scheduleCBusinesses(ctx).length > 0;
  },

  // K-1s with a positive amount at itemPath — drives per-entity withholding lists.
  k1FormsWithPositiveAmount(ctx, { itemPath }) {
    return (ctx.profile?.form_staging_data?.k1_related?.k1_forms ?? []).filter((k) => Number(getByPath(k, itemPath)) > 0);
  },

  // Sum of other derive fns' numeric results; null when none resolves (keeps FTUSA default).
  sumOf(ctx, { terms }) {
    const nums = (terms ?? []).map(({ fn, args }) => derive[fn](ctx, args ?? {})).filter((v) => v != null && v !== "" && Number.isFinite(Number(v)));
    return nums.length ? nums.reduce((a, v) => a + Number(v), 0) : null;
  },

  // OR of other derive fns, e.g. anyTrue on primary/spouse + anyItemFieldTrue on related_parties.
  anyOf(ctx, { conditions }) {
    return (conditions ?? []).some(({ fn, args }) => Boolean(derive[fn](ctx, args ?? {})));
  },

  // 0 is false — estimated/extension flags can be true with payment.amount 0
  // (e0aab11e federal estimated).
  hasPositiveAmount(ctx, { paths, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    return (paths ?? []).some((path) => Number(readGated(root, path, ctx.profile)) > 0);
  },

  // DC PTC: Renter if rent was paid, else Homeowner if property tax was paid.
  dcPropertyRentOrOwn(ctx) {
    const rent = Number(getByPath(ctx.profile, "primary.residency_info.localities.state_dc.property_credit.rent_paid_amt"));
    const tax = Number(getByPath(ctx.profile, "primary.residency_info.localities.state_dc.property_credit.property_tax_amt"));
    if (rent > 0) return "R";
    if (tax > 0) return "H";
    return "N";
  },

  federalEstimatedAmount(ctx) {
    return readGated(ctx.profile, "primary.estimated_tax_payments.federal.payment.amount", ctx.profile) ?? null;
  },

  stateEstimatedAmount(ctx) {
    return readGated(ctx.profile, "primary.estimated_tax_payments.state.payment.amount", ctx.profile) ?? null;
  },

  // Oregon Payments combines 2025 estimates and the extension in one box.
  stateEstimatePlusExtension(ctx) {
    const est = Number(derive.stateEstimatedAmount(ctx)) || 0;
    const ext = Number(getByPath(ctx.profile, "primary.extension_payments.state")) || 0;
    const sum = est + ext;
    return sum > 0 ? sum : null;
  },

  // Only when April says last year's Oregon filing status matches this year.
  orPriorFileStatus(ctx) {
    const same = getByPath(
      ctx.profile,
      "primary.other_state_adjustments_or_info.state_or.kicker_credit.is_filing_status_same_as_prior_year"
    );
    if (!same) return null;
    return transforms.filingStatusToOrLetter(getByPath(ctx.profile, "household.filing_status.federal"));
  },

  hasFederalEstimatedTaxTopic(ctx) {
    if (getByPath(ctx.profile, "flow.credits.payments.is_prior_year_refund_applied_federal")) return true;
    return Number(derive.federalEstimatedAmount(ctx)) > 0;
  },

  // extension_payments is what was actually paid; extension.*.paying_amt is the
  // Form 4868 plan and can differ (2ebafb60: 9030 paid vs 11000 planned).
  hasFederalExtensionPayment(ctx) {
    return Number(getByPath(ctx.profile, "primary.extension_payments.federal")) > 0;
  },

  federalEstimatedPaymentDate(ctx) {
    const amt = Number(derive.federalEstimatedAmount(ctx));
    return amt > 0 ? "0415" : null;
  },

  stateEstimatedPaymentDate(ctx) {
    const amt = Number(derive.stateEstimatedAmount(ctx));
    return amt > 0 ? "0415" : null;
  },

  stateExtensionPaymentDate(ctx) {
    const amt = Number(getByPath(ctx.profile, "primary.extension_payments.state")) || 0;
    return amt > 0 ? "0415" : null;
  },

  // Per-dependent radios repeat one question per child ("Did Kid have any
  // income?"); ctx.domQuestion carries that text so we can find the dependent.
  labeledDependentField(ctx, { path }) {
    const text = String(ctx.domQuestion ?? ctx.domLabel ?? "").toLowerCase();
    const deps = ctx.profile?.related_parties ?? [];
    const hit = deps.find((d) => {
      const first = String(d?.basic_info?.name?.first_name ?? "").trim().toLowerCase();
      return first && new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(text);
    });
    return hit ? getByPath(hit, path) : undefined;
  },

  // Some 1099-Bs say VARIOUS but still carry a real acquired date; the date wins
  // so #acq_date (gated on Yes) can fill.
  hasSpecificPurchaseDate(ctx) {
    const b = ctx.item?.f1099b_info ?? {};
    return b.date_acquired != null || b.purchase_date_or_various !== "VARIOUS";
  },

  // household.state_nexus[0] is April's filing state ("Which state do you
  // need to file taxes in?"). Address can differ (b44938e3: PA city,
  // nexus ["NJ"] → NJ return). Empty nexus falls back to mailing state.
  // PC: client.resident_state / client.address.state.
  filingState(ctx) {
    const nexus = getByPath(ctx.profile, "household.state_nexus") ?? [];
    if (nexus.length) return nexus[0];
    return (
      getByPath(ctx.profile, "primary.address.residency_address.state") ??
      getByPath(ctx.profile, "client.resident_state") ??
      getByPath(ctx.profile, "client.address.state") ??
      null
    );
  },

  // 2025 State of Residence: FTUSA infers from the mailing address.
  addressIsFilingState(ctx) {
    const addr = String(
      getByPath(ctx.profile, "primary.address.residency_address.state") ??
        getByPath(ctx.profile, "client.address.state") ??
        ""
    ).trim().toUpperCase();
    const filing = String(derive.filingState(ctx) ?? "").trim().toUpperCase();
    return Boolean(addr && filing && addr === filing);
  },

  // State box on a form row that has amounts but no state code → filing state.
  formStateOrFilingState(ctx, { arrayPath, index = 0 }) {
    const row = getByPath(ctx.item, arrayPath)?.[index];
    if (row?.state) return row.state;
    const hasData = row && Object.values(row).some((v) => v != null && v !== "" && v !== 0);
    return hasData ? derive.filingState(ctx) : null;
  },

  // WV Schedule M additions carry a type code; FTUSA has one box per type.
  wvAdditionByType(ctx, { type }) {
    const rows = getByPath(ctx.profile, "primary.other_state_adjustments_or_info.state_wv.sch_m.additions") ?? [];
    const amts = rows.filter((r) => r?.addition_desc === type && r.addition_amt != null).map((r) => Number(r.addition_amt));
    return amts.length ? amts.reduce((a, b) => a + b, 0) : null;
  },

  // Taxpayer, spouse, then dependents — FTUSA's household-member list order.
  householdMembers(ctx) {
    const p = ctx.profile ?? {};
    return [p.primary, p.spouse, ...(p.related_parties ?? [])].filter((x) => x?.basic_info?.name?.first_name);
  },

  // Month index 0-11. coverage_code[] (one code per month) wins; without it, a person
  // with minimum essential coverage is treated as covered all year.
  personCoveredInMonth(ctx, { month }) {
    // April's NJ return carries the answer directly: SchNJHCC <IfNo> rows per person.
    const first = String(ctx.item?.basic_info?.name?.first_name ?? "").toLowerCase();
    const hcc = xmlBlocks(ctx.runDir, "state.xml", "IfNo").find((b) => (xmlChildText(b, "Name") ?? "").toLowerCase().split(/\s+/)[0] === first);
    if (hcc) return xmlChildText(hcc, NJ_HCC_MONTHS[month]) === "X";
    const aca = ctx.item?.affordable_care_act?.localities?.all_states ?? {};
    if (Array.isArray(aca.coverage_code) && aca.coverage_code.length) return Boolean(aca.coverage_code[month]);
    return aca.is_minimum_essential_coverage === true || Boolean(aca.exemption_number);
  },

  fullTimeStudentDependentCount(ctx) {
    return (ctx.profile?.related_parties ?? []).filter((d) => d?.basic_info?.education?.student_status === "FULL_TIME").length;
  },

  // Schedule NJK-1s April filed (state.xml SchNJ1065K1), one list item each.
  njK1Schedules(ctx) {
    return xmlBlocks(ctx.runDir, "state.xml", "SchNJ1065K1").map((b) => ({
      name: xmlChildText(b, "PartnershipName"),
      fein: xmlChildText(b, "PartnershipFEIN"),
      isFinal: xmlChildText(b, "FinalNJK1") === "X",
      entityType: xmlChildText(b, "EntityType"),
      profitPct: xmlChildText(b, "ProfitSharing"),
      lossPct: xmlChildText(b, "LossSharing"),
      capitalPct: xmlChildText(b, "CapitolOwnership"),
    }));
  },

  // Yes only if every household member that has the leaf reports minimum essential coverage.
  allHouseholdMinimumEssentialCoverage(ctx) {
    const p = ctx.profile ?? {};
    const vals = [p.primary, p.spouse, ...(p.related_parties ?? [])]
      .map((x) => x?.affordable_care_act?.localities?.all_states?.is_minimum_essential_coverage)
      .filter((v) => v != null);
    return vals.length > 0 && vals.every((v) => v === true);
  },

  // Sum of a K-1 array's amt for one code (e.g. other_information CODE_Z_QBI = Sec. 199A QBI).
  k1AmountByCode(ctx, { arrayPath = "other_information", code }) {
    const rows = (getByPath(ctx.item, arrayPath) ?? []).filter((r) => r?.code === code && r.amt != null);
    return rows.length ? rows.reduce((a, r) => a + Number(r.amt), 0) : null;
  },

  // Required Yes/No; missing qbi_category → No.
  itemIsSstb(ctx) {
    const cat = String(ctx.item?.qualified_business_income_deduction_info?.qbi_category ?? "").toUpperCase();
    return cat === "SSTB" || cat === "SPECIFIED_SERVICE_TRADE_BUSINESS";
  },

  // IL: April subtracts SS/retirement income with tags between <TotalIncome> and <BaseIncome>.
  // None there → April didn't subtract it, so report the 1099-R taxable total as non-qualifying.
  ilRetirementNotSubtracted(ctx) {
    let xml = "";
    try {
      xml = fs.readFileSync(path.join(ctx.runDir ?? "", "state.xml"), "utf8");
    } catch {
      return false;
    }
    const m = xml.match(/<\/TotalIncome>([\s\S]*?)<BaseIncome>/);
    return m != null && !/<[A-Za-z]/.test(m[1]);
  },

  ilNonqualifiedRetirementAmt(ctx) {
    if (!derive.ilRetirementNotSubtracted(ctx)) return null;
    const forms = getByPath(ctx.profile, "form_staging_data.retirement.f1099r_forms") ?? [];
    const total = forms.reduce((a, f) => a + (Number(f?.taxable_amount) || 0), 0);
    return total > 0 ? Math.round(total) : null;
  },

  // MA months insured: coverage_code[month] === STATE_MA_X (matches April's SchHC MonthsCovered).
  maInsuredInMonth(ctx, { person = "primary", month }) {
    const codes = getByPath(ctx.profile, `${person}.affordable_care_act.localities.all_states.coverage_code`);
    return Array.isArray(codes) ? codes[month] === "STATE_MA_X" : null;
  },

  // April's MA Schedule HC answers, e.g. ReligiousCertificate/Religious/You = "true".
  maSchHcFlag(ctx, { section, question, who = "You" }) {
    const hc = xmlBlocks(ctx.runDir, "state.xml", "SchHC")[0];
    const sec = hc?.match(new RegExp(`<${section}>([\\s\\S]*?)</${section}>`))?.[1];
    const q = sec?.match(new RegExp(`<${question}>([\\s\\S]*?)</${question}>`))?.[1];
    const v = xmlChildText(q, who);
    return v == null ? null : v === "true" || v === "X";
  },

  // April only asks is_religious_exemption_received_care of someone claiming the MA
  // religious exemption, so its presence (or SchHC Religious=true) means Yes.
  maClaimsReligiousExemption(ctx, { person = "primary" }) {
    const asked = getByPath(ctx.profile, `${person}.affordable_care_act.localities.state_ma.is_religious_exemption_received_care`);
    if (asked != null) return true;
    const hc = derive.maSchHcFlag(ctx, { section: "ReligiousCertificate", question: "Religious", who: person === "spouse" ? "Spouse" : "You" });
    return hc ?? false;
  },

  // QBI threshold question: April's federal taxable income (the figure FTUSA checks) over $394,600.
  qbiTaxableIncomeOverThreshold(ctx, { threshold = 394600 } = {}) {
    const ti = xmlTagValues(ctx.runDir, "federal.xml", "TaxableIncomeAmt")[0];
    return ti == null ? false : ti > threshold;
  },

  // MD "you, spouse and dependents all have coverage": every person's state_md flag true.
  // No coverage answers at all → true, so FTUSA's "everyone insured" default stands.
  allHouseholdHaveCoverage(ctx) {
    const p = ctx.profile ?? {};
    return [p.primary, p.spouse, ...(p.related_parties ?? [])]
      .map((x) => x?.affordable_care_act?.localities?.all_states?.is_minimum_essential_coverage)
      .every((v) => v !== false);
  },

  addressCityIs(ctx, { path, city }) {
    const v = getByPath(ctx.profile, path);
    return typeof v === "string" && v.trim().toLowerCase() === city.toLowerCase();
  },

  allMdHealthCoverage(ctx) {
    const p = ctx.profile ?? {};
    const vals = [p.primary, p.spouse, ...(p.related_parties ?? [])]
      .map((x) => x?.affordable_care_act?.localities?.state_md?.is_healthcare_coverage)
      .filter((v) => v != null);
    return vals.length > 0 && vals.every((v) => v === true);
  },

  // MD Form 502SU subtraction by letter code (e.g. AA = surviving spouse pension). null when absent.
  mdSubtractionByCode(ctx, { code }) {
    const su = xmlBlocks(ctx.runDir, "state.xml", "Form502SU")[0];
    const details = [...(su ?? "").matchAll(/<OtherDetail>([\s\S]*?)<\/OtherDetail>/g)].map((m) => m[1]);
    const amts = details.filter((b) => xmlChildText(b, "Code") === code).map((b) => Number(xmlChildText(b, "Amount")));
    return amts.length ? amts.reduce((a, b) => a + b, 0) : null;
  },

  mdMilitaryEmergencyTile(ctx) {
    const o = "other_state_adjustments_or_info.";
    const paths = ["primary.", "spouse."].flatMap((w) => [`${w}${o}state_md.pso_volunteer_amt`, `${w}${o}all_states.military_retirement_amt`])
      .concat(["primary." + o + "state_md.fallen_workers_amt", "primary." + o + "state_md.benefit_payment_amt"]);
    return derive.anyPositiveAmount(ctx, { paths }) || (derive.mdSubtractionByCode(ctx, { code: "AA" }) ?? 0) > 0;
  },

  njHomeOwnRent(ctx) {
    const nj = getByPath(ctx.profile, "primary.residency_info.localities.state_nj") ?? {};
    const owner = Number(nj.property_tax_amount) > 0 || nj.is_property_taxes_paid === true;
    const renter = Number(nj.rent_paid_amount) > 0;
    return owner && renter ? "B" : owner ? "O" : renter ? "R" : "N";
  },

  dependentIncomeOverThreshold(ctx, { threshold }) {
    const dep = ctx.item;
    if (dep?.dependent_info?.income?.is_income === false) return false;
    const income = Number(dep?.earned_income);
    return Number.isFinite(income) && dep?.earned_income != null ? income > threshold : null;
  },

  sumAtPaths(ctx, { paths, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    const nums = (paths ?? []).map((p) => readGated(root, p, ctx.profile)).filter((v) => v != null && v !== "" && Number.isFinite(Number(v)));
    return nums.length ? nums.reduce((s, v) => s + Number(v), 0) : null;
  },

  // government_payments.f1099g_forms also holds unemployment and state-refund
  // 1099-Gs; only forms with taxable_grants are scholarship/grant income.
  sum1099gGrantField(ctx, { arrayPath, itemPath }) {
    const forms = (getByPath(ctx.profile, arrayPath) ?? []).filter((f) => Number(f?.taxable_grants) > 0);
    const values = forms.map((f) => getByPath(f, itemPath)).filter((v) => v != null && v !== "");
    if (values.length === 0) return null;
    if (values.every((v) => Number.isFinite(Number(v)))) return values.reduce((s, v) => s + Number(v), 0);
    return values[0];
  },

  hasTaxableGrant(ctx) {
    return ["primary", "spouse"].some((who) =>
      (getByPath(ctx.profile, `${who}.government_payments.f1099g_forms`) ?? []).some((f) => Number(f?.taxable_grants) > 0)
    );
  },

  // Spouse paths only count when there is a spouse on the return.
  allPresentAtPaths(ctx, { paths }) {
    const spouse = hasSpouseOnReturn(ctx.profile);
    return (paths ?? [])
      .filter((p) => spouse || !p.startsWith("spouse."))
      .every((p) => {
        const v = getByPath(ctx.profile, p);
        return v != null && v !== "";
      });
  },

  sumW2Box14ByDescription(ctx, { pattern }) {
    const re = new RegExp(pattern, "i");
    let total = null;
    for (const job of ctx.profile?.form_staging_data?.jobs ?? []) {
      for (const row of job?.w2_info?.box14_info ?? []) {
        if (re.test(String(row?.description ?? "")) && Number.isFinite(Number(row?.amount))) total = (total ?? 0) + Number(row.amount);
      }
    }
    return total;
  },

  // Sch C "Your Business" hub → Vehicle Expenses: enter only when the
  // current business has actual standard-mileage / actual-expense vehicle
  // rows. 2026-09-21, per instructions: is_business_vehicles alone is NOT
  // trusted — a business can have that flag true with no real vehicle
  // data in depreciation, and per this codebase's own array-authoritative
  // principle (see resolveItems in engine-support.js), the real data wins;
  // a stale/lagging flag with no vehicle to back it up must not enter this
  // flow or add a vehicle.
  hasScheduleCVehicleExpenses(ctx) {
    const b = ctx.item;
    if (!b || b === ctx.profile) return false;
    const d = b.depreciation ?? {};
    return (
      (Array.isArray(d.vehicles_standard_mileage) && d.vehicles_standard_mileage.length > 0) ||
      (Array.isArray(d.vehicles_actual_expenses) && d.vehicles_actual_expenses.length > 0)
    );
  },

  // Home Energy Credit gate: primary.life_events.sections_used.is_energy_credit
  // alone is not enough (joxia201 / payload.json: flag true with no other
  // energy fields → must answer No and never Add a Home). Require real
  // April energy detail under other_deductions_and_credits.energy_credit
  // (joxia213 / auto15), primary or spouse.
  hasEnergyCreditDetails(ctx) {
    for (const person of ["primary", "spouse"]) {
      const block = ctx.profile?.[person]?.other_deductions_and_credits?.energy_credit;
      if (block != null && typeof block === "object" && Object.keys(block).length > 0) return true;
    }
    return false;
  },

  // New Car Loan Interest gate: is_car_loan_interest_selected alone is not
  // enough (de6d3d47: flag true, no car_loan_interest_deduction → No).
  // Require the flag AND a non-empty primary|spouse deduction array
  // (joxia197: flag true + car_loan_interest_deduction[{ vin, amount }]).
  hasCarLoanInterestDeduction(ctx) {
    const people = ["primary", "spouse"];
    const selected = people.some(
      (p) => ctx.profile?.[p]?.life_events?.sections_used?.is_car_loan_interest_selected
    );
    if (!selected) return false;
    return carLoanInterestRows(ctx).length > 0;
  },

  carLoanInterestDeductions(ctx) {
    return carLoanInterestRows(ctx);
  },

  // Your Homes for the Energy Credit — no April homes[] , but FTUSA still
  // requires one home when energy_credit exists (e0aab11e). One placeholder
  // → one "Add a Home". Missing/null energy_credit → Continue.
  energyCreditHomes(ctx) {
    if (ctx.profile?._source === "proconnect") return pcHasEnergyCredit(ctx.profile) ? [{}] : [];
    for (const person of ["primary", "spouse"]) {
      if (ctx.profile?.[person]?.other_deductions_and_credits?.energy_credit != null) {
        return [{}];
      }
    }
    return [];
  },

  // Enabling-property list — no April type yet; never Add.
  energyCreditEnablingProperty() {
    return [];
  },

  energyCreditAnyAmount(ctx, { keys }) {
    if (ctx.profile?._source === "proconnect") return (keys ?? []).some((k) => pcEnergyPathClaimed(ctx.profile, k));
    for (const person of ["primary", "spouse"]) {
      const b = ctx.profile?.[person]?.other_deductions_and_credits?.energy_credit;
      if (!b) continue;
      for (const key of keys ?? []) {
        if ((Number(getByPath(b, key)) || 0) > 0) return true;
      }
    }
    return false;
  },

  energyCreditAnyTrue(ctx, { paths }) {
    if (ctx.profile?._source === "proconnect") return (paths ?? []).some((p) => pcEnergyPathClaimed(ctx.profile, p));
    for (const person of ["primary", "spouse"]) {
      const b = ctx.profile?.[person]?.other_deductions_and_credits?.energy_credit;
      if (!b) continue;
      for (const path of paths ?? []) {
        if (getByPath(b, path)) return true;
      }
    }
    return false;
  },

  energyCreditAnyPresent(ctx, { paths }) {
    if (ctx.profile?._source === "proconnect") return (paths ?? []).some((p) => pcEnergyPathClaimed(ctx.profile, p));
    for (const person of ["primary", "spouse"]) {
      const b = ctx.profile?.[person]?.other_deductions_and_credits?.energy_credit;
      if (!b) continue;
      for (const path of paths ?? []) {
        if (getByPath(b, path) != null) return true;
      }
    }
    return false;
  },

  energyCreditHasSolarOrStorage(ctx) {
    if (ctx.profile?._source === "proconnect") return pcAnyPositive(ctx.profile, PC_ENERGY_PART_I_KEYS);
    return (
      derive.energyCreditAnyAmount(ctx, {
        keys: ["solar_electric_amt", "small_wind_amt", "geothermal_heatpump_amt", "solar_waterheater_amt"],
      }) || derive.energyCreditAnyTrue(ctx, { paths: ["is_qualifying_battery_storage"] })
    );
  },

  energyCreditHasImprovement(ctx, { types }) {
    if (ctx.profile?._source === "proconnect") {
      const codes = pcEnergyImprovementCodes(ctx.profile);
      return (types ?? []).some((t) => codes.has(t));
    }
    return derive.energyCreditImprovements(ctx, { types }).length > 0;
  },

  energyImprovementCost(ctx) {
    const item = ctx.item;
    const main = Number(item?.most_expensive_amt);
    const other = Number(item?.other_costs_amt);
    if (!Number.isFinite(main) && !Number.isFinite(other)) return null;
    return Math.round(((Number.isFinite(main) ? main : 0) + (Number.isFinite(other) ? other : 0)) * 100) / 100;
  },

  // improvement[] (WATER_HEATER) plus named energy_efficiency.doors/windows
  // objects (e0aab11e: doors F6H3 / 834, windows other_costs 2200). Empty
  // objects like rental_payload windows{_id} are ignored.
  energyCreditImprovements(ctx, { types, requireQmid = false } = {}) {
    const wanted = new Set((types ?? []).map((t) => String(t).toUpperCase()));
    const out = [];
    const namedType = {
      doors: "DOOR",
      windows: "WINDOW",
    };
    for (const person of ["primary", "spouse"]) {
      const ee = ctx.profile?.[person]?.other_deductions_and_credits?.energy_credit?.energy_efficiency;
      if (!ee) continue;
      for (const row of ee.improvement ?? []) {
        if (!wanted.size || wanted.has(String(row?.improvement_type ?? "").toUpperCase())) out.push(row);
      }
      for (const [key, type] of Object.entries(namedType)) {
        const block = ee[key];
        if (block == null || typeof block !== "object") continue;
        if (wanted.size && !wanted.has(type)) continue;
        // windows.most_expensive[] / doors.next_expensive[] rows ({cost_amt, qmid}) are one
        // FTUSA item each; the block's other_costs_amt is category-wide, so only item 0 gets it.
        const rows = [...(Array.isArray(block.most_expensive) ? block.most_expensive : [])];
        const items = [];
        const flatAmt = Number(block.most_expensive_amt) > 0;
        const flatMid = block.qmid_number != null && String(block.qmid_number).trim() !== "";
        if (flatAmt || flatMid || (rows.length === 0 && Number(block.other_costs_amt) > 0)) {
          items.push({ ...block, improvement_type: type });
        }
        rows.push(...(Array.isArray(block.next_expensive) ? block.next_expensive : []));
        for (const row of rows) {
          if (!(Number(row?.cost_amt) > 0) && !(row?.qmid != null && String(row.qmid).trim() !== "")) continue;
          items.push({
            improvement_type: type,
            most_expensive_amt: row.cost_amt,
            qmid_number: row.qmid,
            other_costs_amt: items.length === 0 ? block.other_costs_amt : undefined,
          });
        }
        out.push(...items);
      }
    }
    // FTUSA requires a Manufacturer ID (#mid) on every item; skip ones April has none for.
    return requireQmid ? out.filter((r) => r?.qmid_number != null && String(r.qmid_number).trim() !== "") : out;
  },

  // Sch C "Your Business" hub → Depreciable Assets: enter when the current
  // business has is_business_depreciable_assets OR any depreciation.assets
  // rows (array presence, same convention as hasScheduleCVehicleExpenses).
  hasScheduleCDepreciableAssets(ctx) {
    const b = ctx.item;
    if (!b || b === ctx.profile) return false;
    if (b.is_business_depreciable_assets) return true;
    const assets = b.depreciation?.assets;
    return Array.isArray(assets) && assets.length > 0;
  },

  // "Your Vehicle Expenses" list items for the current Sch C business.
  // Concatenates depreciation.vehicles_standard_mileage + vehicles_actual_expenses
  // (tagged with _vehicleMethod). 2026-09-21, per instructions: no longer
  // falls back to a synthetic placeholder vehicle when is_business_vehicles
  // is true but both arrays are empty — same array-authoritative fix as
  // hasScheduleCVehicleExpenses above; a flag with no real vehicle data
  // must not add a vehicle.
  scheduleCVehicles(ctx) {
    const b = ctx.item;
    if (!b || b === ctx.profile) return [];
    const d = b.depreciation ?? {};
    const std = (d.vehicles_standard_mileage ?? []).map((v) => ({
      ...v,
      _vehicleMethod: "standard_mileage",
    }));
    const actual = (d.vehicles_actual_expenses ?? []).map((v) => ({
      ...v,
      _vehicleMethod: "actual_expenses",
    }));
    return [...std, ...actual];
  },

  // Flatten every Sch C vehicle across all businesses (for vehicle follow-up
  // screens after a mid-run restart when ctx.item is profile root).
  allScheduleCVehicles(ctx) {
    const businesses = ctx.profile?.form_staging_data?.schedule_c_businesses ?? [];
    const out = [];
    for (const b of businesses) {
      const d = b.depreciation ?? {};
      for (const v of d.vehicles_standard_mileage ?? []) {
        out.push({ ...v, _vehicleMethod: "standard_mileage" });
      }
      for (const v of d.vehicles_actual_expenses ?? []) {
        out.push({ ...v, _vehicleMethod: "actual_expenses" });
      }
    }
    return out;
  },

  // Vehicle Information: "Make and Model" ← vehicle_info.make + model.
  vehicleMakeModel(ctx) {
    const vi = ctx.item?.vehicle_info ?? {};
    return [vi.make, vi.model]
      .map((s) => (s == null ? "" : String(s).trim()))
      .filter(Boolean)
      .join(" ");
  },

  // Vehicle Information total_miles:
  //   standard_mileage → commuting + other + business
  //   actual_expenses  → 100 (percent basis; bus_miles = business_use_percent)
  vehicleTotalMiles(ctx) {
    if (ctx.item?._vehicleMethod === "actual_expenses") return 100;
    const bu = ctx.item?.business_use ?? {};
    const parts = [
      bu.mileage_allocation_commuting,
      bu.mileage_allocation_other,
      bu.mileage_allocation_business,
    ];
    if (parts.every((p) => p == null || p === "")) return null;
    return parts.reduce((sum, p) => sum + (Number(p) || 0), 0);
  },

  // Vehicle Information bus_miles:
  //   standard_mileage → business_use.mileage_allocation_business
  //   actual_expenses  → business_use_percent (e.g. 60 with total_miles 100)
  vehicleBusinessMiles(ctx) {
    if (ctx.item?._vehicleMethod === "actual_expenses") {
      const pct = ctx.item?.business_use_percent;
      return pct == null || pct === "" ? null : Number(pct);
    }
    const miles = ctx.item?.business_use?.mileage_allocation_business;
    return miles == null || miles === "" ? null : Number(miles);
  },

  // CDCC caregiver display name: business.name, else person first+last.
  caregiverDisplayName(ctx) {
    const c = ctx.item;
    if (!c) return null;
    if (c.business?.name) return String(c.business.name).trim();
    const p = c.person ?? {};
    return [p.first_name, p.last_name]
      .map((s) => (s == null ? "" : String(s).trim()))
      .filter(Boolean)
      .join(" ") || null;
  },

  // Form Y-203 (Nonresident Yonkers Income): Yes only when the filer worked
  // in Yonkers but did not live there. Lived+worked, lived-only, and
  // neither → No.
  isYonkersNonresidentWorker(ctx) {
    const ny = ctx.profile?.primary?.residency_info?.localities?.state_ny;
    return Boolean(ny?.is_worked_in_yonkers) && !Boolean(ny?.is_lived_in_yonkers);
  },

  // "Full-Time Student or Disabled Wage Adjustment" (is_tp_wage_adjust /
  // is_sp_wage_adjust): April has no dedicated wage-adjustment flag, so
  // derive Yes when that person is disabled OR a full-time student.
  // student_status values seen in fixtures: "NONE" | "FULL_TIME"
  // (payloads/joxia196.json dependent). Missing person/basic_info => No.
  isFullTimeStudentOrDisabled(ctx, { person }) {
    const basic = ctx.profile?.[person]?.basic_info;
    if (!basic) return false;
    if (basic.disability?.is_disabled) return true;
    return basic.education?.student_status === "FULL_TIME";
  },

  ohNoncharterDependents(ctx) {
    return (ctx.profile?.related_parties ?? []).filter(
      (p) => p?.other_deductions_and_credits?.localities?.state_oh?.is_non_charter_or_public_school
    );
  },

  itemDisplayName(ctx) {
    return formatAprilPersonName(ctx.item?.basic_info?.name) || null;
  },

  ohIsMfj(ctx) {
    return ctx.profile?.household?.filing_status?.federal === "MFJ";
  },

  paSchoolDistrict(ctx) {
    const raw = getByPath(ctx.profile, "primary.other_state_adjustments_or_info.all_states.school_district");
    if (raw) return transforms.stateCountyCodeToCountyName(raw);
    const city = String(getByPath(ctx.profile, "primary.address.residency_address.city") ?? "").trim();
    if (derive.paCountySelect(ctx) === "PHILADELPHIA" || /^philadelphia$/i.test(city)) {
      return "Philadelphia City";
    }
    return null;
  },

  phoneOrDefault(ctx, { path = "primary.basic_info.contact_info.phone_number" } = {}) {
    const v = getByPath(ctx.profile, path) ?? getByPath(ctx.item ?? {}, path);
    return v != null && String(v).trim() !== "" ? v : "5555555555";
  },

  // PA #county is uppercase (ADAMS…YORK, FOREIGN). STATE_PA_* → that list.
  // City fallback when April stored another state's county (b44938e3:
  // STATE_NJ_HUDSON + city Philadelphia).
  paCountySelect(ctx) {
    const county = String(getByPath(ctx.profile, "primary.address.residency_address.county") ?? "");
    const pa = county.match(/^STATE_PA_(.+)$/i);
    if (pa) {
      const name = pa[1].replace(/_/g, " ").toUpperCase();
      if (PA_COUNTIES.has(name)) return name;
    }
    const city = String(getByPath(ctx.profile, "primary.address.residency_address.city") ?? "")
      .trim()
      .toUpperCase();
    if (PA_COUNTIES.has(city)) return city;
    const country = String(getByPath(ctx.profile, "primary.address.residency_address.country") ?? "US").toUpperCase();
    if (country && country !== "US" && country !== "USA" && country !== "UNITED_STATES") return "FOREIGN";
    return null;
  },

  // Philadelphia Information: W-2 locality name, or a Philly employer with PA wages.
  workedInPhiladelphia(ctx) {
    return (ctx.profile?.form_staging_data?.jobs ?? []).some((job) => w2WorkedInPhiladelphia(job?.w2_info));
  },

  // Lived in a non-Philly PA county, or PA W-2 wages from a non-Philly locality/employer.
  livedOrWorkedPaOutsidePhiladelphia(ctx) {
    const p = ctx.profile ?? {};
    if (paAddressOutsidePhiladelphia(p.primary?.address?.residency_address)) return true;
    if (paAddressOutsidePhiladelphia(p.spouse?.address?.residency_address)) return true;
    return (p.form_staging_data?.jobs ?? []).some((job) => w2WorkedPaOutsidePhiladelphia(job?.w2_info));
  },

  scCountySelect(ctx) {
    const code = transforms.scCountyCode(getByPath(ctx.profile, "primary.address.residency_address.county"));
    if (code) return code;
    const state = String(getByPath(ctx.profile, "primary.address.residency_address.state") ?? "").toUpperCase();
    if (!state || state === "SC" || state === "SOUTH_CAROLINA") return null;
    const country = String(getByPath(ctx.profile, "primary.address.residency_address.country") ?? "US").toUpperCase();
    return country === "US" || country === "USA" || country === "UNITED_STATES" ? "99" : "88";
  },

  scIsNewAddress(ctx) {
    return Boolean(
      getByPath(ctx.profile, "primary.residency_info.localities.all_states.is_address_changed_from_last_year") ||
        getByPath(ctx.profile, "primary.basic_info.localities.all_states.is_first_time_filer")
    );
  },

  scTuitionStudents(ctx) {
    return educationalExpenseRows(ctx.profile ?? {})
      .filter((row) => {
        const sc = row?.localities?.state_sc;
        if (!sc || sc.is_disqualified === true) return false;
        return (
          sc.is_qualified1 === true ||
          sc.is_qualified2 === true ||
          sc.enrollment_date ||
          sc.enrollment_school_choice ||
          sc.high_school_diploma_choice ||
          Number(sc.fall_tuition_amt) > 0 ||
          Number(sc.spring_tuition_amt) > 0 ||
          Number(sc.summer_tuition_amt) > 0 ||
          Number(sc.interim_tuition_amt) > 0
        );
      })
      .map((row) => ({
        ...row,
        _scMatchName: personById(ctx.profile, row?.student?._id)?.basic_info?.name?.first_name ?? null,
      }));
  },

  scStudentFirstName(ctx) {
    return personById(ctx.profile, ctx.item?.student?._id)?.basic_info?.name?.first_name ?? null;
  },

  scStudentLastName(ctx) {
    return personById(ctx.profile, ctx.item?.student?._id)?.basic_info?.name?.last_name ?? null;
  },

  scStudentSsn(ctx) {
    return personById(ctx.profile, ctx.item?.student?._id)?.identification?.ssn_social_security_number ?? null;
  },

  scStudentRelation(ctx) {
    const id = ctx.item?.student?._id;
    if (id && ctx.profile?.primary?._id === id) return "S";
    return "P";
  },

  scStudentIsEnrolled(ctx) {
    const sc = ctx.item?.localities?.state_sc ?? {};
    return Boolean(
      sc.enrollment_date ||
        sc.enrollment_school_choice ||
        Number(sc.fall_credit_hours) > 0 ||
        Number(sc.spring_credit_hours) > 0 ||
        Number(sc.summer_credit_hours) > 0 ||
        Number(sc.interim_credit_hours) > 0
    );
  },

  scStudentTuitionPaid(ctx) {
    const sc = ctx.item?.localities?.state_sc ?? {};
    return (
      Number(sc.fall_tuition_amt) > 0 ||
      Number(sc.spring_tuition_amt) > 0 ||
      Number(sc.summer_tuition_amt) > 0 ||
      Number(sc.interim_tuition_amt) > 0
    );
  },

  scSurviveDob(ctx, { owner }) {
    const hit = sc1099rForOwner(ctx.profile, owner).find((f) => f?.localities?.state_sc?.surviving_spouse_dob);
    return hit?.localities?.state_sc?.surviving_spouse_dob ?? null;
  },

  scSurviveRetireAmt(ctx, { owner }) {
    const forms = sc1099rForOwner(ctx.profile, owner).filter((f) => f?.localities?.state_sc?.surviving_spouse_dob);
    const nums = forms
      .map((f) => Number(f.taxable_amount ?? f.gross_distribution))
      .filter((n) => Number.isFinite(n) && n > 0);
    return nums.length ? nums.reduce((a, n) => a + n, 0) : null;
  },

  vtOwesUseTax(ctx) {
    if (getByPath(ctx.profile, "primary.state_use_tax.is_use_tax_items")) return true;
    const over = Number(getByPath(ctx.profile, "primary.other_state_adjustments_or_info.state_vt.use_tax.purchases_over_amt"));
    const under = Number(getByPath(ctx.profile, "primary.other_state_adjustments_or_info.state_vt.use_tax.purchases_under_amt"));
    if (over > 0 || under > 0) return true;
    return derive.hasAnyNonEmptyArray(ctx, {
      paths: ["primary.state_use_tax.purchases", "spouse.state_use_tax.purchases"],
    });
  },

  vtLargePurchases(ctx) {
    return [
      ...(ctx.profile?.primary?.state_use_tax?.purchases ?? []),
      ...(ctx.profile?.spouse?.state_use_tax?.purchases ?? []),
    ].filter((p) => Number(p?.value_of_use_tax_items) >= 1000);
  },

  scNatGuardRetireAmt(ctx, { owner }) {
    const forms = sc1099rForOwner(ctx.profile, owner);
    let sum = 0;
    let any = false;
    for (const f of forms) {
      const pct = Number(f?.localities?.state_sc?.inactive_military_retirement_pct);
      if (!(pct > 0)) continue;
      any = true;
      sum += (Number(f.taxable_amount ?? f.gross_distribution) || 0) * (pct / 100);
    }
    return any ? sum : null;
  },

  // Ohio Health Insurance Eligibility: Medicare / employer-paid plan for
  // the whole year, part, or none — inferred from the two OH unreimbursed
  // medical buckets (expenses while eligible vs while not).
  ohMedicalEligible(ctx) {
    const med = Number(getByPath(ctx.profile, "primary.other_state_adjustments_or_info.state_oh.unreimbursed_medical.medicare_employer_amt")) || 0;
    const non = Number(getByPath(ctx.profile, "primary.other_state_adjustments_or_info.state_oh.unreimbursed_medical.non_medicare_non_employer_amt")) || 0;
    if (med > 0 && non > 0) return "P";
    if (med > 0) return "Y";
    if (non > 0) return "N";
    return null;
  },

  // Explicit is_archer_msa_or_hsa wins; without it, a non-null HSA block counts
  // only when sections_used.is_hsa_selected is absent (joxia195: 1099-SA, no flag).
  hasHsa(ctx, { person }) {
    const hsa = ctx.profile?.[person]?.health_medicare_savings_accounts;
    if (typeof hsa?.is_archer_msa_or_hsa === "boolean") return hsa.is_archer_msa_or_hsa;
    const selected = ctx.profile?.primary?.life_events?.sections_used?.is_hsa_selected;
    return selected == null && hsa != null && typeof hsa === "object";
  },

  // Health Savings Account Distributions (Form 1099-SA): Yes when that
  // person has f1099sa form(s) (payload.json primary → Yes; joxia208 has
  // HSA year-end value only → No).
  hasHsaDistributions(ctx, { person }) {
    const forms = ctx.profile?.[person]?.health_medicare_savings_accounts?.f1099sa;
    return Array.isArray(forms) && forms.length > 0;
  },

  // Sum f1099sa[].gross_distribution (payload.json: 2026.71 → tp_hsa_dist).
  hsaTotalDistributions(ctx, { person }) {
    const forms = ctx.profile?.[person]?.health_medicare_savings_accounts?.f1099sa;
    if (!Array.isArray(forms) || forms.length === 0) return null;
    const sum = forms.reduce((s, f) => s + (Number(f?.gross_distribution) || 0), 0);
    return sum > 0 ? sum : null;
  },

  // Family Coverage HSA Contribution Allocation: Nth <tag> in
  // runs/<id>/federal.xml (0 = primary IRS8889, 1 = spouse). Used for
  // HSALimitedGrossContributionAmt → tp/sp_temp_fam_cov when not dividing equally.
  federalXmlTagNth(ctx, { tag, index = 0 }) {
    const values = federalXmlTagValues(ctx.runDir, tag);
    const i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= values.length) return null;
    return values[i];
  },

  // First <tag> amount in runs/<id>/state.xml (e.g. FederalTaxExemptInterest).
  // Use tax owed as filed in April's state.xml; tag name varies by state (absent when "no use tax due").
  // NC D-400 marks "no use tax" with <NoUseTaxDue>X</NoUseTaxDue> (79d0751b) → 0 → is_use_tax No.
  stateXmlUseTax(ctx) {
    if (xmlHasAnyOpeningTag(ctx.runDir, "state.xml", ["NoUseTaxDue"])) return 0;
    for (const tag of ["UseTax", "UseTaxDue", "UseTaxOwed", "ConsumerUseTax"]) {
      const v = xmlTagValues(ctx.runDir, "state.xml", tag)[0];
      if (v != null) return v;
    }
    return null;
  },

  stateXmlTagFirst(ctx, { tag }) {
    const values = xmlTagValues(ctx.runDir, "state.xml", tag);
    return values.length > 0 ? values[0] : null;
  },

  // State Tax-Exempt Dividends #in_exempt: state.xml FederalTaxExemptInterest > 0 → 0
  // (bf79b82c: 178; 779180c0 IL: 1 — already on the state return). Missing/0 → full Box 12.
  inStateTaxExemptDividendsAmt(ctx) {
    // Added back on the state return → 0 in-state: IL FederalTaxExemptInterest,
    // CA Sch CA <Additions><TaxableInterest> (adf91185: 786).
    const il = xmlTagValues(ctx.runDir, "state.xml", "FederalTaxExemptInterest")[0];
    const added = xmlAdditionsTagValue(ctx.runDir, "state.xml", "TaxableInterest");
    if ((il ?? 0) > 0 || (added ?? 0) > 0) return 0;
    return derive.itemOrFirstNested(ctx, { path: "exempt_interest_dividends_amount" });
  },

  // State Tax-Exempt Interest #in_exempt: state.xml <Additions><TaxableInterest> > 0 → 0
  // (01b6425c CA 41 — added back on the state return). Missing/0 → full
  // 1099-INT tax_exempt_interest_amount.
  inStateTaxExemptInterestAmt(ctx) {
    if ((xmlAdditionsTagValue(ctx.runDir, "state.xml", "TaxableInterest") ?? 0) > 0) return 0;
    return derive.itemOrFirstNested(ctx, { path: "tax_exempt_interest_amount" });
  },

  // Partnership Tax-Exempt Interest #in_tei: state.xml has a <TaxExempt> value →
  // leave empty; otherwise the K-1's full Box 18 amount (2ebafb60 KS: 352).
  inStatePartnershipTaxExemptInterestAmt(ctx) {
    if (xmlTagValues(ctx.runDir, "state.xml", "TaxExempt")[0] != null) return null;
    return derive.itemOrFirstNested(ctx, { path: "partnership.tax_exempt_inc_nondeduct_expenses_amt" });
  },

  // NY "Resident Credit for Taxes to Another State" — Form IT-112-R (MeF
  // IT112R) / IT-112-C. Yes when state.xml includes that form; 9496152f has
  // only IT201 + IT213 → No. Also accepts bare IT112.
  hasNyIt112ResidentCredit(ctx) {
    return xmlHasAnyOpeningTag(ctx.runDir, "state.xml", ["IT112R", "IT112C", "IT112"]);
  },

  // True when state.xml contains an opening tag for the given MeF form
  // (e.g. IT272, IT255). `tag` or `tags`. `<IT272>` matches; `<IT272PART1STUDENT>` does not.
  stateXmlHasForm(ctx, { tag, tags }) {
    const list = tags ?? (tag != null ? [tag] : []);
    return xmlHasAnyOpeningTag(ctx.runDir, "state.xml", list);
  },

  // Form 8958 (Allocation of Tax Amounts Between Certain Individuals in
  // Community Property States). Yes when federal.xml has Form8958 /
  // IRS1040Form8958; 74eb9c84 has neither → No.
  federalXmlHasForm(ctx, { tag, tags }) {
    const list = tags ?? (tag != null ? [tag] : []);
    return xmlHasAnyOpeningTag(ctx.runDir, "federal.xml", list);
  },

  // IT-272 students from <IT272PARTnSTUDENT> (n=1,2,…). Match FIRST_NAME
  // to primary / spouse / related_parties, then college / EIN / CLGE_TUIT_AMT.
  // b2920b9f Part 1: Kyle / Binghamton University / 161514621 / 11222.
  it272StudentAttr(ctx, { role, attr }) {
    const students = parseIt272Students(ctx.runDir);
    if (students.length === 0) return null;
    const first = (person) => String(person?.basic_info?.name?.first_name ?? "").trim().toLowerCase();
    const byFirst = (name) => students.find((s) => String(s.firstName ?? "").trim().toLowerCase() === name);
    let student = null;
    if (role === "tp") student = byFirst(first(ctx.profile?.primary));
    else if (role === "sp") student = byFirst(first(ctx.profile?.spouse));
    else if (role === "dp") {
      const depNames = new Set((ctx.profile?.related_parties ?? []).map(first).filter(Boolean));
      student = students.find((s) => depNames.has(String(s.firstName ?? "").trim().toLowerCase()));
    }
    if (!student) return null;
    if (attr === "college") return student.college || null;
    if (attr === "ein") return student.ein || null;
    if (attr === "tuition") {
      const n = Number(String(student.tuition ?? "").replace(/,/g, ""));
      return Number.isFinite(n) && n > 0 ? n : null;
    }
    return null;
  },

  // Sum of taxable_amount across every IRA/SEP/SIMPLE 1099-R (household-
  // wide -- f1099r_forms isn't split by owner, see ts_flag on the
  // Retirement Income screen) — used for MA Income's "taxable Massachusetts
  // IRA distribution" (payload.json: one IRA 1099-R, 8055.95).
  totalTaxableIraDistributions(ctx) {
    const forms = ctx.profile?.form_staging_data?.retirement?.f1099r_forms ?? [];
    const sum = forms
      .filter((f) => f?.is_ira_sep_simple)
      .reduce((s, f) => s + (Number(f?.taxable_amount) || 0), 0);
    return sum > 0 ? sum : null;
  },

  hasHsaMedicalDistributions(ctx, { person }) {
    return (ctx.profile?.[person]?.health_medicare_savings_accounts?.qualified_medical_expenses_paid_from_h_s_a ?? 0) > 0;
  },

  // Unlike anyTrue (OR of booleans), this is a "first populated value wins"
  // coalesce — needed when the value itself can legitimately BE false (a
  // truthy-based check would wrongly skip past a real `false` and keep
  // looking). Confirmed live: is_minimum_essential_coverage only ever
  // showed up under `spouse`, never `primary`, across every sample payload
  // that has it at all — checking primary first, spouse as fallback, is a
  // safe default until a primary-only case is seen to confirm otherwise.
  firstDefinedAtPaths(ctx, { paths, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    for (const path of paths) {
      const v = getByPath(root, path);
      if (v !== undefined && v !== null) return v;
    }
    return undefined;
  },

  // household.state_nexus is an array of state codes (e.g. ["CA"]) —
  // getByPath has no array-membership support, so this is a small
  // dedicated check: does the array at `path` contain any of `values`?
  // Used for "Health Care Information"'s is_ak_or_hi (AK/HI residents get
  // asked a different question than everyone else).
  arrayContainsAny(ctx, { path, values, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    const arr = getByPath(root, path) ?? [];
    return arr.some((v) => values.includes(v));
  },

  // 1099-MISC boxes 1–15 that carry an amount. Box 4 is withholding (not
  // income); 7 / 13 are checkboxes. Zero / null / absent → ignore the form.
  has1099MiscBoxIncome(ctx, { item } = {}) {
    return miscFormHasBoxIncome(item ?? ctx.item);
  },

  hasStandaloneNecOrMiscIncome(ctx) {
    if (ctx.profile?._source === "proconnect") {
      return (ctx.profile.f1099misc ?? []).some((i) => !i.schedule_c && miscFormHasBoxIncome(i));
    }
    const nec = (ctx.profile?.form_staging_data?.f1099nec_forms ?? []).filter((i) => i?.input_form_type);
    const misc = (ctx.profile?.form_staging_data?.f1099misc_forms ?? []).filter(
      (i) => i?.input_form_type && miscFormHasBoxIncome(i)
    );
    return nec.length > 0 || misc.length > 0;
  },

  has1099MiscIncomeOnItemArray(ctx, { path = "f1099_forms" } = {}) {
    const arr = getByPath(ctx.item, path) ?? [];
    return Array.isArray(arr) && arr.some(miscFormHasBoxIncome);
  },

  // "Your 1099-NEC or 1099-MISC Income" (per instructions): a business may
  // have both f1099nec_forms and f1099misc_forms — concatenate the arrays
  // at each path, in the given order, rather than only ever looping one.
  // Item-relative by default (each business's own arrays), matching how
  // this list screen's items are otherwise scoped. Empty MISC (no box 1–15
  // income) is dropped — 5628d89e Robinhood stub: all boxes 0.
  concatArraysAtPaths(ctx, { paths, scope = "item", requirePath }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    const items = (paths ?? []).flatMap((path) => {
      const arr = getByPath(root, path) ?? [];
      if (!isMiscFormsPath(path)) return arr;
      return arr.filter(miscFormHasBoxIncome);
    });
    if (!requirePath) return items;
    return items.filter((item) => Boolean(getByPath(item, requirePath)));
  },

  // Wraps a single (non-array) April object into a 0-or-1-element "items"
  // array, so a singular field (e.g. a business's one home_business record)
  // can reuse the same runListLoop plumbing as a real repeating list: 0
  // items → click the declared doneButton/Continue, 1 item → click Add and
  // enter it. "Your Home Office Info" (per instructions): click "Add a
  // Home Office" only when home_business exists, else Continue.
  singleItemIfPresent(ctx, { path, scope = "item" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    const value = getByPath(root, path);
    return value ? [value] : [];
  },

  // Extra nexus states after the filing state (nexus[0]). Address is not
  // the resident return — b44938e3 files NJ only even though the city is PA.
  hasStateNexusBeyondResidency(ctx) {
    const nexus = getByPath(ctx.profile, "household.state_nexus") ?? [];
    const filing = derive.filingState(ctx);
    return nexus.some((state) => state !== filing);
  },

  // "Employment State" nonres_state_one/two/three — nexus[1+] in order.
  nonResidentNexusState(ctx, { index = 0 } = {}) {
    const nexus = getByPath(ctx.profile, "household.state_nexus") ?? [];
    const filing = derive.filingState(ctx);
    return nexus.filter((state) => state !== filing)[index] ?? null;
  },

  // getByPath has no array-index support — "the first item of an array
  // field, then a sub-path within it" (e.g. Illinois' single-entry
  // property_taxes[0].property_tax_paid on Illinois Property Tax Credit
  // Information) needs this small generic helper instead of bracket syntax
  // in an `april` path (which getByPath would treat as a literal, wrong,
  // key name). Returns undefined if the array is missing/empty.
  firstArrayItemAtPath(ctx, { arrayPath, itemPath, scope = "profile" }) {
    const root = scope === "profile" ? ctx.profile : ctx.item;
    const arr = scope === "profile" ? gatedProfileArray(ctx.profile, arrayPath) : getByPath(root, arrayPath);
    if (!Array.isArray(arr) || arr.length === 0) return undefined;
    return itemPath ? getByPath(arr[0], itemPath) : arr[0];
  },

  // MFJ/MFS W-2 chooser: which owner's job to start with FIRST. Always
  // matches form_staging_data.jobs[0]'s owner, since the generic walker
  // walks jobs in array order with no required entry order between
  // spouses. "B"/null/unresolved default to starting with the primary.
  w2ChooserFlag(ctx) {
    if (ctx.profile?._source === "proconnect") {
      const first = ctx.profile.w2?.[0];
      return !first ? "D" : first.owner === "spouse" ? "S" : "T";
    }
    const jobs = ctx.profile.form_staging_data?.jobs ?? [];
    if (jobs.length === 0) return "D";
    const owner = resolveOwnerFlag(ctx.profile, jobs[0].w2_info?.input_form_addressing_info?.recipients);
    return owner === "S" ? "S" : "T";
  },

  // f1099b "various dates acquired" short/long-term bucket — only when
  // is_specific_date is No. applicable_checkbox_on_form_8949 is authoritative
  // (A/B/C/G/H/I = short, D/E/F/J/K/L = long). capital_gain_loss_type can
  // disagree (2dea5494: A+LONG_TERM, D+SHORT_TERM) and is fallback only.
  capitalGainLossTerm(ctx) {
    const SHORT_TERM_CODES = new Set(["A", "B", "C", "G", "H", "I"]);
    const info =
      ctx.item?.f1099b_info ??
      (ctx.item?.capital_gain_loss_type != null || ctx.item?.applicable_checkbox_on_form_8949 != null
        ? ctx.item
        : null) ??
      {};
    const code = String(info.applicable_checkbox_on_form_8949 ?? "")
      .trim()
      .toUpperCase();
    if (code) return SHORT_TERM_CODES.has(code) ? "SHORT_TERM" : "LONG_TERM";
    const type = info.capital_gain_loss_type;
    if (type === "SHORT_TERM" || type === "LONG_TERM") return type;
    return null;
  },

  // distributionRollover's roll_amt: backdoor-Roth amount if present,
  // otherwise the regular (non-backdoor) rollover amount. Generic "first
  // non-empty of these item-relative paths" so it can be reused elsewhere.
  firstNonEmpty(ctx, { paths }) {
    for (const path of paths) {
      const value = getByPath(ctx.item, path);
      if (value) return value;
    }
    return undefined;
  },

  // 1099-R Box 1: if gross_distribution rounds to 0, use a real rollover
  // amount (2dea5494 Apex: gross 0, backdoor_roth_amt 7000.48).
  grossDistributionOrRollover(ctx) {
    const item = ctx.item ?? {};
    const gross = Number(item.gross_distribution);
    if (Number.isFinite(gross) && Math.round(gross) !== 0) return item.gross_distribution;
    for (const path of ["non_backdoor_rollover_amt", "backdoor_roth_amt"]) {
      const v = item[path];
      if (v != null && Number(v) !== 0) return v;
    }
    return item.gross_distribution;
  },

  // Buckets april's f1099int/f1099div/f1099b arrays by issuer TIN, then
  // expands each TIN's present income types into one "visit" per (issuer,
  // income-type) pair. A same-TIN issuer with two income types (e.g.
  // dividends + stock sales) is genuinely re-entered twice through Type of
  // Investment Income -> Investment Account Information -> Investment
  // Income Entry Method, not collapsed into one pass (confirmed live).
  // Interest/dividends have NO dedicated sub-list the way stock sales do
  // (confirmed live) — even a second 1099-INT/DIV from the same issuer
  // requires a whole new visit from "Your Investment and Savings Accounts",
  // so those two kinds are never grouped together even when they share an
  // issuer; stockSales items keep the original grouping, since they really
  // do chain through their own sub-list.
  //
  // Forms whose money fields are all 0/null are skipped entirely (do not
  // open a visit) — consolidated 1099 packages often include empty INT/DIV
  // stubs alongside the real DIV/B rows.
  groupInvestmentAccountVisits(ctx) {
    const profile = ctx.profile;
    const ints =
      profile._source === "proconnect"
        ? profile.f1099int ?? []
        : profile.form_staging_data?.interest_income?.f1099int_forms ?? [];
    const divs =
      profile._source === "proconnect"
        ? profile.f1099div ?? []
        : profile.form_staging_data?.dividend_income?.f1099div_forms ?? [];
    const stocks =
      profile._source === "proconnect"
        ? profile.f1099b ?? []
        : profile.form_staging_data?.capital_gain_loss?.capital_gain_loss_items?.investment_gain_loss ?? [];

    const addressingOf = (kind, item) =>
      kind === "stockSales" ? item.f1099b_info?.input_form_addressing_info : item.input_form_addressing_info;
    const issuerOf = (kind, item) => {
      const addressing = addressingOf(kind, item);
      const name = addressing?.issuer?.name ?? item.payer;
      const tin = addressing?.issuer?.tin_tax_identification_number ?? item.payer_ein;
      // 1099-B rows sometimes omit issuer entirely (seen on low1: NTAP
      // sale with only description_of_property). Use that description as
      // the institution label so the visit queue / Account Information
      // screen still have something human-readable to show and type.
      const propertyDesc = kind === "stockSales" ? item.f1099b_info?.description_of_property : undefined;
      return {
        name: name || propertyDesc || undefined,
        tin,
        fromPropertyDescription: !name && Boolean(propertyDesc),
      };
    };

    const groups = new Map();
    const lastKeyByKind = {};
    for (const [kind, items] of [["interest", ints], ["dividends", divs], ["stockSales", stocks]]) {
      for (const item of items) {
        if (!investmentFormHasReportableAmounts(item, kind)) continue;
        const issuer = issuerOf(kind, item);
        // Some items (seen live: a second 1099-B line for the same
        // Robinhood statement) carry no issuer name/tin of their own at
        // all. Rather than key those on `undefined` and split them into
        // their own spurious visit, attach them to whichever issuer group
        // the immediately preceding item of the same kind belonged to —
        // consecutive same-kind entries in April's array represent
        // continuation lines of one statement, not a second broker.
        // Property-description fallback (above) covers the case where
        // there is no preceding same-kind issuer either.
        const key = issuer.tin ?? issuer.name ?? lastKeyByKind[kind];
        if (key !== undefined) lastKeyByKind[kind] = key;
        if (!groups.has(key)) groups.set(key, { issuer, byKind: { interest: [], dividends: [], stockSales: [] } });
        groups.get(key).byKind[kind].push(item);
      }
    }

    const visits = [];
    for (const { issuer, byKind } of groups.values()) {
      for (const kind of ["interest", "dividends", "stockSales"]) {
        const items = byKind[kind];
        if (items.length === 0) continue;
        if (kind === "stockSales") {
          visits.push({ issuer, kind, items });
        } else {
          for (const item of items) visits.push({ issuer, kind, items: [item] });
        }
      }
    }
    return visits;
  },

  // Generic "does this computed items function return anything at all" —
  // used to gate a "Your Income" hub category (e.g. Investments and
  // Savings) on whether the filer actually has any data for it, same
  // presence-based philosophy as every other section's `condition`.
  hasComputedItems(ctx, { fn }) {
    return derive[fn](ctx).length > 0;
  },

  emptyArray() {
    return [];
  },

  k1sMatching(ctx, { k1Type, itemPath, sign } = {}) {
    return (ctx.profile?.form_staging_data?.k1_related?.k1_forms ?? []).filter((k) => {
      if (k1Type && k?.k1_type !== k1Type) return false;
      if (!itemPath) return true;
      const n = Number(getByPath(k, itemPath));
      if (!Number.isFinite(n) || n === 0) return false;
      if (sign === "negative") return n < 0;
      if (sign === "positive") return n > 0;
      return true;
    });
  },

  hasNonzeroK1Amount(ctx, { itemPath }) {
    return derive.k1sMatching(ctx, { itemPath }).length > 0;
  },

  sumK1Abs(ctx, args) {
    const total = derive.k1sMatching(ctx, args).reduce((s, k) => s + Math.abs(Number(getByPath(k, args.itemPath)) || 0), 0);
    return total > 0 ? total : null;
  },

  firstK1Field(ctx, { k1Type, itemPath, sign, field }) {
    const hit = derive.k1sMatching(ctx, { k1Type, itemPath, sign })[0];
    if (!hit) return null;
    if (field === "name") return hit.issuer_name || hit.input_form_addressing_info?.issuer?.name || null;
    if (field === "ein" || field === "tin") return hit.input_form_addressing_info?.issuer?.tin || hit.tin || null;
    return getByPath(hit, field) ?? null;
  },

  sumPensionType(ctx, { pensionType, amountPath = "allocated_taxable_amount" }) {
    const forms = ctx.profile?.form_staging_data?.retirement?.f1099r_forms ?? [];
    const total = forms
      .filter((r) => r?.localities?.all_states?.pension_type === pensionType)
      .reduce((s, r) => s + (Number(getByPath(r, amountPath) ?? r?.taxable_amount) || 0), 0);
    return total > 0 ? total : null;
  },

  wiMilitaryRetirementAmt(ctx) {
    return (
      derive.sumPensionType(ctx, { pensionType: "MILITARY" }) ??
      derive.sumAtPaths(ctx, {
        paths: [
          "primary.other_state_adjustments_or_info.all_states.military_retirement_amt",
          "spouse.other_state_adjustments_or_info.all_states.military_retirement_amt",
        ],
      })
    );
  },

  wiHasExclusiveRetirement(ctx) {
    const forms = ctx.profile?.form_staging_data?.retirement?.f1099r_forms ?? [];
    if (forms.some((r) => Number(r?.allocated_taxable_amount ?? r?.taxable_amount) > 0)) return true;
    return derive.hasPositiveAmount(ctx, {
      paths: [
        "primary.other_state_adjustments_or_info.all_states.military_retirement_amt",
        "spouse.other_state_adjustments_or_info.all_states.military_retirement_amt",
        "primary.other_state_adjustments_or_info.all_states.exempt_retirement_amt",
        "spouse.other_state_adjustments_or_info.all_states.exempt_retirement_amt",
      ],
    });
  },

  wiPrivateSchoolStudents(ctx) {
    return (ctx.profile?.related_parties ?? []).filter(
      (p) => p?.dependent_info?.localities?.state_wi?.is_private_school_student
    );
  },

  wiStudentFieldAtDomIndex(ctx, { field }) {
    const row = derive.wiPrivateSchoolStudents(ctx)[ctx.domIndex ?? 0];
    if (!row) return null;
    const wi = row.dependent_info?.localities?.state_wi ?? {};
    if (field === "grade") return wi.student_grade_level ?? null;
    if (field === "tuition") return wi.tuition_amt ?? null;
    return null;
  },

  // True when a profile (or item) path resolves to a non-empty array —
  // preferred gate for hub categories whose April signal is "forms present"
  // rather than a life_events boolean (empty [] is truthy in JS, so a plain
  // path condition would wrongly fire).
  // 1099-G Box 11 state: payload state_input_form_info[].state, else a
  // state named in the payer (e.g. "ILLINOIS DEPARTMENT OF EMPLOYMENT
  // SECURITY"), else the filing state (14ba6c63: withheld $690, no state).
  // PC has no Box 10a state, so the payer's state stands in.
  f1099gState(ctx) {
    if (ctx.profile?._source === "proconnect") {
      const key = "f1099g.additional_payer.state";
      const payerState = ctx.item?._keyed?.[key] ?? ctx.profile?._keyed?.[key];
      return stateCodeFromText(payerState) ?? derive.filingState(ctx);
    }
    const rows = ctx.item?.state_input_form_info ?? [];
    const explicit = rows.map((r) => r?.state).find((s) => s != null && String(s).trim() !== "");
    if (explicit) return String(explicit).trim().toUpperCase();
    const payer = ctx.item?.input_form_addressing_info?.issuer?.name;
    return stateCodeFromText(payer) ?? derive.filingState(ctx);
  },

  // First state row that actually withheld tax; $0 rows (CA / "0" / 0 on 1099-Gs) count as no state.
  withheldStateRowField(ctx, { arrayPath, field }) {
    const rows = getByPath(ctx.item, arrayPath) ?? [];
    const row = rows.find((r) => Number(r?.state_tax_withheld) > 0);
    return field ? (row ? getByPath(row, field) : null) : Boolean(row);
  },

  hasNonEmptyArray(ctx, { path, scope = "profile" }) {
    const arr = scope === "profile" ? gatedProfileArray(ctx.profile, path) : getByPath(ctx.item, path);
    return Array.isArray(arr) && arr.length > 0;
  },

  // True when ANY element of a profile (or item) array has a truthy value at
  // itemPath — e.g. "did any 1099-R come from a NYS/local-government or
  // federal pension plan" (form_staging_data.retirement.f1099r_forms[].
  // localities.state_ny.is_pension_from_nys_ny_locality_or_federal_plan),
  // for a screen-level Yes/No question with no single profile-level flag.
  anyItemFieldTrue(ctx, { arrayPath, itemPath, scope = "profile" }) {
    const arr = scope === "profile" ? gatedProfileArray(ctx.profile, arrayPath) : getByPath(ctx.item, arrayPath);
    return Array.isArray(arr) && arr.some((item) => Boolean(getByPath(item, itemPath)));
  },

  countItemFieldTrue(ctx, { arrayPath, itemPath, scope = "profile" }) {
    const arr = scope === "profile" ? gatedProfileArray(ctx.profile, arrayPath) : getByPath(ctx.item, arrayPath);
    if (!Array.isArray(arr)) return 0;
    return arr.filter((item) => Boolean(getByPath(item, itemPath))).length;
  },

  // OR of anyItemFieldTrue across several arrays. Your Income → Form
  // 1099-NEC and Form 1099-MISC Income: top-level f1099nec_forms /
  // f1099misc_forms often exist as document stubs (is_consolidated,
  // human_readable_document_name only) — Add only when an item has
  // input_form_type. Business-attached arrays are a different list.
  anyItemFieldTrueOnAnyArray(ctx, { paths, itemPath, scope = "profile" }) {
    return (paths ?? []).some((arrayPath) =>
      derive.anyItemFieldTrue(ctx, { arrayPath, itemPath, scope })
    );
  },

  // Donations to Charities #non_cash_cont — only the rollup when over-$500
  // is No. Itemized noncash_contributions use Yes (hides this box; orgs next).
  noncashDonationAmount(ctx) {
    if (derive.hasNoncashContributions(ctx)) return null;
    const rollup = ctx.profile?.primary?.charity?.gifts_not_by_cash_check_amt;
    if (rollup != null && Number(rollup) !== 0) return rollup;
    return rollup ?? null;
  },

  // Your Charitable Organizations list — one Add a Charitable Organization
  // per noncash_contributions element (primary then spouse). payload.json
  // has a single Person to Person row; multi-donation returns Add N times.
  noncashContributions(ctx) {
    return [
      ...(ctx.profile?.primary?.charity?.noncash_contributions ?? []),
      ...(ctx.profile?.spouse?.charity?.noncash_contributions ?? []),
    ];
  },

  hasNoncashContributions(ctx) {
    return derive.noncashContributions(ctx).length > 0;
  },

  // Nested under a Charitable Organization entry: outer list already set
  // ctx.item to one noncash_contributions row — queue that single donation
  // on Your Noncash Charitable Contributions (Add a Noncash Contribution).
  // Fallback: all rows if item scope was lost (mid-run restart).
  noncashContributionForCurrentOrg(ctx) {
    const item = ctx.item;
    if (
      item &&
      item !== ctx.profile &&
      (item.fmv_amt != null || item.property_description != null || item.charity_name)
    ) {
      return [item];
    }
    return derive.noncashContributions(ctx);
  },

  // Your Income → Partnership / S Corporation / Estate cards. k1_type on
  // form_staging_data.k1_related.k1_forms (PARTNERSHIP, S_CORPORATION).
  // is_k1_selected with no forms yet still opens Partnership (payload.json
  // cites that flag; typed S-corp forms do not).
  hasK1OfType(ctx, { type, types }) {
    const wanted = new Set(types ?? (type ? [type] : []));
    const forms = ctx.profile?.form_staging_data?.k1_related?.k1_forms ?? [];
    return forms.some((form) => wanted.has(form?.k1_type));
  },

  hasPartnershipK1(ctx) {
    if (derive.hasK1OfType(ctx, { type: "PARTNERSHIP" })) return true;
    const forms = ctx.profile?.form_staging_data?.k1_related?.k1_forms ?? [];
    if (forms.length > 0) return false;
    const sections = [
      ctx.profile?.primary?.life_events?.sections_used,
      ctx.profile?.spouse?.life_events?.sections_used,
    ];
    return sections.some((s) => s?.is_k1_selected);
  },

  // Your Partnership or LLC Income list — PARTNERSHIP K-1s only (S_CORPORATION
  // uses the separate S Corporation Income card).
  partnershipK1Forms(ctx) {
    return derive.k1FormsSplitByIncomeBox(ctx).filter((f) => f?.k1_type === "PARTNERSHIP");
  },

  sCorpK1Forms(ctx) {
    return derive.k1FormsSplitByIncomeBox(ctx).filter((f) => f?.k1_type === "S_CORPORATION");
  },

  // A K-1 with nonzero amounts in 2–3 of Boxes 1/2/3 is entered as one FTUSA K-1
  // per box: the first such box keeps every other value; the rest get only the
  // header plus their own box. Memoized so item identity is stable across screens.
  k1FormsSplitByIncomeBox(ctx) {
    return (ctx.profile?.form_staging_data?.k1_related?.k1_forms ?? []).flatMap(splitK1ByIncomeBox);
  },

  // Hub + Schedule E list: require the rental flag AND a real schedule_e_items
  // row (80e019c6: is_rental_property true + 709 Hull Denison TX). Flag-only
  // or array-only → do not Add.
  hasRentalIncome(ctx) {
    return derive.scheduleEItems(ctx).length > 0;
  },

  scheduleEItems(ctx) {
    const p = ctx.profile;
    const flagged = !!(p?.primary?.rentals?.is_rental_property || p?.spouse?.rentals?.is_rental_property);
    if (!flagged) return [];
    const items = p?.form_staging_data?.schedule_e_items;
    if (items == null || !Array.isArray(items) || items.length === 0) return [];
    return items;
  },

  hasRentalDepreciableAssets(ctx) {
    const hasAssets = (r) => {
      if (!r) return false;
      if (r.depreciation?.assets != null) return true;
      return Boolean(r.is_business_depreciable_assets);
    };
    const r = ctx.item;
    if (r && r !== ctx.profile) return hasAssets(r);
    return derive.scheduleEItems(ctx).some(hasAssets);
  },

  // Depreciable Asset Category: residential/commercial recovery lives →
  // Real Estate (asset_category-R); everything else stays Other (-O).
  depreciableAssetCategory(ctx) {
    const life = ctx.item?.depreciable_life;
    if (life === "VALUE_27_5" || life === "VALUE_39" || life === "VALUE_27.5") return "R";
    return "O";
  },

  // FTUSA rejects Straight Line + 30-year + Mid-Month (30-year is ADS-only).
  // Loan-cost assets (80e019c6) carry SL / VALUE_30 / MM — send ADS instead.
  depreciationMethodForFtusa(ctx) {
    const a = ctx.item;
    if (!a || a === ctx.profile) return null;
    if (a.depreciation_method === "SL" && a.depreciable_life === "VALUE_30" && a.convention === "MM") {
      return "ADS";
    }
    return a.depreciation_method ?? null;
  },

  hasDriversLicenseInState(ctx, { person, state }) {
    const dl = ctx.profile?.[person]?.basic_info?.drivers_license_or_state_id;
    if (!dl?.id_number) return false;
    return String(dl.state ?? "").toUpperCase() === String(state ?? "").toUpperCase();
  },

  // Your Income → Retirement Income: enter when the section flag is set OR
  // form_staging_data.retirement.f1099r_forms is non-empty (joxia207 has both).
  hasRetirementIncome(ctx) {
    const p = ctx.profile;
    if (p?._source === "proconnect") return (p.f1099r?.length ?? 0) > 0;
    if (p?.primary?.life_events?.sections_used?.is_retirement_distributions_1099r_selected) return true;
    if (p?.primary?.retirement?.is_f1099r) return true;
    if (p?.spouse?.retirement?.is_f1099r) return true;
    return derive.hasNonEmptyArray(ctx, { path: "form_staging_data.retirement.f1099r_forms" });
  },

  hasPcEducation(ctx) {
    return (ctx.profile?.f1098t?.length ?? 0) > 0;
  },

  // Your Income → Capital Loss Carryovers: enter when the IRS Capital Loss
  // Carryover Worksheet yields a nonzero ST or LT carryover into this year.
  hasCapitalLossCarryover(ctx) {
    const { short, long } = capitalLossCarryoverAmounts(ctx.profile);
    return short > 0 || long > 0;
  },

  // FTUSA #short_carry_over / #long_carry_over — Schedule D Capital Loss
  // Carryover Worksheet lines 8 and 13 (positive amounts).
  shortCapitalLossCarryover(ctx) {
    return capitalLossCarryoverAmounts(ctx.profile).short;
  },
  longCapitalLossCarryover(ctx) {
    return capitalLossCarryoverAmounts(ctx.profile).long;
  },
  // CA #temp_capital_loss_carryover — single combined amount (CA Sch D does
  // not split ST/LT). Same as federal worksheet short + long.
  totalCapitalLossCarryover(ctx) {
    const { short, long } = capitalLossCarryoverAmounts(ctx.profile);
    return short + long;
  },

  // OR of hasNonEmptyArray across several paths (e.g. primary + spouse
  // f1099g / fssa1099 arrays).
  hasAnyNonEmptyArray(ctx, { paths, scope = "profile" }) {
    return (paths ?? []).some((path) => derive.hasNonEmptyArray(ctx, { path, scope }));
  },

  // Your Income → Other Income: any primary|spouse.other_income value that
  // belongs on Other Sources (not 1099-MISC/NEC or 1099-K, which have their
  // own hub cards). 9e89d7cb: gambling_income.income 8050 — previous hub
  // list omitted that path and skipped Add.
  hasOtherSourcesIncome(ctx) {
    // PC: any nonzero line on SS Benefits, Alimony, Misc. Income other than Social Security / Medicare.
    if (ctx.profile?._source === "proconnect") {
      return Object.entries(ctx.profile._keyed ?? {}).some(
        ([key, value]) => key.startsWith("ss_misc.") && !/social_security|medicare|railroad/.test(key) && Number(value) > 0
      );
    }
    const skip = new Set(["is_1099misc_nec", "f1099k_forms"]);
    const check = (oi) => {
      if (!oi || typeof oi !== "object") return false;
      for (const [key, value] of Object.entries(oi)) {
        if (skip.has(key)) continue;
        if (value === true) return true;
        if (typeof value === "number" && value > 0) return true;
        if (value && typeof value === "object" && !Array.isArray(value)) {
          if (value.is_existing) return true;
          if (typeof value.income === "number" && value.income > 0) return true;
        }
      }
      return false;
    };
    return check(ctx.profile?.primary?.other_income) || check(ctx.profile?.spouse?.other_income);
  },

  // FTUSA #entered_qbi ← qualified_business_income_deduction_info.qbi_income_amount
  // on the current Sch C (80e019c6: -2828.24). null / missing → 0.
  qbiEnteredAmount(ctx) {
    const raw = ctx.item?.qualified_business_income_deduction_info?.qbi_income_amount;
    if (raw == null || raw === "") return 0;
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  },
};

// --- navButton resolvers: (ctx, nextItem, args) => { role, name } ---
// For list screens whose "Add" button text is owner-named (e.g. "Add a W-2
// for Skyler") — the name isn't known until we see which item is about to
// be entered next.

export const navButtons = {
  // On Car Loan Interest: Save when April has a real deduction row; Cancel
  // back to the Yes/No gate when the flag was a false positive (no array).
  carLoanInterestDone(ctx) {
    return carLoanInterestRows(ctx).length > 0
      ? { role: "button", name: "Save and Continue" }
      : { role: "button", name: "Cancel" };
  },

  // Already on Form 1099-MISC Income with no box 1–15 amount — Cancel
  // instead of Save (FTUSA will not advance a $0 form).
  form1099MiscIncomeNav(ctx) {
    return miscFormHasBoxIncome(ctx.item)
      ? { role: "button", name: "Save and Continue" }
      : { role: "button", name: "Cancel" };
  },

  ownerNamedAddButton(ctx, nextItem, { recipientsPath, labelTemplate }) {
    const owner = resolveOwnerFlag(ctx.profile, getByPath(nextItem, recipientsPath));
    const name = ownerFirstName(ctx.profile, owner);
    return { role: "button", name: labelTemplate.replace("{name}", name) };
  },

  pcOwnerNamedAddButton(ctx, nextItem, { ownerPath = "owner", labelTemplate }) {
    const owner = pcOwnerFlag(ctx.profile, getByPath(nextItem, ownerPath));
    const name = ownerFirstName(ctx.profile, owner);
    return { role: "button", name: labelTemplate.replace("{name}", name) };
  },

  // Amount form after a false-positive estimated Yes (amount 0) — back out.
  federalEstimatedPaymentsNav(ctx) {
    const amt = Number(derive.federalEstimatedAmount(ctx));
    return amt > 0
      ? { role: "button", name: "Save and Continue" }
      : { role: "button", name: "Previous Page" };
  },

  njK1AddButton(ctx, nextItem) {
    return { role: "button", name: "Add", exact: true, rowText: String(nextItem?.name ?? "").toUpperCase() };
  },

  // Per-person "Add" on household lists whose rows read "FIRST M LAST".
  personRowAddButton(ctx, nextItem, { name = "Add" } = {}) {
    const n = nextItem?.basic_info?.name ?? {};
    const row = [n.first_name, n.middle_name?.[0], n.last_name].filter(Boolean).join(" ").toUpperCase();
    return { role: "button", name, exact: true, rowText: row };
  },

  // Your Students lists everyone checked on Choose Students; start the first full-time one.
  firstFullTimeStudentStart(ctx) {
    const p = ctx.profile ?? {};
    if (p._source === "proconnect") {
      const t = p.f1098t?.[0];
      const row = `${t?.student_first_name ?? ""} ${t?.student_last_name ?? ""}`.trim().toUpperCase();
      return { role: "button", name: "Start", exact: true, rowText: row };
    }
    const people = [p.primary, p.spouse, ...(p.related_parties ?? [])].filter(Boolean);
    const student = people.find((x) => x.basic_info?.education?.student_status === "FULL_TIME") ?? p.primary;
    const n = student?.basic_info?.name ?? {};
    return { role: "button", name: "Start", exact: true, rowText: `${n.first_name ?? ""} ${n.last_name ?? ""}`.trim().toUpperCase() };
  },

  chooseStudentsNav(ctx) {
    const p = ctx.profile ?? {};
    if (p._source === "proconnect") {
      const has = (p.f1098t ?? []).some((row) => Number(row.qualified_tuition_and_fees) > 0);
      return { role: "button", name: has ? "Save and Continue" : "Previous Page", exact: true };
    }
    return rowsWithQualifiedEducationExpense(p).length > 0
      ? { role: "button", name: "Save and Continue" }
      : { role: "button", name: "Previous Page", exact: true };
  },
};

// pcKeyTransform names (mapping/bindings.json) that pcKeyed implements. Bindings
// whose transform isn't listed here stay unbound rather than fill a raw value.
const isFilled = (v) => v != null && v !== "" && v !== false;
// FTUSA's 1099-R #dist_code two-code options (read live 2026-10-19).
const FTUSA_DIST_CODES = new Set(["18", "1B", "1D", "1K", "1L", "1M", "1P", "28", "2B", "2D", "2K", "2M", "2P", "3D", "48", "4B", "4D", "4G", "4H", "4K", "4L", "4M", "4P", "6W", "7B", "7D", "7K", "7M", "81", "82", "84", "8B", "8J", "8K", "B1", "B2", "B4", "B7", "B8", "BG", "BL", "BM", "BP", "BU", "CD", "D1", "D2", "D3", "D4", "D7", "DC", "G4", "GB", "GK", "H4", "J8", "JP", "JS", "K1", "K2", "K4", "K7", "K8", "KG", "L1", "L4", "LB", "M1", "M2", "M4", "M7", "MB", "P1", "P2", "P4", "PB", "PJ", "SJ", "UB", "W6", "Y4", "Y7", "YK"]);

const PC_KEY_TRANSFORMS = {
  none: (vals) => vals[0],
  digitsOnly: (vals) => (vals[0] == null ? vals[0] : String(vals[0]).replace(/\D/g, "")),
  checkboxToBool: (vals) => vals[0] === true,
  checkboxToBoolInverted: (vals) => vals[0] !== true,
  invertCheckbox: (vals) => vals[0] !== true,
  nonZeroToBool: (vals) => vals.some((v) => Number(v) !== 0 && isFilled(v)),
  nonEmptyToBool: (vals) => vals.some(isFilled),
  anyChecked: (vals) => vals.some((v) => v === true),
  twelveMonthsToBool: (vals) => Number(vals[0]) >= 12,
  firstDefined: (vals) => vals.find(isFilled),
  // Taxpayer + spouse columns of one FTUSA amount; null when nothing positive.
  positiveSum: (vals) => {
    const total = vals.filter(isFilled).reduce((sum, v) => sum + (Number(v) || 0), 0);
    return total > 0 ? Math.round(total * 100) / 100 : null;
  },
  // "TX = Texas" / "2 = Checking" → leading code; plain values pass through.
  selectCode: (vals) => (vals[0] == null ? vals[0] : String(vals[0]).match(/^\s*([A-Z0-9]+)\s*=/i)?.[1] ?? vals[0]),
  // PC "1=yes, 2=no, 3=N/A" inputs: codeIsOne answers the question itself; codeOneOrTwo
  // answers "did it apply" (1 or 2 given, not 3/blank).
  codeIsOne: (vals) => String(vals[0] ?? "").trim() === "1",
  codeOneOrTwo: (vals) => ["1", "2"].includes(String(vals[0] ?? "").trim()),
};

const PC_KEY_BOOL = new Set(["checkboxToBool", "checkboxToBoolInverted", "invertCheckbox", "nonZeroToBool", "nonEmptyToBool", "anyChecked", "twelveMonthsToBool", "codeIsOne", "codeOneOrTwo"]);

export function isPcKeyBoolTransform(name) {
  return PC_KEY_BOOL.has(name);
}

export function isPcKeyTransform(name) {
  return Object.hasOwn(PC_KEY_TRANSFORMS, name ?? "none");
}

// Values extract-pc-dump put under pc-federal-dictionary keys: the repeat item's
// _keyed first, then the return-level profile._keyed.
derive.pcKeyed = (ctx, { keys, transform, enumKey }) => {
  const vals = keys.map((k) => ctx.item?._keyed?.[k] ?? ctx.profile?._keyed?.[k]);
  // Valued dumps only capture filled fields, so an absent gate input means unchecked / zero.
  if (!vals.some((v) => v !== undefined) && !PC_KEY_BOOL.has(transform)) return null;
  const out = PC_KEY_TRANSFORMS[transform ?? "none"](vals);
  if (out === undefined) return null;
  // PC selects show display text ("Daughter"); April enumMaps are keyed by UPPER_SNAKE codes.
  return enumKey && typeof out === "string" ? out.trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_") : out;
};

export function resolveTransform(name, value) {
  const fn = transforms[name];
  if (!fn) throw new Error(`resolvers: unknown transform "${name}"`);
  return fn(value);
}

export function resolveDerive(name, ctx, args) {
  const fn = derive[name];
  if (!fn) throw new Error(`resolvers: unknown derive fn "${name}"`);
  return fn(ctx, args ?? {});
}

export function resolveNavButton(name, ctx, nextItem, args) {
  const fn = navButtons[name];
  if (!fn) throw new Error(`resolvers: unknown navButton fn "${name}"`);
  return fn(ctx, nextItem, args ?? {});
}
