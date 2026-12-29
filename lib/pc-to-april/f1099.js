import { keyedByDumpId } from "./apply-rules.js";
import { clone, digitsOnly, filled, getByPath, issuerAddress, money, newId, recipientsFor, selectCode, setByPath } from "./util.js";

const F1099G_DUMP = {
  payer: "OSIEdit33-367",
  payerEin: "OSIEdit14-389-taxid",
  street: "OSIEdit16-393",
  city: "OSIEdit17-395",
  state: "OSIEdit18-397",
  zip: "OSIEdit19-399",
  owner: "OSIEdit31-24",
  unemployment: "field-OSIText3-63-81-82",
  stateRefund: "field-OSIText33-150-185-186",
  refundYear: "field-OSIText11-144-193-194",
  fit: "field-OSIText6-43-195-196",
  stateTax: "field-OSIText2-219-267-268",
  stateId: "OSIEdit9-223",
};

function f1099gRows(pc) {
  if (pc.f1099g?.length) return pc.f1099g;
  return (pc.pc_items?.f1099g ?? []).map((item, i) => {
    const v = (dumpId) => keyedByDumpId(pc, "f1099g", dumpId, i);
    const ownerRaw = String(v(F1099G_DUMP.owner) ?? "").trim();
    return {
      payer: v(F1099G_DUMP.payer),
      payer_ein: v(F1099G_DUMP.payerEin),
      payer_address: {
        street: v(F1099G_DUMP.street),
        city: v(F1099G_DUMP.city),
        state: v(F1099G_DUMP.state),
        zip: v(F1099G_DUMP.zip),
      },
      owner: ownerRaw === "1" || /^1\s*=/.test(ownerRaw) ? "spouse" : "taxpayer",
      unemployment_compensation: v(F1099G_DUMP.unemployment),
      state_refund: v(F1099G_DUMP.stateRefund),
      fit_withheld: v(F1099G_DUMP.fit),
      payer_state: v(F1099G_DUMP.state),
      state_tax_withheld: v(F1099G_DUMP.stateTax),
      issuer_state_id_number: v(F1099G_DUMP.stateId),
    };
  });
}

function addressing(row, ids) {
  return {
    issuer: {
      name: row.payer,
      tin_tax_identification_number: digitsOnly(row.payer_ein) || row.payer_ein,
      ...(issuerAddress(row.payer_address) ? { address: issuerAddress(row.payer_address) } : {}),
    },
    recipients: recipientsFor(row.owner, ids),
  };
}

function intRowHasData(row) {
  return filled(row?.payer) || [row?.box1_interest_income, row?.box2_early_withdrawal_penalty, row?.box3_us_bond_interest, row?.box4_federal_withholding, row?.box8_tax_exempt_interest].some((v) => money(v) != null);
}

function intRows(pc) {
  const rows = pc.f1099int ?? [];
  const kept = rows.filter(intRowHasData);
  return kept.length ? kept : rows;
}

export function convert1099Int(pc, april, ids) {
  const forms = intRows(pc).map((row, i) => ({
    _id: newId("int", i),
    input_form_addressing_info: addressing(row, ids),
    interest_income_amount: row.box1_interest_income,
    early_withdrawal_penalty_amount: row.box2_early_withdrawal_penalty,
    interest_on_us_savings_bonds_and_treasury_obligations_amount: row.box3_us_bond_interest,
    federal_income_tax_withheld_amount: row.box4_federal_withholding,
    tax_exempt_interest_amount: row.box8_tax_exempt_interest,
    specified_private_activity_bond_interest_amount: row.box9_private_activity_bond_interest,
    bond_premium_amount: row.box11_bond_premium,
    bond_premium_on_tax_exempt_bond_amount: row.box13_bond_premium_tax_exempt,
    state_tax_withheld_amount: row.state_withholding,
  }));
  april.form_staging_data ??= {};
  april.form_staging_data.interest_income ??= {};
  april.form_staging_data.interest_income.f1099int_forms = forms;
  return forms;
}

