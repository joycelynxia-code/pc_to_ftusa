import { keyedByDumpId } from "./apply-rules.js";
import { digitsOnly, filled, issuerAddress, money, newId, recipientsFor, selectCode, setByPath } from "./util.js";

const W2G_DUMP = {
  payer: "OSIEdit135-27",
  payerQuick: "QuickEntry-cell2-input-idx-0",
  payerEin: "OSIEdit1-25-taxid",
  street: "OSIEdit2-31",
  city: "OSIEdit140-33",
  state: "OSIEdit138-35",
  zip: "OSIEdit139-37",
  spouse: "OSICheckBox5-147",
  spouseQuick: "QuickEntry-3-idx-0",
  winnings: "field-OSICtrlE10-112-label",
  winningsQuick: "field-QuickEntry-cell4-input-idx-0-label",
  fit: "field-OSICtrlE23-130-label",
  fitQuick: "field-QuickEntry-cell5-input-idx-0-label",
  stateName: "OSIEdit4-124",
  stateId: "OSIEdit5-126",
  stateWinnings: "field-OSICtrlE25-156-label",
  stateTax: "field-OSICtrlE6-143-label",
  localWinnings: "field-OSICtrlE32-162-label",
  localTax: "field-OSICtrlE31-159-label",
  localName: "OSIEdit33-165-166",
};

const F1099INT_DUMP = {
  payer: "OSIEdit1-22",
  payerEin: "OSIEdit3-504-taxid",
  oid: "field-OSICtrlE16-188-label",
  foreignCountry1116: "OSIEdit41-457",
  foreignAccount: "OSICheckBox4-396",
  foreignAccountCountry: "OSIEdit22-392-393",
};

const F1099DIV_DUMP = { foreignCountry1116: "OSIEdit37-550" };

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
  fit: "field-OSIText6-43-195-196",
  taxableGrants: "field-OSIText12-124-133-134",
};

// PC select values arrive as "CODE = Label"; April wants the label text.
function selectLabel(v) {
  if (!filled(v)) return undefined;
  const m = String(v).match(/^\s*[^=]+?\s*=\s*(.+)$/);
  return (m ? m[1] : String(v)).trim() || undefined;
}

function compact(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== "") out[k] = v;
  return Object.keys(out).length ? out : undefined;
}

function spouseOnReturn(april) {
  const status = april.household?.filing_status?.federal;
  const sp = april.spouse ?? {};
  return status === "MFJ" || status === "MFS" || filled(sp.basic_info?.name?.last_name) || filled(sp.identification?.ssn_social_security_number);
}

function idsOf(april) {
  return { primary: april.primary?._id, spouse: april.spouse?._id };
}

function convertW2g(pc, april) {
  const ids = idsOf(april);
  const hasSpouse = spouseOnReturn(april);
  const forms = (pc.pc_items?.w2g ?? []).map((_, i) => {
    const v = (dumpId) => keyedByDumpId(pc, "w2g", dumpId, i);
    const payer = v(W2G_DUMP.payer) ?? v(W2G_DUMP.payerQuick);
    const winnings = money(v(W2G_DUMP.winnings) ?? v(W2G_DUMP.winningsQuick));
    if (!filled(payer) && winnings == null) return null;
    const isSpouse = hasSpouse && (v(W2G_DUMP.spouse) === true || v(W2G_DUMP.spouseQuick) === true);
    const address = issuerAddress({ street: v(W2G_DUMP.street), city: v(W2G_DUMP.city), state: v(W2G_DUMP.state), zip: v(W2G_DUMP.zip) });
    const stateRow = compact({
      state: selectCode(v(W2G_DUMP.stateName)),
      issuer_state_id_number: v(W2G_DUMP.stateId),
      state_amount: money(v(W2G_DUMP.stateWinnings)),
      state_tax_withheld: money(v(W2G_DUMP.stateTax)),
    });
    const localRow = compact({
      local_amount: money(v(W2G_DUMP.localWinnings)),
      local_tax_withheld: money(v(W2G_DUMP.localTax)),
      locality_name: selectLabel(v(W2G_DUMP.localName)),
    });
    const ein = v(W2G_DUMP.payerEin);
    return {
      _id: newId("w2g", i),
      input_form_addressing_info: {
        issuer: compact({ name: payer, tin_tax_identification_number: digitsOnly(ein) || ein, address }) ?? {},
        recipients: recipientsFor(isSpouse ? "spouse" : "taxpayer", ids),
      },
      ...compact({ reportable_winnings: winnings, fit_withheld: money(v(W2G_DUMP.fit) ?? v(W2G_DUMP.fitQuick)) }),
      ...(stateRow ? { state_input_form_info: [stateRow] } : {}),
      ...(localRow ? { locality_info: [localRow] } : {}),
    };
  }).filter(Boolean);
  if (!forms.length) return;
  setByPath(april, "form_staging_data.gambling_income.w2g_forms", forms);
  setByPath(april, "primary.gambling_income.is_w2g", true);
  setByPath(april, "primary.life_events.income_generated.is_gambling_income", true);
}

