import { keyedByDumpId } from "./apply-rules.js";
import { issuerAddress, money, setByPath, usDateToIso } from "./util.js";

const SCH_A = {
  cash: "field-OSICtrlE254-1389-label",
  mortgage1098: "field-OSICtrlE21-735-label",
  mortgageNot1098: "field-OSICtrlE176-738-label",
  pointsNot1098: "field-OSICtrlE23-741-label",
  realEstate: "field-OSICtrlE15-224-label",
  personalProp: "field-OSICtrlE82-199-label",
};

// Interest tab loan grid (Loans 1–4). "Form" routes a loan to Sch A (blank / "1") or another schedule.
const LOANS = [
  { form: "OSIEdit353-962-963", interest: "field-OSICtrlE349-944-label", points: "field-OSICtrlE347-938-label" },
  { form: "OSIEdit354-965-966", interest: "field-OSICtrlE350-947-label", points: "field-OSICtrlE348-941-label" },
  { form: "OSIEdit376-974-975", interest: "field-OSICtrlE378-983-label", points: "field-OSICtrlE379-986-label" },
  { form: "OSIEdit385-996-997", interest: "field-OSICtrlE387-1005-label", points: "field-OSICtrlE388-1008-label" },
];

const F8283 = {
  donee: "OSIEdit37-16-17",
  description: "OSIEdit8-191",
  date: "OSIEdit1-204",
  fmv: "field-OSIText12-187-221-222",
  acquired: "OSIEdit13-196",
  how: "OSIEdit14-198-199",
  basis: "field-OSIText21-181-233-234",
  method: "OSIEdit15-206-207",
};

const DONEE = {
  name: "OSIEdit210-22",
  street: "OSIEdit201-24",
  city: "OSIEdit196-26",
  state: "OSIEdit205-53-54",
  zip: "OSIEdit206-56",
};

function doneeIndex(pc) {
  const byName = new Map();
  for (const [i] of (pc.pc_items?.f8283_donee ?? []).entries()) {
    const v = (dumpId) => keyedByDumpId(pc, "f8283_donee", dumpId, i);
    const name = v(DONEE.name);
    if (!name) continue;
    const address = issuerAddress({
      street: v(DONEE.street),
      city: v(DONEE.city),
      state: v(DONEE.state),
      zip: v(DONEE.zip),
    });
    byName.set(String(name).trim().toLowerCase(), address);
  }
  return byName;
}

function firstAmt(...vals) {
  for (const v of vals) {
    const n = money(v);
    if (n != null) return n;
  }
  return undefined;
}

function sumAmt(...vals) {
  let total = 0;
  let any = false;
  for (const v of vals) {
    const n = money(v);
    if (n == null) continue;
    total += n;
    any = true;
  }
  return any ? total : undefined;
}

function schALoanInterest(k) {
  const amts = LOANS.filter((l) => {
    const form = String(k(l.form) ?? "").trim();
    return !form || /^1\b/.test(form);
  }).flatMap((l) => [k(l.interest), k(l.points)]);
  return sumAmt(...amts);
}

function aprilEnum(v) {
  if (v == null || v === "") return undefined;
  const s = String(v).replace(/^[A-Z0-9]+\s*=\s*/i, "").trim();
  const code = s.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  return code || undefined;
}

function donorAcquiredDate(v) {
  if (v == null || v === "") return undefined;
  const s = String(v).trim();
  if (s.startsWith("-")) return undefined;
  return usDateToIso(s) !== s ? usDateToIso(s) : undefined;
}

function noncashFrom8283(pc) {
  const donees = doneeIndex(pc);
  const rows = pc.pc_items?.f8283_a ?? [];
  return rows
    .map((item, i) => {
      const v = (dumpId) => keyedByDumpId(pc, "f8283_a", dumpId, i);
      const fmv = money(v(F8283.fmv));
      const description = v(F8283.description);
      const name = v(F8283.donee);
      if (fmv == null && !description && !name) return null;
      const date = v(F8283.date);
      const how = v(F8283.how);
      const method = v(F8283.method);
      const basis = money(v(F8283.basis));
      const acquired = donorAcquiredDate(v(F8283.acquired));
      const address = name ? donees.get(String(name).trim().toLowerCase()) : undefined;
      return {
        ...(name ? { charity_name: name } : {}),
        ...(address ? { address } : {}),
        ...(description ? { property_description: description } : {}),
        ...(fmv != null ? { fmv_amt: fmv } : {}),
        ...(date ? { contribution_date: usDateToIso(date) } : {}),
        ...(acquired ? { donor_acquired_date: acquired } : {}),
        ...(how ? { donor_acquisition_description: aprilEnum(how) } : {}),
        ...(basis != null ? { donor_cost_basis_amt: basis } : {}),
        ...(method ? { fmv_method: aprilEnum(method) } : {}),
      };
    })
    .filter(Boolean);
}

export function convertSchA(pc, april) {
  const a = pc.sch_a ?? {};
  const k = (dumpId) => keyedByDumpId(pc, "sch_a", dumpId);
  const cash = firstAmt(a.cash_contributions, a.gifts_by_cash_check_amt, k(SCH_A.cash));
  const mortgage = firstAmt(
    a.home_mortgage_interest_amt,
    a.mortgage_interest,
    sumAmt(k(SCH_A.mortgage1098), k(SCH_A.mortgageNot1098), k(SCH_A.pointsNot1098)),
    schALoanInterest(k)
  );
  const medical = firstAmt(a.medical_and_dental_expenses_amt, a.medical);
  const realEstate = firstAmt(a.real_estate_taxes_amt, a.real_estate, k(SCH_A.realEstate));
  const personalProp = firstAmt(a.personal_property_taxes_amt, a.personal_property, k(SCH_A.personalProp));
  const gambling = firstAmt(a.gambling_losses_amt, a.gambling_losses);
  const listed = a.noncash_contributions ?? noncashFrom8283(pc);
  const noncash = firstAmt(a.noncash, a.gifts_not_by_cash_check_amt, sumAmt(...listed.map((r) => r.fmv_amt)));

  if (mortgage != null) setByPath(april, "primary.deductions.home_mortgage_interest_amt", mortgage);
  if (medical != null) setByPath(april, "primary.deductions.medical_and_dental_expenses_amt", medical);
  if (realEstate != null) setByPath(april, "primary.deductions.real_estate_taxes_amt", realEstate);
  if (personalProp != null) setByPath(april, "primary.deductions.personal_property_taxes_amt", personalProp);
  if (gambling != null) setByPath(april, "primary.deductions.gambling_losses_amt", gambling);
  if (cash != null) setByPath(april, "primary.charity.gifts_by_cash_check_amt", cash);
  if (noncash != null) setByPath(april, "primary.charity.gifts_not_by_cash_check_amt", noncash);
  if (listed.length) setByPath(april, "primary.charity.noncash_contributions", listed);
  if ([mortgage, medical, realEstate, personalProp, gambling, cash, noncash].some((n) => n != null) || listed.length) {
    setByPath(april, "household.household_income_tax_summary.federal.standard_deduction.is_forcing_itemized_deductions", true);
  }
}