export function convert1099Div(pc, april, ids) {
  const forms = (pc.f1099div ?? []).map((row, i) => ({
    _id: newId("div", i),
    input_form_addressing_info: addressing(row, ids),
    ordinary_dividends_amount: row.box1a_ordinary_dividends,
    qualified_dividends_amount: row.box1b_qualified_dividends,
    total_capital_gain_dist_amount: row.box2a_total_capital_gain,
    foreign_tax_paid_amount: row.box7_foreign_tax_paid,
    federal_income_tax_withheld_amount: row.box4_federal_withholding,
    state_tax_withheld_amount: row.state_withholding,
  }));
  april.form_staging_data ??= {};
  april.form_staging_data.dividend_income ??= {};
  april.form_staging_data.dividend_income.f1099div_forms = forms;
  return forms;
}

const DIST_WORDS = { 1: "ONE", 2: "TWO", 3: "THREE", 4: "FOUR", 5: "FIVE", 6: "SIX", 7: "SEVEN", 8: "EIGHT", 9: "NINE" };

function aprilDistCodes(row) {
  const raw = [row.box7_code_1, row.box7_code_2, ...(Array.isArray(row.distribution_codes) ? row.distribution_codes : [])].filter(Boolean);
  if (!raw.length) return undefined;
  return raw.map((c) => DIST_WORDS[String(c)] ?? String(c).toUpperCase());
}

function hasDirectIraRollover(codes) {
  return (codes ?? []).some((c) => String(c).toUpperCase() === "G");
}

const F1099R_LOCAL = {
  localDistribution: "OSIInPlaceGrid2-355-input-idx-0",
  localTaxWithheld: "field-OSICtrlE129-270-label",
};

// Form 8606 line 6 is entered on the owner's 1099-R; PC's -1 means none. f5329 rules may override later.
function set8606IraValue(pc, april) {
  (pc.f1099r ?? []).forEach((row, i) => {
    const raw = money(keyedByDumpId(pc, "f1099r", "field-OSIText32-689-722-723", i));
    if (raw == null) return;
    const person = row.owner === "spouse" ? "spouse" : "primary";
    const path = `${person}.retirement.plan_contributions.year_end_trad_ira_amt`;
    if (getByPath(april, path) == null) setByPath(april, path, raw === -1 ? 0 : raw);
  });
}

export function convert1099R(pc, april, ids) {
  const forms = (pc.f1099r ?? []).map((row, i) => {
    const v = (dumpId) => keyedByDumpId(pc, "f1099r", dumpId, i);
    const local = { local_amount: money(v(F1099R_LOCAL.localDistribution)), local_tax_withheld: money(v(F1099R_LOCAL.localTaxWithheld)) };
    const distribution_codes = aprilDistCodes(row);
    const is_rolled_over = hasDirectIraRollover(distribution_codes);
    return {
      _id: newId("r", i),
      input_form_addressing_info: addressing(row, ids),
      gross_distribution: row.box1_gross_distribution,
      taxable_amount: row.box2a_taxable_amount,
      is_taxable_amount_not_determined: row.box2b_taxable_amount_not_determined === true,
      is_total_distribution: row.is_total_distribution === true,
      fit_withheld: row.box4_federal_withholding,
      employee_contributions_amt: row.box5_employee_contributions,
      distribution_codes,
      is_rolled_over,
      ...(is_rolled_over ? { non_backdoor_rollover_amt: money(row.box1_gross_distribution) } : {}),
      is_ira_sep_simple: row.box7_ira_sep_simple === true,
      state_input_form_info: row.state_input_form_info,
      ...(local.local_amount != null || local.local_tax_withheld != null ? { locality_info: [local] } : {}),
    };
  });
  april.form_staging_data ??= {};
  april.form_staging_data.retirement ??= {};
  april.form_staging_data.retirement.f1099r_forms = forms;
  set8606IraValue(pc, april);
  return forms;
}

