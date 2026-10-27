// Shared FTUSA concept slugs + repeat inference. Used by the dictionary
// builder and by other sources' binders (../pc_to_ftusa) so a field's concept is the same in both.

const STATE_NAMES = [
  "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado",
  "Connecticut", "Delaware", "Florida", "Georgia", "Hawaii", "Idaho",
  "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky", "Louisiana",
  "Maine", "Maryland", "Massachusetts", "Michigan", "Minnesota",
  "Mississippi", "Missouri", "Montana", "Nebraska", "Nevada",
  "New Hampshire", "New Jersey", "New Mexico", "New York",
  "North Carolina", "North Dakota", "Ohio", "Oklahoma", "Oregon",
  "Pennsylvania", "Rhode Island", "South Carolina", "South Dakota",
  "Tennessee", "Texas", "Utah", "Vermont", "Virginia", "Washington",
  "West Virginia", "Wisconsin", "Wyoming",
];

const STATE_ABBREV_RE = /^(AL|AK|AZ|AR|CA|CO|CT|DC|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/;
const STATE_ABBREV_ANYWHERE = /\b(AL|AK|AZ|AR|CA|CO|CT|DC|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/;

const REPEAT_FROM_ITEMS = [
  [/form_staging_data\.jobs/, "w2"],
  [/related_parties/, "dependent"],
  [/f1099r_forms|\bf1099r\b/, "f1099r"],
  [/reportedW2gForms/, "w2g"],
  [/f1095aForms/, "f1095a"],
  [/stateRefund1099gForms/, "state_refund"],
  [/educational_expenses|\bf1098t\b/, "education"],
  [/energyCreditHomes/, "energy_home"],
  [/energyCreditEnablingProperty/, "energy_enabling"],
  [/energyCreditImprovements/, "energy_improvement"],
  [/caregivers/, "childcare_provider"],
  [/scheduleEItems/, "schedule_e"],
  [/scheduleCBusinesses|schedule_c_businesses|\bsch_c\b/, "schedule_c"],
  [/partnershipK1Forms/, "k1_partnership"],
  [/sCorpK1Forms/, "k1_s_corp"],
  [/scheduleCVehicles/, "schedule_c_vehicle"],
  [/depreciation\.assets/, "depreciable_asset"],
  [/f1099nec_forms|f1099misc_forms|\bf1099misc\b/, "f1099nec_misc"],
  [/home_business/, "home_office"],
  [/noncashContributionForCurrentOrg/, "noncash_charity_item"],
  [/noncashContributions/, "noncash_charity"],
  [/f1099gForms/, "f1099g"],
  [/home_mortgage_interest/, "f1098"],
  [/groupInvestmentAccountVisits/, "investment_account"],
  [/k1FormsWithPositiveAmount/, "k1"],
  [/f1099div/, "f1099div"],
];

const REPEAT_FROM_TITLE = [
  [/W-2(?!G)|Tips and Overtime|Nonqualified Plan|Employee Stock|Statutory Employee|SDI \/ SUI|Duplicate State Tax|Duplicate Local Tax/, "w2"],
  [/Dependent|Qualifying Children|Student Dependent|Dependent Custody|Supported a Home|Dependent Income|Dependent Help|Dependent Filing/, "dependent"],
  [/1099-R|Retirement Income|Roth Conversion|Inherited IRA|Distribution Rollover|Required Minimum|Qualified Charitable Distribution|10 Percent Penalty|Distribution Repayment/, "f1099r"],
  [/1099-INT|Interest Income/, "f1099int"],
  [/1099-DIV|Dividend Income/, "f1099div"],
  [/Stock or Investment Sale|Wash Sale|Qualified Opportunity Fund|Type of Stock/, "investment_sale"],
  [/W-2G|Gambling/, "w2g"],
  [/1095-A|Marketplace/, "f1095a"],
  [/1099-G|Unemployment|State or Local Tax Refund|Taxable State Refund/, "f1099g"],
  [/1098-T|Student Information|College or School|Tuition|Pell Grant|Education Credit|Choose Students|Your Students/, "education"],
  [/1098-E|Student Loan Interest/, "f1098e"],
  [/Form 1099-NEC|Form 1099-MISC|Type of 1099|1099-NEC Entry|1099-Misc Entry|Your 1099-NEC/, "f1099nec_misc"],
  [/Child Care Provider|Child Care Dependent|Child Care Expenses/, "childcare"],
  [/Schedule C|Business Income \(Schedule C\)|Your Business$|Basic Business Information|Business Expenses|Home Office|Entire Home|Multiple Offices|Section 179|Self-Employ|Inventory and Cost|Qualified Business Income/, "schedule_c"],
  [/Vehicle|Car Loan Interest/, "schedule_c_vehicle"],
  [/Depreciable Asset|Asset Depreciation|Prior Depreciation|Bonus Depreciation/, "depreciable_asset"],
  [/Schedule E|Rental Income|Rental Expenses|Days Rented|Real Estate Professional|Personal Use of Rental|Vacation Home/, "schedule_e"],
  [/Partnership or LLC|Partnership /, "k1_partnership"],
  [/S Corporation/, "k1_s_corp"],
  [/1098\)|Mortgage Interest|Average Mortgage|More Loan Information/, "f1098"],
  [/Charitable Organization|Noncash Charitable|Donations to Charities/, "charity"],
  [/HSA|Health Savings/, "hsa"],
  [/IRA |IRA$|Roth IRA|Traditional IRA/, "ira"],
  [/SSA-1099|Social Security Benefits/, "ssa1099"],
  [/Energy Credit|Water Heater|Heat Pump|Furnace|Air Conditioner|Biomass|Insulation|Energy Star|Fuel Cell|Home Energy Audit|Enabling Property/, "energy_credit"],
];

const PATH_ALIASES = [
  [/^primary\.basic_info\.name\./, "taxpayer."],
  [/^spouse\.basic_info\.name\./, "spouse."],
  [/^primary\.identification\.ssn_social_security_number$/, "taxpayer.ssn"],
  [/^spouse\.identification\.ssn_social_security_number$/, "spouse.ssn"],
  [/^primary\.basic_info\.age\.birth_date$/, "taxpayer.date_of_birth"],
  [/^spouse\.basic_info\.age\.birth_date$/, "spouse.date_of_birth"],
  [/^primary\.basic_info\.occupation$/, "taxpayer.occupation"],
  [/^spouse\.basic_info\.occupation$/, "spouse.occupation"],
  [/^primary\.address\.residency_address\./, "taxpayer.address."],
  [/^spouse\.address\.residency_address\./, "spouse.address."],
  [/^primary\.basic_info\.person_claimed_as_dependent_check\./, "taxpayer."],
  [/^spouse\.basic_info\.person_claimed_as_dependent_check\./, "spouse."],
  [/^primary\.elections_and_disallowances\.is_presidential_election_fund_donation$/, "taxpayer.presidential_election_fund"],
  [/^spouse\.elections_and_disallowances\.is_presidential_election_fund_donation$/, "spouse.presidential_election_fund"],
  [/^primary\.basic_info\.tax_situation_indicators\.is_blind$/, "taxpayer.is_blind"],
  [/^spouse\.basic_info\.tax_situation_indicators\.is_blind$/, "spouse.is_blind"],
  [/^household\.filing_status\.federal$/, "household.filing_status"],
  [/^w2_info\.input_form_addressing_info\.issuer\.tin_tax_identification_number$/, "employer.ein"],
  [/^w2_info\.input_form_addressing_info\.issuer\.name$/, "employer.name"],
  [/^w2_info\.input_form_addressing_info\.issuer\.address\./, "employer.address."],
  [/^w2_info\./, ""],
  [/^input_form_addressing_info\.issuer\.tin_tax_identification_number$/, "payer.ein"],
  [/^input_form_addressing_info\.issuer\.name$/, "payer.name"],
  [/^input_form_addressing_info\.issuer\.address\./, "payer.address."],
  [/^input_form_addressing_info\.recipients$/, "owner"],
  [/^basic_info\.name\./, ""],
  [/^basic_info\./, ""],
  [/^identification\.ssn_social_security_number$/, "ssn"],
  [/^primary\.other_deductions_and_credits\.energy_credit\./, ""],
  [/^primary\.other_deductions_and_credits\./, ""],
  [/^primary\./, "taxpayer."],
  [/^spouse\./, "spouse."],
];

const ID_CONCEPTS = {
  is_tp_dead: "taxpayer.is_deceased",
  is_sp_dead: "spouse.is_deceased",
  is_tp_nonresident_alien: "taxpayer.is_nonresident_alien",
  is_sp_nonresident_alien: "spouse.is_nonresident_alien",
  zip_plus: "taxpayer.address.zip_plus4",
  is_temp_tp_dep: "taxpayer.could_be_claimed_as_dependent",
  is_tp_claimed: "taxpayer.was_claimed_as_dependent",
  is_temp_sp_dep: "spouse.could_be_claimed_as_dependent",
  is_sp_claimed: "spouse.was_claimed_as_dependent",
  screen_file_status: "household.filing_status",
  temp_file_state_code: "household.resident_state",
  is_res_state: "household.address_is_filing_state",
  ts_flag: "owner",
  // Shares April path gifts_by_cash with the is_calculate_cash_cont radio; the amount needs its own concept.
  temp_cash_cont: "charity.cash_contributions_amount",
  "is_address_changed_0": "taxpayer.address_changed",
  "entry_method-M": "ui.entry_method",
  "is_standard-S": "ui.standard_copy",
  "is_corrected-2": "ui.not_corrected",
};

function itemsKey(items) {
  if (!items) return "";
  return [items.path, items.fn, items.source].filter(Boolean).join(" ");
}

export function repeatFromItems(items) {
  const key = itemsKey(items);
  if (!key) return null;
  for (const [re, name] of REPEAT_FROM_ITEMS) {
    if (re.test(key)) return name;
  }
  return null;
}

function repeatFromTitle(title) {
  for (const [re, name] of REPEAT_FROM_TITLE) {
    if (re.test(title)) return name;
  }
  return null;
}

function repeatFromApril(path) {
  if (!path) return null;
  if (path.startsWith("w2_info.") || path === "w2_info") return "w2";
  return null;
}

function variantRepeat(title, variant, screenRepeat) {
  return (
    repeatFromItems(variant.items) ||
    repeatFromItems(variant.itemScope) ||
    screenRepeat?.get(title) ||
    null
  );
}

export function inferRepeat(title, variant, subRepeatName, aprilPath, screenRepeat) {
  if (subRepeatName) {
    const parent = repeatFromTitle(title) ?? variantRepeat(title, variant, screenRepeat) ?? "item";
    return `${parent}.${subRepeatName}`;
  }
  // Form title (1099-DIV, 1098-T) beats the parent hub grouping
  // (investment_account) so entry-form bindings stay on the form concept.
  return repeatFromTitle(title) ?? variantRepeat(title, variant, screenRepeat) ?? repeatFromApril(aprilPath);
}

export function applyAliases(path) {
  if (!path) return null;
  let out = path;
  for (const [re, repl] of PATH_ALIASES) {
    if (re.test(out)) {
      out = out.replace(re, repl);
      break;
    }
  }
  return out.replace(/_amt$/, "").replace(/_check$/, "");
}

export function slugFromId(id) {
  return String(id || "")
    .replace(/\{i1?\}/g, "")
    .replace(/-\d+$/, "")
    .replace(/_e$/, "")
    .replace(/_0$/, "");
}

export function radioStem(id) {
  return String(id || "").replace(/-[A-Za-z0-9]+$/, "");
}

export function fieldKey(field) {
  const f = field.ftusa ?? {};
  if (f.id) return f.id;
  if (f.idTemplate) return f.idTemplate;
  if (f.idPattern) return f.idPattern;
  if (f.idByIndex?.length) return f.idByIndex[0];
  if (f.trueId) return radioStem(f.trueId);
  if (field.enumMap) {
    const first = Object.values(field.enumMap)[0];
    return first ? radioStem(first) : null;
  }
  return null;
}

export function allDomIds(field) {
  const f = field.ftusa ?? {};
  const ids = [];
  if (f.id) ids.push(f.id);
  if (f.idTemplate) ids.push(f.idTemplate);
  if (f.trueId) ids.push(f.trueId);
  if (f.falseId) ids.push(f.falseId);
  if (f.idByIndex) ids.push(...f.idByIndex);
  if (field.enumMap) ids.push(...Object.values(field.enumMap).filter((v) => typeof v === "string"));
  return [...new Set(ids)];
}

function withRepeat(concept, repeat) {
  if (!concept) return repeat ? `${repeat}.${slugFromId(concept)}` : concept;
  if (!repeat) return concept;
  if (/^(taxpayer|spouse|household|dependent|ui)\./.test(concept)) return concept;
  if (concept.startsWith(`${repeat}.`)) return concept;
  return `${repeat}.${concept}`;
}

function conceptFromDerived(field, repeat, stem) {
  const { fn, args = {} } = field.derivedFrom;
  if (fn === "arrayElementField") {
    const leaf = args.field || args.arrayPath;
    if (leaf) return withRepeat(applyAliases(leaf), repeat);
  }
  if (fn === "labeledDependentField" && args.path) return withRepeat(args.path, "dependent");
  if (fn === "k1AmountByCode" && args.code) {
    return withRepeat(String(args.code).replace(/^CODE_/, "").toLowerCase(), repeat ?? "k1");
  }
  if (fn === "ownerFlagForRecipients" || fn === "pcOwnerFlag" || fn === "ownerFlagForPersonId") {
    return withRepeat("owner", repeat);
  }
  if (fn === "firstArrayItemAtPath" && args.itemPath) return withRepeat(applyAliases(args.itemPath), repeat);
  // primary|spouse fallbacks share one fn; the first path tells the fields apart.
  if (fn === "firstDefinedAtPaths" && args.paths?.[0]) return withRepeat(applyAliases(args.paths[0]), repeat);
  if ((fn === "anyItemFieldTrue" || fn === "countItemFieldTrue") && args.itemPath) {
    return withRepeat(applyAliases(args.itemPath), repeat);
  }
  const slug = fn.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase();
  return withRepeat(slug, repeat) || stem;
}

export function conceptFor(field, repeat, key) {
  const stem = slugFromId(key);
  if (ID_CONCEPTS[key] || ID_CONCEPTS[stem]) {
    return ID_CONCEPTS[key] || ID_CONCEPTS[stem];
  }
  if (field.april) {
    const aliased = applyAliases(field.april);
    if (!aliased) return withRepeat(stem, repeat);
    return withRepeat(aliased, repeat);
  }
  if (field.derivedFrom?.fn) return conceptFromDerived(field, repeat, stem);
  return withRepeat(stem, repeat);
}

export function seedScreenRepeats(fieldsMapping) {
  const screenRepeat = new Map();
  for (const [title, variants] of Object.entries(fieldsMapping)) {
    if (!Array.isArray(variants) || title.startsWith("_")) continue;
    for (const variant of variants) {
      const r =
        repeatFromItems(variant.items) ||
        repeatFromItems(variant.itemScope) ||
        (variant.loop ? repeatFromTitle(title) : null);
      if (!r) continue;
      screenRepeat.set(title, r);
      for (const child of variant.entryScreens ?? []) screenRepeat.set(child, r);
      if (variant.entryScreen) screenRepeat.set(variant.entryScreen, r);
    }
  }
  for (const [title, variants] of Object.entries(fieldsMapping)) {
    if (!Array.isArray(variants) || title.startsWith("_")) continue;
    for (const variant of variants) {
      if (variant.followUpUntil && screenRepeat.has(variant.followUpUntil) && !screenRepeat.has(title)) {
        screenRepeat.set(title, screenRepeat.get(variant.followUpUntil));
      }
    }
  }
  return screenRepeat;
}

export function fieldConcept(title, variant, field, screenRepeat) {
  const key = fieldKey(field);
  if (!key) return null;
  const repeat = inferRepeat(title, variant, null, field.april, screenRepeat);
  return conceptFor(field, repeat, key);
}

export { STATE_NAMES, STATE_ABBREV_RE, STATE_ABBREV_ANYWHERE };
