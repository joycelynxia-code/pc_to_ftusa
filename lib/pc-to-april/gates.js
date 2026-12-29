import { getByPath, money, setByPath } from "./util.js";

// FTUSA only opens a screen when its gate is truthy. setSectionFlags runs before applyRules,
// so values that rules (or later modules) fill need their gates opened here. Gates only ever go
// true — and only when the value they unlock is present.

const PEOPLE = ["primary", "spouse"];
const positive = (v) => (money(v) ?? 0) > 0;
const openGate = (obj, path) => {
  if (getByPath(obj, path) !== true) setByPath(obj, path, true);
};

function iraGates(april) {
  let any = false;
  for (const p of PEOPLE) {
    const person = april[p];
    if (!person) continue;
    const pc = person.retirement?.plan_contributions ?? {};
    const f8606 = person.retirement?.form_8606 ?? {};
    if (positive(pc.trad_py_excess_contributions_amt)) openGate(person, "retirement.plan_contributions.is_trad_py_excess_contributions");
    if (positive(pc.roth_py_excess_contributions_amt)) openGate(person, "retirement.plan_contributions.is_roth_py_excess_contributions");
    if (positive(f8606.traditional_iras_basis_amt)) openGate(person, "retirement.form_8606.is_prior_nondeductible_contribution");
    any ||= [
      pc.traditional_ira_amount,
      pc.roth_ira_amount,
      pc.trad_py_excess_contributions_amt,
      pc.roth_py_excess_contributions_amt,
      pc.py_conversions_nontaxable_amt,
      f8606.ctyplus1_contribution_amt,
      f8606.traditional_iras_basis_amt,
    ].some(positive);
  }
  if (any) openGate(april, "primary.life_events.sections_used.is_ira_contributions_selected");
}

// FTUSA's hasHsa honors is_archer_msa_or_hsa first; setSectionFlags may have set is_hsa_selected false.
function hsaGates(april) {
  let any = false;
  for (const p of PEOPLE) {
    const hsa = april[p]?.health_medicare_savings_accounts;
    if (!positive(hsa?.excess_contributions_withdrawn_amount)) continue;
    openGate(april[p], "health_medicare_savings_accounts.is_archer_msa_or_hsa");
    any = true;
  }
  if (any) openGate(april, "primary.life_events.sections_used.is_hsa_selected");
}

function rothConversionGates(april) {
  for (const form of april.form_staging_data?.retirement?.f1099r_forms ?? []) {
    if (positive(form.backdoor_roth_amt)) openGate(form, "is_backdoor_roth_rollover");
  }
}

export function applyGates(pc, april) {
  iraGates(april);
  hsaGates(april);
  rothConversionGates(april);
  return april;
}