const SCH_D_DUMP = {
  reportedOn: "field-OSIText115-308-589-590",
  basisAdj: "field-OSIText242-306-591-592",
  fit: "field-OSIText164-324-593-594",
  wash: "field-OSIText281-294-607-608",
  marketDiscount: "field-OSIText165-322-609-610",
  otherAdj: "field-OSIText244-304-617-618",
  dcZone: "field-OSIText245-302-613-614",
  nominee: "OSICheckBox84-433",
  stLtWrong: "OSICheckBox31-387",
};

function schDOn(v) {
  return v === true || v === "true" || v === 1 || v === "1";
}

function realizedGainLoss(info) {
  const cost = money(info.cost_or_other_basis);
  const proceeds = money(info.proceeds);
  if (cost == null || proceeds == null) return undefined;
  return proceeds - cost;
}

function realizedLoss(info) {
  const n = realizedGainLoss(info);
  return n == null ? undefined : Math.max(0, -n);
}

function realizedGain(info) {
  const n = realizedGainLoss(info);
  return n == null ? undefined : Math.max(0, n);
}

function resolveNegOne(raw, fallback) {
  const n = money(raw);
  if (n === -1) return fallback;
  return n;
}

function schDReported8949(raw, longTerm) {
  if (raw == null || raw === "") return undefined;
  const n = String(raw).trim().match(/^(\d)/)?.[1];
  if (n == null) return undefined;
  if (n === "2" || n === "5") return longTerm ? "F" : "C";
  if (n === "1" || n === "4") return longTerm ? "E" : "B";
  return longTerm ? "D" : "A";
}

function pushAdj(out, code, raw, fallback) {
  if (schDOn(raw) && money(raw) == null) {
    out.push({ code });
    return;
  }
  const amt = resolveNegOne(raw, fallback);
  if (amt == null || amt === 0) return;
  out.push({ code, amt });
}

function schDAdjustments(info, v) {
  const out = [];
  const byCode = new Map((info.adjustments ?? []).filter((a) => a?.code).map((a) => [a.code, a]));
  const add = (row) => { if (row?.code) byCode.set(row.code, row); };
  const loss = realizedLoss(info);
  const gain = realizedGain(info);
  const gainLoss = realizedGainLoss(info);
  const staged = [];
  pushAdj(staged, "B", v(SCH_D_DUMP.basisAdj), loss);
  pushAdj(staged, "D", v(SCH_D_DUMP.marketDiscount), gainLoss);
  pushAdj(staged, "O", v(SCH_D_DUMP.otherAdj), gainLoss);
  pushAdj(staged, "X", v(SCH_D_DUMP.dcZone), gain);
  if (schDOn(v(SCH_D_DUMP.nominee))) staged.push({ code: "N" });
  if (schDOn(v(SCH_D_DUMP.stLtWrong))) staged.push({ code: "T" });
  for (const row of staged) add(row);
  return [...byCode.values()];
}

function attachSchDKeyed(info, pc, index) {
  const v = (dumpId) => keyedByDumpId(pc, "sch_d", dumpId, index);
  if (info.fit_withheld == null) info.fit_withheld = money(v(SCH_D_DUMP.fit));
  if (info.wash_sale_loss_disallowed == null) {
    info.wash_sale_loss_disallowed = resolveNegOne(v(SCH_D_DUMP.wash), realizedLoss(info));
  }
  const reported = schDReported8949(v(SCH_D_DUMP.reportedOn), info.capital_gain_loss_type === "LONG_TERM");
  if (reported) info.applicable_checkbox_on_form_8949 = reported;
  const adjustments = schDAdjustments(info, v);
  if (adjustments.length) info.adjustments = adjustments;
  const basisAdj = resolveNegOne(v(SCH_D_DUMP.basisAdj), realizedLoss(info));
  if (info.adjusted_cost_basis == null && basisAdj != null && money(info.cost_or_other_basis) != null) {
    info.adjusted_cost_basis = money(info.cost_or_other_basis) + basisAdj;
  }
}

