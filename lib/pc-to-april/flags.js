import { filled, getByPath, money } from "./util.js";

function hasAmt(...vals) {
  return vals.some((v) => money(v) != null && Number(v) !== 0);
}

function hasCoverage(v) {
  return v === "FAMILY" || v === "SELF_ONLY" || v === "1" || v === 1 || v === "2" || v === 2;
}

function hasHsa(acct) {
  if (!acct || typeof acct !== "object") return false;
  if (acct.is_archer_msa_or_hsa === true) return true;
  if (hasCoverage(acct.full_year_coverage) || hasCoverage(acct.coverage) || hasCoverage(acct.coverage_spouse)) return true;
  return hasAmt(
    acct.taxpayer_contributions,
    acct.taxpayer_contributions_amount,
    acct.qualified_medical,
    acct.qualified_medical_expenses_paid_from_h_s_a,
    acct.value_year_end,
    acct.value_of_hsaas_of_year_end,
    acct.distributions,
    acct.allocable_share,
    acct.spouse_allocable_share,
    acct.allocable_share_of_limitation_amt,
    ...((acct.f1099sa ?? []).map((f) => f.gross_distribution))
  );
}

function ssaForms(april) {
  return [...(april.primary?.retirement?.fssa1099_forms ?? []), ...(april.spouse?.retirement?.fssa1099_forms ?? [])];
}

