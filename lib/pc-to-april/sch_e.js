import { keyedByDumpId } from "./apply-rules.js";
import { issuerAddress, money, selectCode, usDateToIso } from "./util.js";

const SCH_E = {
  name: "OSIEdit1-22",
  street: "OSIEdit212-24",
  city: "OSIEdit9-26",
  state: "OSIEdit85-46-47",
  zip: "OSIEdit86-49",
  type: "OSIEdit97-28-29",
  daysRented: "field-OSIText64-10-82-83",
  daysPersonal: "field-OSIText65-1100-1204-1205",
  taxpayer: "OSIRadioButton1-166",
  spouse: "OSIRadioButton2-169",
  joint: "OSIRadioButton3-172",
  file1099: "OSIEdit227-130",
  realtor: "OSICheckBox1-138",
  income: "field-OSICtrlE21-298-label",
  advertising: "field-OSICtrlE28-367-label",
  cleaning: "field-OSICtrlE31-379-label",
  commissions: "field-OSICtrlE32-385-label",
  insurance: "field-OSICtrlE34-397-label",
  legal: "field-OSICtrlE35-403-label",
  management: "field-OSICtrlE37-415-label",
  mortgage: "field-OSICtrlE92-599-label",
  repairs: "field-OSICtrlE44-445-label",
  supplies: "field-OSICtrlE45-451-label",
  taxes: "field-OSICtrlE46-668-label",
  utilities: "field-OSICtrlE49-463-label",
  otherExpenses: "field-OSICtrlE51-475-label",
  miscellaneous: "field-OSICtrlE38-421-label",
  other: "field-OSICtrlE40-586-label",
  other2: "field-OSICtrlE47-674-label",
  pest: "field-OSICtrlE42-433-label",
  sstb: "OSICheckBox5-1877",
  qbiOverride: "field-OSIText223-1851-1886-1887",
  qbiWages: "field-OSIText206-1853-1888-1889",
  qbiUbia: "field-OSIText92-1855-1890-1891",
};

const F4562 = {
  description: "OSIEdit48-60",
  form: "OSIEdit2-103-104",
  activity: "OSIEdit18-135",
  date: "OSIEdit152-139",
  cost: "field-OSICtrlE6-221-label",
  method: "OSIEdit8-233",
  prior: "field-OSICtrlE12-253-label",
  section179: "field-OSICtrlE7-227-label",
};

const RENTAL_TYPE = {
  1: "SINGLE_FAMILY",
  2: "MULTI_FAMILY",
  3: "VACATION_SHORT_TERM",
  4: "COMMERCIAL",
  5: "LAND",
  7: "SELF_RENTAL",
  8: "OTHER",
};

function keyed(pc, form, dumpId, index) {
  const item = index != null ? keyedByDumpId(pc, form, dumpId, index) : undefined;
  return item !== undefined ? item : keyedByDumpId(pc, form, dumpId);
}

function rentalType(v) {
  if (v == null || v === "") return undefined;
  const code = selectCode(v);
  if (RENTAL_TYPE[code]) return RENTAL_TYPE[code];
  const s = String(v).toUpperCase();
  if (/VACATION|SHORT/.test(s)) return "VACATION_SHORT_TERM";
  if (/MULTI/.test(s)) return "MULTI_FAMILY";
  if (/SINGLE/.test(s)) return "SINGLE_FAMILY";
  if (/COMMERCIAL/.test(s)) return "COMMERCIAL";
  if (/\bLAND\b/.test(s)) return "LAND";
  if (/SELF/.test(s)) return "SELF_RENTAL";
  if (/OTHER/.test(s)) return "OTHER";
  return undefined;
}

function propertyOwner(row, v) {
  if (row.owner === "spouse" || v(SCH_E.spouse) === true) return "SPOUSE";
  if (row.owner === "joint" || v(SCH_E.joint) === true) return "BOTH";
  return "PRIMARY";
}

function file1099(v) {
  const code = String(selectCode(v) ?? v ?? "").trim();
  if (code === "1") return { is_f1099_payments_made: true, is_f1099_filed: true };
  if (code === "2") return { is_f1099_payments_made: true, is_f1099_filed: false };
  return {};
}