export function resolveSchDAmounts(april) {
  for (const item of april.form_staging_data?.capital_gain_loss?.capital_gain_loss_items?.investment_gain_loss ?? []) {
    const info = item?.f1099b_info;
    if (!info) continue;
    if (money(info.wash_sale_loss_disallowed) === -1) {
      info.wash_sale_loss_disallowed = realizedLoss(info);
    }
    for (const a of info.adjustments ?? []) {
      if (money(a.amt) !== -1) continue;
      if (a.code === "O") a.amt = realizedGainLoss(info);
      else if (a.code === "X") a.amt = realizedGain(info);
      else a.amt = realizedLoss(info);
    }
  }
}

export function convert1099B(pc, april, ids) {
  const items = (pc.f1099b ?? []).map((row, i) => {
    const info = clone(row.f1099b_info) ?? {};
    attachSchDKeyed(info, pc, i);
    info.input_form_addressing_info ??= {};
    info.input_form_addressing_info.recipients = recipientsFor(row.owner, ids);
    info.input_form_addressing_info.issuer ??= {};
    return { _id: newId("b", i), f1099b_info: info };
  });
  april.form_staging_data ??= {};
  april.form_staging_data.capital_gain_loss ??= {};
  april.form_staging_data.capital_gain_loss.capital_gain_loss_items ??= {};
  april.form_staging_data.capital_gain_loss.capital_gain_loss_items.investment_gain_loss = items;
  if (items.length) {
    april.flow ??= {};
    april.flow.investment ??= {};
    april.flow.investment.is_f1099b = true;
  }
  return items;
}

const F1099MISC_DUMP = {
  payer: "OSIEdit19-141",
  payerEin: "OSIEdit10-139-taxid",
  street: "OSIEdit4-129",
  city: "OSIEdit31-173",
  state: "OSIEdit32-175-176",
  zip: "OSIEdit33-178",
  box3: "field-OSIText56-347-402-403",
  necBox1: "field-OSIText3-439-459-460",
  scheduleC: "OSIEdit121-313-314",
};

const TIPS_OT = {
  overtime1099: "field-OSICtrlE77-1398-label",
  tipsBiz: "field-OSICtrlE75-1404-label",
};

function attachHouseholdTipsOt(pc, ...lists) {
  const overtime = money(keyedByDumpId(pc, "adjustments", TIPS_OT.overtime1099));
  const tips = money(keyedByDumpId(pc, "adjustments", TIPS_OT.tipsBiz));
  if (overtime == null && tips == null) return;
  const forms = lists.flat();
  if (forms.length !== 1) return;
  if (overtime != null) forms[0].qualified_overtime_amt = overtime;
  if (tips != null) forms[0].qualified_tips_amt = tips;
}

function miscKeyed(pc, dumpId, index) {
  const item = keyedByDumpId(pc, "ss_misc", dumpId, index);
  return item !== undefined ? item : keyedByDumpId(pc, "ss_misc", dumpId);
}

function f1099miscRows(pc) {
  const rows = pc.f1099misc?.length
    ? pc.f1099misc
    : (pc.pc_items?.ss_misc ?? []).map((item, i) => {
        const v = (dumpId) => miscKeyed(pc, dumpId, i);
        if (!v(F1099MISC_DUMP.payer) && v(F1099MISC_DUMP.box3) == null && v(F1099MISC_DUMP.necBox1) == null) return null;
        return {
          payer: v(F1099MISC_DUMP.payer),
          payer_ein: v(F1099MISC_DUMP.payerEin),
          payer_address: {
            street: v(F1099MISC_DUMP.street),
            city: v(F1099MISC_DUMP.city),
            state: v(F1099MISC_DUMP.state),
            zip: v(F1099MISC_DUMP.zip),
          },
          box3_other_income: v(F1099MISC_DUMP.box3),
          box1_nonemployee_compensation: v(F1099MISC_DUMP.necBox1),
          schedule_c: v(F1099MISC_DUMP.scheduleC),
          _keyed: item._keyed,
        };
      }).filter(Boolean);
  return rows.map((row, i) => {
    if (issuerAddress(row.payer_address)) return row;
    const v = (dumpId) => miscKeyed(pc, dumpId, i);
    return {
      ...row,
      payer_address: {
        street: v(F1099MISC_DUMP.street),
        city: v(F1099MISC_DUMP.city),
        state: v(F1099MISC_DUMP.state),
        zip: v(F1099MISC_DUMP.zip),
      },
    };
  });
}

