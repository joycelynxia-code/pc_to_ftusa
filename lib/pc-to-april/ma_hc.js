import { filled } from "./util.js";

function hcForms(pc) {
  return (pc.f1099hc ?? []).filter((row) => filled(row.provider_name) || filled(row.subscriber_number));
}

function forOwner(forms, owner) {
  return forms.filter((row) => {
    if (row.owner === "joint") return true;
    if (!row.owner) return owner === "taxpayer";
    return row.owner === owner;
  });
}

function mccCoverage(code, forms) {
  if (code === "1" || code === 1) return "FULL_YEAR";
  if (filled(code) && String(code) !== "0") return "PART_YEAR";
  if (forms.length) return "FULL_YEAR";
  return undefined;
}

function applyPerson(person, forms, coverage) {
  const status = mccCoverage(coverage, forms);
  if (!status && !forms.length) return;
  const ma = (((person.affordable_care_act ??= {}).localities ??= {}).state_ma ??= {});
  if (status) ma.mcc_coverage = status;
  if (!forms.length) return;
  ma.f1099hc = forms.map((row) => ({
    ...(filled(row.provider_name) ? { provider_name: row.provider_name } : {}),
    ...(filled(row.subscriber_number) ? { subscriber_number: String(row.subscriber_number) } : {}),
  }));
  ma.insurance_type = ["PRIVATE"];
}

export function convertMaHc(pc, april) {
  const forms = hcForms(pc);
  const coverage = pc.ma_hc ?? {};
  applyPerson(april.primary ??= {}, forOwner(forms, "taxpayer"), coverage.insured_all_year);
  applyPerson(april.spouse ??= {}, forOwner(forms, "spouse"), coverage.insured_all_year_spouse);
}
