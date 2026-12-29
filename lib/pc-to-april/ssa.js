import { keyedByDumpId } from "./apply-rules.js";
import { getByPath, money, setByPath } from "./util.js";

const SSA = {
  netTp: "field-OSICtrlE3-793-label",
  netSp: "field-OSICtrlE4-796-label",
  fitTp: "field-OSICtrlE5-814-label",
  fitSp: "field-OSICtrlE6-817-label",
  medicareTp: "field-OSICtrlE40-802-label",
  medicareSp: "field-OSICtrlE42-805-label",
  medicareAsSehiTp: "OSIEdit45-844",
  medicareAsSehiSp: "OSIEdit46-846",
};

function keyed(pc, dumpId) {
  const root = keyedByDumpId(pc, "ss_misc", dumpId);
  if (root !== undefined) return root;
  return keyedByDumpId(pc, "ss_misc", dumpId, 0);
}

function formFrom(net, paid, repaid, fit) {
  const ssa_net_benefits = money(net);
  const benefits_repaid_to_ssa = money(repaid);
  // PC only keeps Box 5 (net); FTUSA enters Box 3, which is Box 5 + Box 4.
  const ssa_benefits_paid = money(paid) ?? (ssa_net_benefits != null ? ssa_net_benefits + (benefits_repaid_to_ssa ?? 0) : null);
  const fit_withheld = money(fit);
  if (ssa_net_benefits == null && ssa_benefits_paid == null && fit_withheld == null) return null;
  return {
    ...(ssa_benefits_paid != null ? { ssa_benefits_paid } : {}),
    ...(benefits_repaid_to_ssa != null ? { benefits_repaid_to_ssa } : {}),
    ...(ssa_net_benefits != null ? { ssa_net_benefits } : {}),
    ...(fit_withheld != null ? { fit_withheld } : {}),
  };
}

export function convertSsa(pc, april) {
  const tp = formFrom(
    pc.ss_misc?.ss_benefits ?? pc.ssa1099?.net_benefits ?? pc.ssa1099?.net_benefits_taxpayer ?? keyed(pc, SSA.netTp),
    pc.ssa1099?.benefits_paid ?? pc.ssa1099?.benefits_paid_taxpayer,
    pc.ssa1099?.benefits_repaid ?? pc.ssa1099?.benefits_repaid_taxpayer,
    pc.ssa1099?.fit_withheld ?? pc.ssa1099?.fit_withheld_taxpayer ?? keyed(pc, SSA.fitTp)
  );
  const sp = formFrom(
    pc.ss_misc?.ss_benefits_spouse ?? pc.ssa1099?.net_benefits_spouse ?? keyed(pc, SSA.netSp),
    pc.ssa1099?.benefits_paid_spouse,
    pc.ssa1099?.benefits_repaid_spouse,
    pc.ssa1099?.fit_withheld_spouse ?? keyed(pc, SSA.fitSp)
  );
  if (tp) {
    april.primary ??= {};
    april.primary.retirement ??= {};
    april.primary.retirement.fssa1099_forms = [tp];
    april.primary.retirement.is_fssa1099 = true;
  }
  if (sp) {
    april.spouse ??= {};
    april.spouse.retirement ??= {};
    april.spouse.retirement.fssa1099_forms = [sp];
    april.spouse.retirement.is_fssa1099 = true;
  }
  applyMedicarePremiums(pc, april);
  return { taxpayer: tp, spouse: sp };
}

// SSA-1099 Medicare premiums: PC's "1=treat as SE health insurance" sends them to the owner's
// Sch C health insurance; otherwise (or with no Sch C of theirs) they are Sch A medical, as in PC.
function applyMedicarePremiums(pc, april) {
  const businesses = april.form_staging_data?.schedule_c_businesses ?? [];
  for (const [who, amountId, flagId] of [
    ["primary", SSA.medicareTp, SSA.medicareAsSehiTp],
    ["spouse", SSA.medicareSp, SSA.medicareAsSehiSp],
  ]) {
    const premiums = money(keyed(pc, amountId));
    if (!premiums) continue;
    const asSehi = /^1\b/.test(String(keyed(pc, flagId) ?? "").trim());
    const business = asSehi && businesses.find((b) => b.business_owner_or_signer?._id === april[who]?._id);
    const path = business ? "health_insurance.health_insurance_premiums_paid_amt" : "primary.deductions.medical_and_dental_expenses_amt";
    const target = business || april;
    setByPath(target, path, (money(getByPath(target, path)) ?? 0) + premiums);
  }
}

export function applyCodGates(april) {
  const forms = [];
  for (const who of ["primary", "spouse"]) {
    const income = money(getByPath(april, `${who}.other_income.cancellation_of_debt.income`));
    if (income == null || income === 0) continue;
    const recipientId = april[who]?._id ?? `pc-${who}`;
    const form = {
      _id: `pc-cod-${who}`,
      input_form_type: "FORM_1099C",
      debt_discharged_amount: income,
      manual_entry: { amount: income, description: "Cancellation of debt (1099-C)" },
      input_form_addressing_info: { recipients: [{ _id: recipientId }] },
    };
    setByPath(april, `${who}.other_income.cancellation_of_debt.is_existing`, true);
    setByPath(april, `${who}.debt_cancellation_income.is_f1099c`, true);
    setByPath(april, `${who}.debt_cancellation_income.f1099c_forms`, [form]);
    forms.push(form);
  }
  if (forms.length) setByPath(april, "form_staging_data.canceled_debt", forms);
}
