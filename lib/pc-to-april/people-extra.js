import { readFileSync } from "node:fs";
import { keyedByDumpId } from "./apply-rules.js";
import { digitsOnly, filled, money, selectCode, setByPath, splitFirstName, usDateToIso, zip5 } from "./util.js";

const CLIENT = {
  spouseIpPin: "US-201-87-input",
};

const ALIMONY = {
  receivedPrimary: ["ss_misc", "field-OSICtrlE48-101-label"],
  receivedSpouse: ["ss_misc", "field-OSICtrlE49-104-label"],
  paidPrimary: ["adjustments", "field-OSICtrlE83-1484-label"],
  paidSpouse: ["adjustments", "field-OSICtrlE86-1487-label"],
};

const F4547 = {
  responsibleParty: "field-OSIText1-151-157-158",
  firstName: "OSIEdit1-52",
  firstNamePick: "OSIEdit1-53-54",
  lastName: "OSIEdit10-56",
  ssn: "OSIEdit9-44-taxid",
  dob: "OSIEdit11-46",
  sameAddress: "OSICheckBox4-49",
  street: "OSIEdit12-74",
  apt: "OSIEdit16-70",
  city: "OSIEdit17-72",
  county: "OSIEdit14-78",
  state: "OSIEdit25-88-89",
  zip: "OSIEdit26-91",
};

const K1_ADDRESS = {
  S_CORPORATION: {
    form: "k1_s_corp",
    name: "OSIEdit547-24",
    ein: "OSIEdit546-22-taxid",
    street: "OSIEdit577-135",
    city: "OSIEdit581-137",
    state: "OSIEdit586-139",
    zip: "OSIEdit588-141",
  },
  PARTNERSHIP: {
    form: "k1_partnership",
    name: "OSIEdit233-26",
    ein: "OSIEdit234-24-taxid",
    street: "OSIEdit675-153",
    city: "OSIEdit676-155",
    state: "OSIEdit677-157",
    zip: "OSIEdit678-159",
  },
};

const F8283 = {
  donee: "OSIEdit37-16-17",
  description: "OSIEdit8-191",
  fmv: "field-OSIText12-187-221-222",
  acquired: "OSIEdit13-196",
  vin: "OSIEdit27-263",
};

const F2441_PROVIDER = {
  name: "OSIEdit10-57",
  id: "OSIEdit13-63-taxid",
  idIsSsn: "OSICheckBox6-248",
};

const F1098T_PY_BOX7 = "OSICheckBox8-122";

let dictKeys;
function keyFor(form, dumpId) {
  if (!dictKeys) {
    const dict = JSON.parse(readFileSync(new URL("../../mapping/pc-federal-dictionary.json", import.meta.url)));
    dictKeys = new Map(dict.fields.map((r) => [`${r.form}|${r.dumpId}`, r.key]));
  }
  return dictKeys.get(`${form}|${dumpId}`);
}

// Hand-built list rows carry their own _keyed; prefer it over the pc_items index.
function itemValue(pc, form, dumpId, index, ownKeyed) {
  const key = keyFor(form, dumpId);
  if (key && ownKeyed && ownKeyed[key] !== undefined) return ownKeyed[key];
  return keyedByDumpId(pc, form, dumpId, index);
}

function text(v) {
  if (v == null || v === "" || v === false) return undefined;
  return String(v).trim() || undefined;
}

function norm(v) {
  return String(v ?? "").trim().toLowerCase();
}

function nonZero(v) {
  const n = money(v);
  return n != null && n !== 0 ? n : undefined;
}

function setIfMissing(obj, path, value) {
  if (value === undefined) return false;
  const parts = path.split(".");
  let cur = obj;
  for (const p of parts.slice(0, -1)) cur = cur?.[p];
  if (filled(cur?.[parts.at(-1)])) return false;
  setByPath(obj, path, value);
  return true;
}

function setGate(april, path) {
  setByPath(april, path, true);
}

