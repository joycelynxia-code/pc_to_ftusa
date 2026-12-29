import { applyRules } from "./apply-rules.js";
import { convertClient } from "./client.js";
import { convertDependents } from "./dependents.js";
import { setSectionFlags } from "./flags.js";
import { attachBox12, convertW2 } from "./w2.js";
import { convert1099B, convert1099Div, convert1099G, convert1099Int, convert1099MiscNec, convert1099R, resolveSchDAmounts } from "./f1099.js";
import { applyQbiGates, convertSchC } from "./sch_c.js";
import { convertEducation } from "./education.js";
import { convertSchA } from "./sch_a.js";
import { convertSchE } from "./sch_e.js";
import { convertEnergy } from "./energy.js";
import { convertChildcare } from "./childcare.js";
import { convertPtc } from "./ptc.js";
import { convertHsa } from "./hsa.js";
import { applyCodGates, convertSsa } from "./ssa.js";
import { convertAdjustments } from "./adjustments.js";
import { convertK1 } from "./k1.js";
import { convertEstimates } from "./estimates.js";
import { convertState } from "./state.js";
import { convertMaHc } from "./ma_hc.js";
import { defaultPayerAddresses, fixPayerZips } from "./zip.js";
import { convertIncomeExtra } from "./income-extra.js";
import { convertDepreciation } from "./depreciation.js";
import { convertPeopleExtra } from "./people-extra.js";
import { applyGates } from "./gates.js";

export function convert(pcProfile) {
  const pc = pcProfile?.profile ?? pcProfile;
  const april = {
    household: {},
    primary: {},
    spouse: {},
    form_staging_data: {},
    flow: {},
    related_parties: [],
  };
  const ids = convertClient(pc, april);
  convertDependents(pc, april);
  convertW2(pc, april, ids);
  convert1099Int(pc, april, ids);
  convert1099Div(pc, april, ids);
  convert1099R(pc, april, ids);
  convert1099B(pc, april, ids);
  const misc = convert1099MiscNec(pc, april, ids);
  convert1099G(pc, april, ids);
  convertSchC(pc, april, ids, { linkedMisc: misc.linked });
  convertSchE(pc, april);
  convertEducation(pc, april, ids);
  convertSchA(pc, april);
  convertEnergy(pc, april);
  convertChildcare(pc, april);
  convertPtc(pc, april);
  convertHsa(pc, april);
  convertSsa(pc, april);
  convertAdjustments(pc, april);
  convertK1(pc, april);
  convertEstimates(pc, april);
  convertState(pc, april);
  convertMaHc(pc, april);
  setSectionFlags(pc, april);
  // These post-process lists built above and OR their own gates into what setSectionFlags wrote.
  convertIncomeExtra(pc, april);
  convertDepreciation(pc, april);
  convertPeopleExtra(pc, april);
  try {
    applyRules(pc, april);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  resolveSchDAmounts(april);
  applyGates(pc, april);
  applyCodGates(april);
  applyQbiGates(pc, april);
  attachBox12(pc, april.form_staging_data?.jobs);
  defaultPayerAddresses(april.form_staging_data);
  defaultPayerAddresses(april.primary);
  defaultPayerAddresses(april.spouse);
  fixPayerZips(april.form_staging_data);
  fixPayerZips(april.primary);
  fixPayerZips(april.spouse);
  return april;
}

export { convertClient, convertDependents, convertSchC, convertW2 };