function otherRows(v) {
  return [
    ["Miscellaneous", v(SCH_E.miscellaneous)],
    ["Other", v(SCH_E.other)],
    ["Other", v(SCH_E.other2)],
    ["Pest control", v(SCH_E.pest)],
    ["Other expenses", v(SCH_E.otherExpenses)],
  ]
    .map(([desc, amt]) => ({ desc, amt: money(amt) }))
    .filter((row) => row.amt != null);
}

function activityKey(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function depLife(s) {
  const m = String(s ?? "").match(/(\d+(?:\.\d+)?)\s*-?\s*year/i);
  if (!m) return undefined;
  return m[1] === "27.5" ? "VALUE_27_5" : `VALUE_${m[1].replace(".", "_")}`;
}

function depMethod(v) {
  const s = String(v ?? "");
  const code = selectCode(v);
  if (code === "99" || /land|no depreciation/i.test(s)) return null;
  const method = /\bSL\b|straight/i.test(s) ? "SL" : /MACRS/i.test(s) ? "MACRS" : undefined;
  return { depreciation_method: method, depreciable_life: depLife(s) };
}

function isSchE4562(form) {
  const s = String(form ?? "");
  return selectCode(form) === "3" || /schedule e|rental/i.test(s);
}

function schERows(pc) {
  if (pc.sch_e?.length) return pc.sch_e;
  return (pc.pc_items?.sch_e ?? []).map((item, i) => {
    const v = (dumpId) => keyed(pc, "sch_e", dumpId, i);
    return {
      rental_name: v(SCH_E.name),
      address: {
        street: v(SCH_E.street),
        city: v(SCH_E.city),
        state: v(SCH_E.state),
        zip: v(SCH_E.zip),
      },
      rental_type: v(SCH_E.type),
      num_days_rented: v(SCH_E.daysRented),
      num_days_personal: v(SCH_E.daysPersonal),
      owner: v(SCH_E.spouse) === true ? "spouse" : v(SCH_E.joint) === true ? "joint" : "taxpayer",
      income: v(SCH_E.income),
      is_realtor: v(SCH_E.realtor) === true,
      expenses: {
        advertising: v(SCH_E.advertising),
        cleaning: v(SCH_E.cleaning),
        commissions: v(SCH_E.commissions),
        insurance: v(SCH_E.insurance),
        legal: v(SCH_E.legal),
        management: v(SCH_E.management),
        mortgage: v(SCH_E.mortgage),
        repairs: v(SCH_E.repairs),
        supplies: v(SCH_E.supplies),
        taxes: v(SCH_E.taxes),
        utilities: v(SCH_E.utilities),
      },
      _keyed: item._keyed,
    };
  });
}

function assetsFor(pc, rental, propertyCount) {
  const rows = pc.pc_items?.f4562 ?? [];
  const schEIdx = [];
  for (let i = 0; i < rows.length; i++) {
    if (isSchE4562(keyed(pc, "f4562", F4562.form, i))) schEIdx.push(i);
  }
  const want = activityKey(rental.rental_name);
  let use = schEIdx;
  if (want && propertyCount > 1) {
    const matched = schEIdx.filter((i) => {
      const activity = activityKey(keyed(pc, "f4562", F4562.activity, i));
      return activity && (activity === want || activity.includes(want) || want.includes(activity));
    });
    if (!matched.length) return [];
    use = matched;
  }
  return use
    .map((i) => {
      const v = (dumpId) => keyed(pc, "f4562", dumpId, i);
      const method = depMethod(v(F4562.method));
      if (method === null) return null;
      const cost = money(v(F4562.cost));
      const description = v(F4562.description);
      if (cost == null && !description) return null;
      const date = v(F4562.date);
      const prior = money(v(F4562.prior));
      const section179 = money(v(F4562.section179));
      return {
        description,
        cost_of_asset_amt: cost,
        ...(date ? { date_placed_in_service: usDateToIso(date) } : {}),
        ...(prior != null ? { accumulated_depreciation_amt: prior } : {}),
        ...(section179 != null ? { elected_section_179_amt: section179 } : {}),
        ...method,
      };
    })
    .filter(Boolean);
}

function hasRequired(item) {
  return Boolean(item.address?.address_line_1) && (money(item.income?.income_amt) != null || item.rental_name);
}

export function convertSchE(pc, april) {
  const rows = schERows(pc);
  const items = rows
    .map((row, i) => {
      const v = (dumpId) => keyed(pc, "sch_e", dumpId, i);
      const addr = issuerAddress(row.address ?? {});
      const income = money(row.income ?? row.income_amt ?? v(SCH_E.income));
      const expenses = row.expenses ?? {};
      const other = otherRows(v);
      const owner = propertyOwner(row, v);
      const item = {
        rental_name: row.rental_name ?? v(SCH_E.name),
        rental_type: rentalType(row.rental_type ?? v(SCH_E.type)),
        property_owner: owner,
        ...(addr ? { address: addr } : {}),
        num_days_rented: money(row.num_days_rented ?? v(SCH_E.daysRented)),
        num_days_personal: money(row.num_days_personal ?? v(SCH_E.daysPersonal)),
        is_realtor_material_participant: row.is_realtor === true || v(SCH_E.realtor) === true,
        ...file1099(v(SCH_E.file1099)),
        income: income != null ? { income_amt: income } : undefined,
        expenses: {
          advertising_amt: money(expenses.advertising ?? v(SCH_E.advertising)),
          cleaning_and_maintenance_amt: money(expenses.cleaning ?? v(SCH_E.cleaning)),
          commissions_amt: money(expenses.commissions ?? v(SCH_E.commissions)),
          insurance_amt: money(expenses.insurance ?? v(SCH_E.insurance)),
          legal_and_professional_service_amt: money(expenses.legal ?? v(SCH_E.legal)),
          management_fees_amt: money(expenses.management ?? v(SCH_E.management)),
          repairs_amt: money(expenses.repairs ?? v(SCH_E.repairs)),
          supplies_expense_amt: money(expenses.supplies ?? v(SCH_E.supplies)),
          taxes_amt: money(expenses.taxes ?? v(SCH_E.taxes)),
          utilities_amt: money(expenses.utilities ?? v(SCH_E.utilities)),
          interest: { mortgage_interest_paid_amt: money(expenses.mortgage ?? v(SCH_E.mortgage)) },
          ...(other.length ? { other_expenses: other } : {}),
        },
        _keyed: row._keyed ?? pc.pc_items?.sch_e?.[i]?._keyed,
      };
      const qbiFlag = row._keyed?.["sch_e.qual_bus_inc_deduction.qualified_business.business_is_a_qualified_trade_or_business_1_yes"];
      const sstb = v(SCH_E.sstb) === true
        || row._keyed?.["sch_e.qual_bus_inc_deduction.qualified_business.specified_service_trade_or_business_sstb"] === true;
      if (sstb) {
        item.qualified_business_income_deduction_info = { ...(item.qualified_business_income_deduction_info ?? {}), qbi_category: "SSTB" };
      } else if (qbiFlag === 0 || qbiFlag === 2 || qbiFlag === false) {
        item.qualified_business_income_deduction_info = { ...(item.qualified_business_income_deduction_info ?? {}), qbi_category: "NONE" };
      } else if (!item.qualified_business_income_deduction_info?.qbi_category) {
        item.qualified_business_income_deduction_info = { ...(item.qualified_business_income_deduction_info ?? {}), qbi_category: "QBI" };
      }
      const assets = assetsFor(pc, item, rows.length);
      if (assets.length) {
        item.depreciation = { assets };
        item.is_business_depreciable_assets = true;
      }
      return item;
    })
    .filter(hasRequired);

  april.form_staging_data ??= {};
  april.form_staging_data.schedule_e_items = items;
  if (items.length) {
    april.primary ??= {};
    april.primary.rentals ??= {};
    april.primary.rentals.is_rental_property = true;
    if (items.some((r) => r.property_owner === "SPOUSE" || r.property_owner === "BOTH")) {
      april.spouse ??= {};
      april.spouse.rentals ??= {};
      april.spouse.rentals.is_rental_property = true;
    }
  }
  return items;
}