// PC keeps OID inside its 1099-INT entry. Box 2/4 on that screen are the same dumpIds already
// mapped onto f1099int_forms, so they stay there (copying them to the OID form would double count).
function convertOidAndForeign(pc, april) {
  const intForms = april.form_staging_data?.interest_income?.f1099int_forms ?? [];
  const oidForms = [];
  const countries = [];
  let foreignAccount = false;
  (pc.pc_items?.f1099int ?? []).forEach((_, i) => {
    const v = (dumpId) => keyedByDumpId(pc, "f1099int", dumpId, i);
    const intForm = intForms[i];
    const country = pcCountryName(v(F1099INT_DUMP.foreignCountry1116));
    if (intForm && filled(country) && intForm.foreign_country_or_us_possession == null) intForm.foreign_country_or_us_possession = String(country);
    if (v(F1099INT_DUMP.foreignAccount) === true) foreignAccount = true;
    const acctCountry = selectLabel(v(F1099INT_DUMP.foreignAccountCountry));
    if (acctCountry && !countries.includes(acctCountry)) countries.push(acctCountry);
    const oid = money(v(F1099INT_DUMP.oid));
    if (oid == null || oid === 0) return;
    const issuer = intForm?.input_form_addressing_info?.issuer ?? {};
    const ein = issuer.tin_tax_identification_number ?? v(F1099INT_DUMP.payerEin);
    oidForms.push({
      _id: newId("oid", i),
      input_form_addressing_info: {
        issuer: compact({ name: issuer.name ?? v(F1099INT_DUMP.payer), tin_tax_identification_number: digitsOnly(ein) || ein }) ?? {},
        recipients: intForm?.input_form_addressing_info?.recipients ?? recipientsFor("taxpayer", idsOf(april)),
      },
      oid_amount: oid,
    });
  });
  if (oidForms.length) {
    setByPath(april, "form_staging_data.interest_income.f1099oid_forms", oidForms);
    setByPath(april, "flow.investment.is_f1099oid", true);
  }
  if (foreignAccount || countries.length) {
    setByPath(april, "primary.capital_gain_loss.schedule_b.is_foreign_accounts", true);
    if (countries.length) setByPath(april, "primary.capital_gain_loss.schedule_b.countries", countries.map((name) => ({ name })));
  }

  const divForms = april.form_staging_data?.dividend_income?.f1099div_forms ?? [];
  (pc.pc_items?.f1099div ?? []).forEach((_, i) => {
    const country = pcCountryName(keyedByDumpId(pc, "f1099div", F1099DIV_DUMP.foreignCountry1116, i));
    const form = divForms[i];
    if (form && filled(country) && form.foreign_country_or_us_possession == null) form.foreign_country_or_us_possession = String(country);
  });
}

function sourceIndex(form) {
  const m = String(form?._id ?? "").match(/^pc-g-(\d+)$/);
  return m ? Number(m[1]) : undefined;
}

function pcOwnerIsSpouse(raw) {
  const s = String(raw ?? "").trim();
  return s === "1" || /^1\s*=/.test(s);
}