export function convert1099MiscNec(pc, april, ids) {
  const standalone = [];
  const standaloneNec = [];
  const linked = [];
  // PC's "Form 1099-MISC/NEC" section holds both forms in one entry; box 1 NEC becomes its own 1099-NEC.
  for (const [i, row] of f1099miscRows(pc).entries()) {
    const nec = money(row.box1_nonemployee_compensation ?? miscKeyed(pc, F1099MISC_DUMP.necBox1, i));
    const box3 = money(row.box3_other_income ?? miscKeyed(pc, F1099MISC_DUMP.box3, i));
    const forms = [];
    if (nec) {
      forms.push({
        _id: newId("nec", i),
        input_form_type: "FORM_1099NEC",
        input_form_addressing_info: addressing(row, ids),
        nonemployee_compensation_amt: nec,
        schedule_c: row.schedule_c,
        _pcOwner: row.owner,
      });
    }
    if (box3 != null || !nec) {
      forms.push({
        _id: newId("misc", i),
        input_form_type: "FORM_1099MISC",
        input_form_addressing_info: addressing(row, ids),
        other_income_amount: box3,
        schedule_c: row.schedule_c,
        _pcOwner: row.owner,
      });
    }
    for (const form of forms) {
      if (row.schedule_c) linked.push(form);
      else (form.input_form_type === "FORM_1099NEC" ? standaloneNec : standalone).push(form);
    }
  }
  april.form_staging_data ??= {};
  april.form_staging_data.f1099misc_forms = standalone;
  april.form_staging_data.f1099nec_forms = [...(pc.f1099nec ?? []), ...standaloneNec];
  attachHouseholdTipsOt(pc, standalone, linked, april.form_staging_data.f1099nec_forms);
  return { standalone, linked };
}

export function convert1099G(pc, april, ids) {
  const forms = f1099gRows(pc).map((row, i) => {
    const state = selectCode(row.payer_state ?? row.state ?? row.payer_address?.state);
    const stateTax = row.state_tax_withheld;
    const stateId = row.issuer_state_id_number;
    const unemployment = row.unemployment_compensation ?? row.box1;
    // PC files both under 1099-G; the section with an amount decides. A State and Local Refunds
    // entry becomes April's refund stub (tax_refund_year, no unemployment) — amount goes on prior_year_taxable_refund_amt.
    const refundOnly = money(row.state_refund ?? row.box2) > 0 && !(money(unemployment) > 0);
    return {
      _id: newId("g", i),
      input_form_addressing_info: addressing(row, ids),
      ...(refundOnly
        ? { tax_refund_year: money(keyedByDumpId(pc, "f1099g", F1099G_DUMP.refundYear, i)) ?? 2024 }
        : { unemployment_compensation: unemployment }),
      fit_withheld: row.fit_withheld ?? row.box4,
      payer_state: state,
      ...(state || stateTax != null || stateId
        ? {
            state_input_form_info: [
              {
                ...(state ? { state } : {}),
                ...(stateId != null ? { issuer_state_id_number: stateId } : {}),
                ...(stateTax != null ? { state_tax_withheld: stateTax } : {}),
              },
            ],
          }
        : {}),
    };
  });
  const tp = forms.filter((f) => f.input_form_addressing_info.recipients?.[0]?._id === ids.primary);
  const sp = forms.filter((f) => f.input_form_addressing_info.recipients?.[0]?._id === ids.spouse);
  if (tp.length) {
    april.primary ??= {};
    april.primary.government_payments ??= {};
    april.primary.government_payments.f1099g_forms = tp;
  }
  if (sp.length) {
    april.spouse ??= {};
    april.spouse.government_payments ??= {};
    april.spouse.government_payments.f1099g_forms = sp;
  }
  return forms;
}