// PC "(m/y)" acquired dates; negative means "various", which FTUSA handles via its Various option.
function acquiredDateIso(v) {
  const s = String(v ?? "").trim();
  if (!s || s.startsWith("-")) return undefined;
  const full = usDateToIso(s);
  if (full !== s) return full;
  const m = s.match(/^(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return undefined;
  const year = m[2].length === 2 ? (Number(m[2]) > 50 ? `19${m[2]}` : `20${m[2]}`) : m[2];
  return `${year}-${m[1].padStart(2, "0")}-01`;
}

function convertClientExtras(pc, april) {
  const k = (dumpId) => keyedByDumpId(pc, "client", dumpId);
  const pin = digitsOnly(text(k(CLIENT.spouseIpPin)));
  if (pin && setIfMissing(april, "spouse.basic_info.pin.identity_protection_pin.ip_pin", pin)) {
    setGate(april, "spouse.basic_info.pin.identity_protection_pin.is_ip_pin");
  }
}

function convertAlimony(pc, april) {
  const amt = ([form, dumpId]) => nonZero(keyedByDumpId(pc, form, dumpId));
  const add = (who, listPath, field, value) => {
    if (value === undefined) return false;
    const existing = april[who]?.[listPath.split(".")[0]]?.[listPath.split(".")[1]];
    if (Array.isArray(existing) && existing.length) return false;
    setByPath(april, `${who}.${listPath}`, [{ [field]: value }]);
    return true;
  };
  const received = [
    add("primary", "alimony_income.alimony_income_items", "alimony_received", amt(ALIMONY.receivedPrimary)),
    add("spouse", "alimony_income.alimony_income_items", "alimony_received", amt(ALIMONY.receivedSpouse)),
  ].some(Boolean);
  const paid = [
    add("primary", "alimony_payments.alimony_payment_items", "alimony_paid", amt(ALIMONY.paidPrimary)),
    add("spouse", "alimony_payments.alimony_payment_items", "alimony_paid", amt(ALIMONY.paidSpouse)),
  ].some(Boolean);
  if (received) setGate(april, "primary.life_events.sections_used.is_alimony_received_selected");
  if (paid) setGate(april, "primary.life_events.sections_used.is_alimony_paid_selected");
}

function matchDependent(deps, child) {
  const ssn = digitsOnly(child.ssn);
  if (ssn) {
    const bySsn = deps.find((d) => digitsOnly(d.identification?.ssn_social_security_number) === ssn);
    if (bySsn) return bySsn;
  }
  const first = norm(splitFirstName(child.first));
  if (!first) return undefined;
  const named = deps.filter((d) => norm(splitFirstName(d.basic_info?.name?.first_name)) === first);
  if (named.length <= 1) return named[0];
  const dob = child.dob ? usDateToIso(String(child.dob).trim()) : undefined;
  const last = norm(child.last);
  return named.find((d) => dob && d.basic_info?.age?.birth_date === dob)
    ?? (last ? named.find((d) => norm(d.basic_info?.name?.last_name) === last) : undefined);
}

function convertTrumpAccounts(pc, april) {
  const deps = april.related_parties ?? [];
  const entries = pc.pc_items?.f4547 ?? [];
  const used = new Set();
  entries.forEach((_, i) => {
    const v = (dumpId) => keyedByDumpId(pc, "f4547", dumpId, i);
    const pick = text(v(F4547.firstNamePick))?.replace(/^\s*\d+\s*=\s*/, "");
    const dep = matchDependent(deps.filter((d) => !used.has(d)), {
      ssn: v(F4547.ssn),
      first: text(v(F4547.firstName)) ?? pick,
      last: text(v(F4547.lastName)),
      dob: text(v(F4547.dob)),
    });
    if (!dep) return;
    const account = {};
    const same = v(F4547.sameAddress);
    if (same === true) account.is_same_address_as_primary = true;
    const address = {};
    if (text(v(F4547.street))) address.address_line_1 = text(v(F4547.street));
    if (text(v(F4547.apt))) address.apt_number = text(v(F4547.apt));
    if (text(v(F4547.city))) address.city = text(v(F4547.city));
    if (text(v(F4547.state))) address.state = selectCode(text(v(F4547.state)));
    if (text(v(F4547.zip))) address.zip_code = zip5(text(v(F4547.zip)));
    if (Object.keys(address).length) account.residency_address = address;
    if (text(v(F4547.county))) account.county = text(v(F4547.county));
    if (!Object.keys(account).length) return;
    used.add(dep);
    const spouseResponsible = String(v(F4547.responsibleParty) ?? "").trim() === "1";
    const owner = spouseResponsible ? april.spouse?._id : april.primary?._id;
    if (owner) account.responsible_party_owner = { _id: owner };
    // Filing a 4547 for the child is the election; the Yes gate reveals the address questions.
    account.is_wants_contribution = true;
    dep.dependent_info ??= {};
    dep.dependent_info.qualifiers ??= {};
    dep.dependent_info.qualifiers.trump_account = { ...account, ...(dep.dependent_info.qualifiers.trump_account ?? {}) };
  });
}

function k1Key(name, ein) {
  const d = digitsOnly(ein);
  return { ein: d || undefined, name: norm(name) || undefined };
}

function convertK1Addresses(pc, april) {
  const forms = april.form_staging_data?.k1_related?.k1_forms ?? [];
  const used = { S_CORPORATION: new Set(), PARTNERSHIP: new Set() };
  for (const k1 of forms) {
    const spec = K1_ADDRESS[k1.k1_type];
    if (!spec) continue;
    const issuer = k1.input_form_addressing_info?.issuer ?? {};
    const want = k1Key(issuer.name ?? k1.issuer_name, issuer.tin_tax_identification_number);
    const items = pc.pc_items?.[spec.form] ?? [];
    const index = items.findIndex((_, i) => {
      if (used[k1.k1_type].has(i)) return false;
      const have = k1Key(keyedByDumpId(pc, spec.form, spec.name, i), keyedByDumpId(pc, spec.form, spec.ein, i));
      return (want.ein && have.ein === want.ein) || (!want.ein && want.name && have.name === want.name)
        || (want.ein && !have.ein && want.name && have.name === want.name);
    });
    if (index < 0) continue;
    used[k1.k1_type].add(index);
    const v = (dumpId) => text(keyedByDumpId(pc, spec.form, dumpId, index));
    const base = "input_form_addressing_info.issuer.address";
    setIfMissing(k1, `${base}.address_line_1`, v(spec.street));
    setIfMissing(k1, `${base}.city`, v(spec.city));
    setIfMissing(k1, `${base}.state`, v(spec.state) ? selectCode(v(spec.state)) : undefined);
    setIfMissing(k1, `${base}.zip_code`, v(spec.zip) ? zip5(v(spec.zip)) : undefined);
  }
}

function convertNoncash(pc, april) {
  const listed = april.primary?.charity?.noncash_contributions ?? [];
  const rows = pc.pc_items?.f8283_a ?? [];
  if (!listed.length || !rows.length) return;
  const used = new Set();
  for (const item of listed) {
    const index = rows.findIndex((_, i) => {
      if (used.has(i)) return false;
      const v = (dumpId) => keyedByDumpId(pc, "f8283_a", dumpId, i);
      const fmv = money(v(F8283.fmv));
      const sameName = norm(v(F8283.donee)) === norm(item.charity_name);
      const sameDesc = norm(v(F8283.description)) === norm(item.property_description);
      const sameFmv = (fmv ?? null) === (item.fmv_amt ?? null);
      return sameName && sameDesc && sameFmv;
    });
    if (index < 0) continue;
    used.add(index);
    const v = (dumpId) => keyedByDumpId(pc, "f8283_a", dumpId, index);
    setIfMissing(item, "vehicle_identification_number", text(v(F8283.vin)));
    setIfMissing(item, "donor_acquired_date", acquiredDateIso(v(F8283.acquired)));
  }
}

function convertCaregiverSsn(pc, april) {
  const caregivers = april.primary?.cdcc_child_dependent_care_credit?.caregivers ?? [];
  const hand = pc.f2441_providers?.length ? pc.f2441_providers : pc.childcare ?? [];
  const count = Math.max(hand.length, pc.pc_items?.f2441_providers?.length ?? 0);
  const used = new Set();
  for (const care of caregivers) {
    const name = norm(care.business?.name);
    const ein = digitsOnly(care.business?.ein_employer_identification_number);
    let index = -1;
    for (let i = 0; i < count && index < 0; i++) {
      if (used.has(i)) continue;
      const row = hand[i] ?? {};
      const rowName = norm(itemValue(pc, "f2441_providers", F2441_PROVIDER.name, i, row._keyed) ?? row.name ?? row.provider_name);
      const rowId = digitsOnly(row.ein ?? itemValue(pc, "f2441_providers", F2441_PROVIDER.id, i, row._keyed));
      if ((name && rowName === name) || (!name && ein && rowId === ein)) index = i;
    }
    if (index < 0) continue;
    used.add(index);
    const row = hand[index] ?? {};
    if (itemValue(pc, "f2441_providers", F2441_PROVIDER.idIsSsn, index, row._keyed) !== true) continue;
    const ssn = ein || digitsOnly(row.ein ?? itemValue(pc, "f2441_providers", F2441_PROVIDER.id, index, row._keyed));
    if (!ssn) continue;
    setByPath(care, "person.ssn_social_security_number", ssn);
    // An SSN in the EIN box fails FTUSA's EIN check; the provider's TIN belongs in one box only.
    if (care.business) delete care.business.ein_employer_identification_number;
  }
}

function convert1098tBox7(pc, april) {
  const rows = april.form_staging_data?.educational_expenses ?? [];
  const hand = pc.f1098t ?? [];
  rows.forEach((row, i) => {
    const src = hand[i];
    const form = row.f1098t_forms?.[0];
    if (!src || !form) return;
    if (norm(form.input_form_addressing_info?.issuer?.name) !== norm(src.institution_name)) return;
    if (itemValue(pc, "f1098t", F1098T_PY_BOX7, i, src._keyed) === true) {
      setIfMissing(form, "is_prior_year_1098t_with_box7_checked", true);
    }
  });
}

export function convertPeopleExtra(pc, april) {
  pc = pc?.profile ?? pc;
  convertClientExtras(pc, april);
  convertAlimony(pc, april);
  convertTrumpAccounts(pc, april);
  convertK1Addresses(pc, april);
  convertNoncash(pc, april);
  convertCaregiverSsn(pc, april);
  convert1098tBox7(pc, april);
  return april;
}