function fill1099g(pc, form, i) {
  const v = (dumpId) => keyedByDumpId(pc, "f1099g", dumpId, i);
  const setIfMissing = (key, value) => {
    if (value !== undefined && form[key] == null) form[key] = value;
  };
  setIfMissing("unemployment_compensation", money(v(F1099G_DUMP.unemployment)));
  setIfMissing("fit_withheld", money(v(F1099G_DUMP.fit)));
  setIfMissing("taxable_grants", money(v(F1099G_DUMP.taxableGrants)));
  form.input_form_addressing_info ??= {};
  const issuer = (form.input_form_addressing_info.issuer ??= {});
  const payer = v(F1099G_DUMP.payer);
  const ein = v(F1099G_DUMP.payerEin);
  if (!filled(issuer.name) && filled(payer)) issuer.name = payer;
  if (!filled(issuer.tin_tax_identification_number) && filled(ein)) issuer.tin_tax_identification_number = digitsOnly(ein) || ein;
  const addr = issuerAddress({ street: v(F1099G_DUMP.street), city: v(F1099G_DUMP.city), state: v(F1099G_DUMP.state), zip: v(F1099G_DUMP.zip) });
  if (addr) issuer.address = { ...addr, ...(issuer.address ?? {}) };
}

function convertSpouse1099g(pc, april) {
  const ids = idsOf(april);
  const hasSpouse = spouseOnReturn(april);
  const items = pc.pc_items?.f1099g ?? [];
  const primary = april.primary?.government_payments?.f1099g_forms ?? [];
  const spouse = april.spouse?.government_payments?.f1099g_forms ?? [];
  if (!primary.length && !spouse.length) return;

  const keepPrimary = [];
  const moved = [...spouse];
  for (const form of primary) {
    const i = sourceIndex(form);
    const ownerRaw = i != null ? keyedByDumpId(pc, "f1099g", F1099G_DUMP.owner, i) : undefined;
    if (hasSpouse && pcOwnerIsSpouse(ownerRaw)) {
      form.input_form_addressing_info ??= {};
      form.input_form_addressing_info.recipients = recipientsFor("spouse", ids);
      moved.push(form);
    } else keepPrimary.push(form);
  }
  for (const form of [...keepPrimary, ...moved]) {
    const i = sourceIndex(form);
    if (i != null && items[i]) fill1099g(pc, form, i);
  }
  // applyRules fills the primary list by position; carry each form's own PC entry once positions drift.
  keepPrimary.forEach((form, pos) => {
    const i = sourceIndex(form);
    if (i != null && i !== pos && items[i]?._keyed) form._keyed = items[i]._keyed;
  });

  if (keepPrimary.length) {
    setByPath(april, "primary.government_payments.f1099g_forms", keepPrimary);
    setByPath(april, "primary.government_payments.is_f1099g", true);
  } else if (april.primary?.government_payments) delete april.primary.government_payments.f1099g_forms;
  if (moved.length) {
    setByPath(april, "spouse.government_payments.f1099g_forms", moved);
    setByPath(april, "spouse.government_payments.is_f1099g", true);
  }
  if ([...keepPrimary, ...moved].some((f) => Number(f.unemployment_compensation) > 0)) {
    setByPath(april, "primary.life_events.sections_used.is_unemployment_selected", true);
  }
  // Box 2 (State and Local Refunds) totals per owner, after owners are final.
  const refundTotal = (forms) =>
    forms.reduce((sum, f) => {
      const i = sourceIndex(f);
      return sum + (i != null ? money(keyedByDumpId(pc, "f1099g", F1099G_DUMP.stateRefund, i)) ?? 0 : 0);
    }, 0);
  for (const [who, forms] of [["primary", keepPrimary], ["spouse", moved]]) {
    const total = refundTotal(forms);
    if (total > 0) setByPath(april, `${who}.government_payments.prior_year_taxable_refund_amt`, total);
  }
}

// PC country selects read "Canada = CA" or "CA = Canada"; keep the country name. "See Details" and
// "Other Country (Various)" name no single country, so they stay blank.
function pcCountryName(v) {
  if (!filled(v)) return undefined;
  const name = String(v).split(/\s*=\s*/).map((x) => x.trim()).find((x) => x.length > 2);
  if (!name || /see details|various|^other country/i.test(name)) return undefined;
  return name;
}

export function convertIncomeExtra(pc, april) {
  pc = pc?.profile ?? pc;
  convertW2g(pc, april);
  convertOidAndForeign(pc, april);
  convertSpouse1099g(pc, april);
  return april;
}
