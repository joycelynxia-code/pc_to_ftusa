import { keyedByDumpId } from "./apply-rules.js";
import { clone, getByPath, money, setByPath } from "./util.js";

const SCH_A_PRIOR_YEAR_ESTIMATE = {
  state: "field-OSICtrlE11-359-label",
  local: "field-OSICtrlE235-417-label",
};

// Sch A state/local estimates: payments made in 2025 (not the Jan 2026 Q4) plus the
// Jan 2025 payment on the 2024 estimate. FTUSA takes this as #state_est_pay.
function deductibleStateEstimates(pc) {
  const parts = [
    getByPath(pc, "primary.estimated_tax_payments.state.payment.paid_in_tax_year"),
    keyedByDumpId(pc, "sch_a", SCH_A_PRIOR_YEAR_ESTIMATE.state),
    keyedByDumpId(pc, "sch_a", SCH_A_PRIOR_YEAR_ESTIMATE.local),
  ].map(money).filter((n) => n != null);
  const total = parts.reduce((a, b) => a + b, 0);
  return total > 0 ? total : null;
}

export function convertEstimates(pc, april) {
  const fed = getByPath(pc, "primary.estimated_tax_payments.federal.payment.amount");
  const st = getByPath(pc, "primary.estimated_tax_payments.state.payment.amount");
  const extFed = getByPath(pc, "primary.extension_payments.federal");
  const extSt = getByPath(pc, "primary.extension_payments.state");
  const estByState = getByPath(pc, "primary.estimated_tax_payments.by_state");
  const extByState = getByPath(pc, "primary.extension_payments.by_state");
  const applyFed = getByPath(pc, "primary.elections_and_disallowances.localities.federal.refund_applied_from_last_years_tax_refund");
  const applySt = getByPath(pc, "primary.elections_and_disallowances.localities.all_states.refund_applied_from_last_years_tax_refund");
  if (fed != null) setByPath(april, "primary.estimated_tax_payments.federal.payment.amount", fed);
  if (st != null) setByPath(april, "primary.estimated_tax_payments.state.payment.amount", st);
  if (estByState) setByPath(april, "primary.estimated_tax_payments.by_state", clone(estByState));
  const deductible = deductibleStateEstimates(pc);
  if (deductible != null && getByPath(april, "primary.deductions.other_state_local_tax_amt") == null) {
    setByPath(april, "primary.deductions.other_state_local_tax_amt", deductible);
  }
  if (extFed != null) setByPath(april, "primary.extension_payments.federal", clone(extFed));
  if (extSt != null) setByPath(april, "primary.extension_payments.state", clone(extSt));
  if (extByState) setByPath(april, "primary.extension_payments.by_state", clone(extByState));
  if (applyFed != null) setByPath(april, "primary.elections_and_disallowances.localities.federal.refund_applied_from_last_years_tax_refund", applyFed);
  if (applySt != null) setByPath(april, "primary.elections_and_disallowances.localities.all_states.refund_applied_from_last_years_tax_refund", applySt);
}
