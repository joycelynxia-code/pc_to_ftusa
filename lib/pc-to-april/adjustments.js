import { keyedByDumpId } from "./apply-rules.js";
import { money, setByPath } from "./util.js";

const ADJ = {
  iraTp: "field-OSICtrlE91-50-label",
  iraSp: "field-OSICtrlE108-53-label",
  loanTp: "field-OSICtrlE5-1181-label",
  loanSp: "field-OSICtrlE6-1184-label",
  eduTp: "field-OSICtrlE36-1199-label",
  eduSp: "field-OSICtrlE39-1202-label",
  sepTp: "field-OSICtrlE92-525-label",
  sepSp: "field-OSICtrlE93-528-label",
  simpleTp: "field-OSICtrlE96-593-label",
  simpleSp: "field-OSICtrlE97-596-label",
};

function keyed(pc, dumpId) {
  return keyedByDumpId(pc, "adjustments", dumpId);
}

// PC uses 1 = maximum allowed; that is not a dollar amount we can type.
function contributionAmt(v) {
  const n = money(v);
  if (n == null || n === 1) return undefined;
  return n;
}

function firstAmt(...vals) {
  for (const v of vals) {
    const n = money(v);
    if (n != null) return n;
  }
  return undefined;
}

function writeAmt(april, path, value) {
  if (value == null) return;
  setByPath(april, path, value);
}

// "1 = maximum" SEP / SIMPLE / qualified-plan inputs carry no dollars; PC's federal summary line
// "Self-employed SEP, SIMPLE, qual. plans" has the computed deduction. It goes to whoever has those
// inputs (spouse-only → spouse, otherwise the taxpayer).
function applySepFromSummary(pc, april, haveInputAmount) {
  if (haveInputAmount) return;
  const row = (pc.federal_summary?.rows ?? []).find((r) => /self-employed sep, simple/i.test(r.title ?? ""));
  const amount = money(row?.amount);
  if (!(amount > 0)) return;
  const planKeys = Object.entries(pc._keyed ?? {})
    .filter(([k, v]) => /^adjustments\.retirement\.(sep_simple_qualified|solo_or_individual_401_k)\./.test(k) && v != null && v !== "" && v !== false);
  const spouse = planKeys.some(([k]) => /__spouse(_\d+)?$/.test(k));
  const taxpayer = planKeys.some(([k]) => /__taxpayer(_\d+)?$/.test(k));
  const who = spouse && !taxpayer ? "spouse" : "primary";
  setByPath(april, `${who}.retirement.sep_simple_qualified_plan_deductible_amount`, amount);
}

export function convertAdjustments(pc, april) {
  const a = pc.adjustments ?? {};
  const iraTp = contributionAmt(a.ira ?? a.traditional_ira ?? keyed(pc, ADJ.iraTp));
  const iraSp = contributionAmt(a.ira_spouse ?? a.traditional_ira_spouse ?? keyed(pc, ADJ.iraSp));
  const loanTp = firstAmt(a.student_loan_interest, a.student_loan_interest_taxpayer, keyed(pc, ADJ.loanTp));
  const loanSp = firstAmt(a.student_loan_interest_spouse, keyed(pc, ADJ.loanSp));
  const eduTp = firstAmt(a.educator_expenses, a.educator_expenses_taxpayer, keyed(pc, ADJ.eduTp));
  const eduSp = firstAmt(a.educator_expenses_spouse, keyed(pc, ADJ.eduSp));
  const sepTp = contributionAmt(firstAmt(a.sep, a.sep_taxpayer, keyed(pc, ADJ.sepTp)));
  const sepSp = contributionAmt(firstAmt(a.sep_spouse, keyed(pc, ADJ.sepSp)));
  const simpleTp = contributionAmt(firstAmt(a.simple, a.simple_taxpayer, keyed(pc, ADJ.simpleTp)));
  const simpleSp = contributionAmt(firstAmt(a.simple_spouse, keyed(pc, ADJ.simpleSp)));

  writeAmt(april, "primary.retirement.plan_contributions.traditional_ira_amount", iraTp);
  writeAmt(april, "spouse.retirement.plan_contributions.traditional_ira_amount", iraSp);
  writeAmt(april, "primary.student_loans.f1098e_form.student_loan_interest_paid", loanTp);
  writeAmt(april, "spouse.student_loans.f1098e_form.student_loan_interest_paid", loanSp);
  writeAmt(april, "primary.educator_expense_deductions.educator_expenses_amount", eduTp);
  writeAmt(april, "spouse.educator_expense_deductions.educator_expenses_amount", eduSp);
  writeAmt(april, "primary.retirement.sep_simple_qualified_plan_deductible_amount", firstAmt(sepTp, simpleTp));
  writeAmt(april, "spouse.retirement.sep_simple_qualified_plan_deductible_amount", firstAmt(sepSp, simpleSp));
  applySepFromSummary(pc, april, firstAmt(sepTp, simpleTp, sepSp, simpleSp) != null);
  attachSeHealthInsurance(pc, april);
}

const SEHI = {
  elsewhereTp: "field-OSICtrlE3-841-label",
  elsewhereSp: "field-OSICtrlE4-844-label",
};

function attachSeHealthInsurance(pc, april) {
  const tp = firstAmt(
    pc._keyed?.["adjustments.health_insurance.se_health_insurance_7206.premiums_not_entered_elsewhere_excluding_long__taxpayer"],
    keyed(pc, SEHI.elsewhereTp)
  );
  const sp = firstAmt(
    pc._keyed?.["adjustments.health_insurance.se_health_insurance_7206.premiums_not_entered_elsewhere_excluding_long__spouse"],
    keyed(pc, SEHI.elsewhereSp)
  );
  const businesses = april.form_staging_data?.schedule_c_businesses ?? [];
  for (const [who, amt] of [["primary", tp], ["spouse", sp]]) {
    if (amt == null) continue;
    const biz = businesses.find((b) => b.business_owner_or_signer?._id === april[who]?._id) ?? businesses[0];
    if (!biz) continue;
    const prev = money(biz.health_insurance?.health_insurance_premiums_paid_amt) ?? 0;
    biz.health_insurance = { ...(biz.health_insurance ?? {}), health_insurance_premiums_paid_amt: prev + amt };
  }
}
