import { keyedByDumpId } from "./apply-rules.js";
import { money } from "./util.js";

const HSA = {
  coverageTp: "OSIEdit11-23",
  coverageSp: "OSIEdit12-25",
  contribTp: "field-OSICtrlE9-69-label",
  contribSp: "field-OSICtrlE10-72-label",
  distTp: "field-OSICtrlE29-289-label",
  distSp: "field-OSICtrlE30-292-label",
  medicalTp: "field-OSICtrlE33-301-label",
  medicalSp: "field-OSICtrlE34-304-label",
  rolloverTp: "field-OSICtrlE31-295-label",
  rolloverSp: "field-OSICtrlE32-298-label",
  valueTp: "field-OSICtrlE23-200-label",
  valueSp: "field-OSICtrlE24-203-label",
  limitTp: "field-OSICtrlE43-93-label",
  limitSp: "field-OSICtrlE44-96-label",
};

function keyed(pc, dumpId) {
  const root = keyedByDumpId(pc, "f8889", dumpId);
  if (root !== undefined) return root;
  return keyedByDumpId(pc, "f8889", dumpId, 0);
}

function firstAmt(...vals) {
  for (const v of vals) {
    const n = money(v);
    if (n != null) return n;
  }
  return undefined;
}

function account(contrib, medical, value, dist, rollover, coverage, limit) {
  const f1099sa = dist != null ? [{ gross_distribution: dist }] : undefined;
  const out = {
    taxpayer_contributions_amount: contrib,
    qualified_medical_expenses_paid_from_h_s_a: medical,
    value_of_hsaas_of_year_end: value,
    rolled_over_contribution_amount: rollover,
    ...(f1099sa ? { f1099sa } : {}),
  };
  if (coverage === "1" || coverage === 1) out.full_year_coverage = "SELF_ONLY";
  if (coverage === "2" || coverage === 2) out.full_year_coverage = "FAMILY";
  const limitAmt = money(limit);
  if (limitAmt != null) out.allocable_share_of_limitation_amt = limitAmt;
  const hasAmt = [contrib, medical, value, dist, rollover, limitAmt].some((n) => n != null);
  if (!hasAmt && !out.full_year_coverage) return null;
  out.is_archer_msa_or_hsa = true;
  return out;
}

export function convertHsa(pc, april) {
  const src = pc.f8889 ?? pc.primary?.health_medicare_savings_accounts ?? {};
  const tp = account(
    firstAmt(src.taxpayer_contributions, src.taxpayer_contributions_amount, keyed(pc, HSA.contribTp)),
    firstAmt(src.qualified_medical, src.qualified_medical_expenses_paid_from_h_s_a, keyed(pc, HSA.medicalTp)),
    firstAmt(src.value_year_end, src.value_of_hsaas_of_year_end, keyed(pc, HSA.valueTp)),
    firstAmt(src.distributions, src.gross_distribution, keyed(pc, HSA.distTp)),
    firstAmt(src.rollover, src.rolled_over_contribution_amount, keyed(pc, HSA.rolloverTp)),
    src.coverage ?? keyed(pc, HSA.coverageTp),
    firstAmt(src.allocable_share, src.allocable_share_of_limitation_amt, keyed(pc, HSA.limitTp))
  );
  const sp = account(
    firstAmt(src.spouse_contributions, keyed(pc, HSA.contribSp)),
    firstAmt(src.spouse_qualified_medical, keyed(pc, HSA.medicalSp)),
    firstAmt(src.spouse_value_year_end, keyed(pc, HSA.valueSp)),
    firstAmt(src.spouse_distributions, keyed(pc, HSA.distSp)),
    firstAmt(src.spouse_rollover, keyed(pc, HSA.rolloverSp)),
    src.coverage_spouse ?? keyed(pc, HSA.coverageSp),
    firstAmt(src.spouse_allocable_share, keyed(pc, HSA.limitSp))
  );
  if (tp) {
    april.primary ??= {};
    april.primary.health_medicare_savings_accounts = tp;
  }
  if (sp) {
    april.spouse ??= {};
    april.spouse.health_medicare_savings_accounts = sp;
  }
  return { taxpayer: tp, spouse: sp };
}
