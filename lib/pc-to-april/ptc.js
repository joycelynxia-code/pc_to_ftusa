import { filled, money, newId } from "./util.js";

// PC Part III columns A/B/C per month → April SparseLists (index 0 = Jan).
const MONTHS = [
  ["21_january", "21_january_2", "21_january_3"],
  ["22_february", "22_february_2", "22_february_3"],
  ["23_march", "23_march_2", "23_march_3"],
  ["24_april", "24_april_2", "24_april_3"],
  ["25_may", "25_may_2", "25_may_3"],
  ["26_june", "26_june_2", "26_june_3"],
  ["27_july", "27_july_2", "27_july_3"],
  ["28_august", "28_august_2", "28_august_3"],
  ["29_september", "29_september_2", "29_september_3"],
  ["30_october", "30_october_2", "30_october_3"],
  ["31_november", "31_november_2", "31_november_3"],
  ["32_december", "32_december_2", "32_december_3"],
];

function has1095a(row) {
  if (!row) return false;
  if (row._keyed && Object.values(row._keyed).some(filled)) return true;
  return Object.entries(row).some(([k, v]) => k !== "_keyed" && k !== "_id" && filled(v));
}

function f1095aRows(pc) {
  const rows = pc.f1095a?.length ? pc.f1095a : (pc.pc_items?.f1095a ?? []);
  return rows.filter(has1095a);
}

function keyed(row, key) {
  return row?._keyed?.[key];
}

function monthAmount(row, colA, colRest) {
  const key = colRest
    ? `f1095a.monthly_enrollment.${colA}.${colRest}`
    : `f1095a.monthly_enrollment.${colA}`;
  return money(keyed(row, key));
}

function monthlyLists(row) {
  const monthly_premiums = Array(12).fill(null);
  const second_lowest_cost_silver_plan_premium = Array(12).fill(null);
  const monthly_advance_premium_tax_credit = Array(12).fill(null);
  MONTHS.forEach(([colA, colB, colC], i) => {
    const prem = monthAmount(row, colA);
    const slcsp = monthAmount(row, colA, colB);
    const aptc = monthAmount(row, colA, colC);
    if (prem != null) monthly_premiums[i] = prem;
    if (slcsp != null) second_lowest_cost_silver_plan_premium[i] = slcsp;
    if (aptc != null) monthly_advance_premium_tax_credit[i] = aptc;
  });
  return { monthly_premiums, second_lowest_cost_silver_plan_premium, monthly_advance_premium_tax_credit };
}

export function convertPtc(pc, april) {
  const forms = f1095aRows(pc).map((row, i) => {
    const policy = keyed(row, "f1095a.recipient_information.2_marketplace_assigned_policy_number");
    const marketplace = keyed(row, "f1095a.recipient_information.1_marketplace_identifier");
    return {
      _id: newId("f1095a", i),
      _keyed: row._keyed,
      account_number: policy != null && policy !== "" ? String(policy) : undefined,
      recipient_information: {
        spouse_is_recipient: keyed(row, "f1095a.recipient_information.spouse_is_recipient") === true,
        "1_marketplace_identifier": marketplace,
        "2_marketplace_assigned_policy_number": policy,
      },
      ...monthlyLists(row),
    };
  });
  if (!forms.length) return forms;
  april.primary ??= {};
  april.primary.ptc_premium_tax_credit ??= {};
  april.primary.ptc_premium_tax_credit.f1095a_forms = forms;
  return forms;
}