export function setSectionFlags(pc, april) {
  const used = {};
  used.is_wages_selected = (pc.w2 ?? []).length > 0;
  used.is_self_employment_selected = (april.form_staging_data?.schedule_c_businesses ?? pc.sch_c ?? []).length > 0;
  used.is_investment_income_selected = (pc.f1099int ?? []).length + (pc.f1099div ?? []).length + (pc.f1099b ?? []).length > 0;
  used.is_retirement_distributions_1099r_selected = (pc.f1099r ?? []).length > 0;
  used.is_k1_selected = (pc.form_staging_data?.k1_related?.k1_forms ?? []).length > 0;
  used.is_educational_expenses_selected = (pc.f1098t ?? []).some((t) => filled(t.qualified_tuition_and_fees) || filled(t.institution_name));
  used.is_charitable_contributions_selected = hasAmt(
    pc.sch_a?.cash_contributions,
    pc.sch_a?.gifts_by_cash_check_amt,
    pc.sch_a?.noncash,
    april.primary?.charity?.gifts_by_cash_check_amt,
    april.primary?.charity?.gifts_not_by_cash_check_amt
  ) || (april.primary?.charity?.noncash_contributions ?? []).length > 0;
  used.is_mortgage_expenses_selected = hasAmt(
    pc.sch_a?.home_mortgage_interest_amt,
    pc.sch_a?.mortgage_interest,
    april.primary?.deductions?.home_mortgage_interest_amt
  );
  used.is_medical_dental_expenses_selected = hasAmt(
    pc.sch_a?.medical_and_dental_expenses_amt,
    pc.sch_a?.medical,
    april.primary?.deductions?.medical_and_dental_expenses_amt
  );
  used.is_real_estate_personal_prop_taxes_selected = hasAmt(
    pc.sch_a?.real_estate_taxes_amt,
    pc.sch_a?.personal_property_taxes_amt,
    pc.sch_a?.taxes,
    april.primary?.deductions?.real_estate_taxes_amt,
    april.primary?.deductions?.personal_property_taxes_amt
  );
  used.is_ira_contributions_selected = hasAmt(
    pc.adjustments?.ira,
    pc.adjustments?.traditional_ira,
    april.primary?.retirement?.plan_contributions?.traditional_ira_amount,
    april.spouse?.retirement?.plan_contributions?.traditional_ira_amount
  );
  used.is_student_loan_expenses_selected = hasAmt(
    pc.adjustments?.student_loan_interest,
    april.primary?.student_loans?.f1098e_form?.student_loan_interest_paid,
    april.spouse?.student_loans?.f1098e_form?.student_loan_interest_paid
  );
  used.is_educator_expenses_selected = hasAmt(
    pc.adjustments?.educator_expenses,
    april.primary?.educator_expense_deductions?.educator_expenses_amount,
    april.spouse?.educator_expense_deductions?.educator_expenses_amount
  );
  used.is_hsa_selected = hasHsa(pc.f8889) || hasHsa(pc.primary?.health_medicare_savings_accounts) || hasHsa(april.primary?.health_medicare_savings_accounts) || hasHsa(april.spouse?.health_medicare_savings_accounts);
  used.is_dependent_care_expenses_selected =
    (pc.f2441_providers ?? pc.childcare ?? []).length > 0 || (april.primary?.cdcc_child_dependent_care_credit?.caregivers ?? []).some((c) => hasAmt(c.amount_paid) || filled(c.business?.name));
  used.is_ptc_selected = (pc.f1095a ?? []).length > 0 || (april.primary?.ptc_premium_tax_credit?.f1095a_forms ?? []).length > 0;
  used.is_energy_credit = Boolean(
    pc.credits?.home ||
      pc.primary?.other_deductions_and_credits?.energy_credit ||
      april.primary?.other_deductions_and_credits?.energy_credit ||
      Object.keys(pc._keyed ?? {}).some((k) => k.startsWith("credits.home.") && money(pc._keyed[k]) != null)
  );
  const gForms = [
    ...(pc.f1099g ?? []),
    ...(april.primary?.government_payments?.f1099g_forms ?? []),
    ...(april.spouse?.government_payments?.f1099g_forms ?? []),
  ];
  used.is_unemployment_selected = gForms.some((g) => hasAmt(g.unemployment_compensation, g.box1));
  used.is_state_refund_1099g = gForms.some((g) => g.tax_refund_year != null || hasAmt(g.state_refund, g.box2));
  used.is_social_security_income_selected =
    hasAmt(pc.ss_misc?.ss_benefits, pc.ss_misc?.ss_benefits_spouse, pc.ssa1099?.net_benefits, pc.ssa1099?.net_benefits_spouse) ||
    ssaForms(april).some((f) => hasAmt(f.ssa_net_benefits, f.ssa_benefits_paid));
  used.is_other_income_selected = (pc.f1099misc ?? []).some((m) => !m.schedule_c && hasAmt(m.box3_other_income));
  used.is_sep_simple_plan_selected = hasAmt(
    pc.adjustments?.sep,
    pc.adjustments?.simple,
    april.primary?.retirement?.sep_simple_qualified_plan_deductible_amount,
    april.spouse?.retirement?.sep_simple_qualified_plan_deductible_amount
  );
  used.is_alimony_paid_selected = hasAmt(pc.adjustments?.alimony_paid);
  used.is_alimony_received_selected = hasAmt(pc.ss_misc?.alimony, pc.adjustments?.alimony_received);

  april.primary ??= {};
  april.primary.life_events ??= {};
  april.primary.life_events.sections_used = { ...used };

  const fedEst = getByPath(pc, "primary.estimated_tax_payments.federal.payment.amount");
  const stEst = getByPath(pc, "primary.estimated_tax_payments.state.payment.amount");
  const fedExt = getByPath(pc, "primary.extension_payments.federal");
  const stExt = getByPath(pc, "primary.extension_payments.state");
  const fedRefund = getByPath(pc, "primary.elections_and_disallowances.localities.federal.refund_applied_from_last_years_tax_refund");
  const stRefund = getByPath(pc, "primary.elections_and_disallowances.localities.all_states.refund_applied_from_last_years_tax_refund");
  april.flow ??= {};
  april.flow.credits ??= {};
  april.flow.credits.payments = {
    is_estimated_payments_federal: hasAmt(fedEst),
    is_estimated_payments_state: hasAmt(stEst),
    is_extension_payments_federal: hasAmt(fedExt),
    is_extension_payments_state: hasAmt(stExt),
    is_prior_year_refund_applied_federal: hasAmt(fedRefund),
    is_prior_year_refund_applied_state: hasAmt(stRefund),
  };
  april.household ??= {};
  april.household.tax_situation_indicators ??= {};
  april.household.tax_situation_indicators.is_filed_extension_previously = hasAmt(fedExt, stExt);
  return used;
}
