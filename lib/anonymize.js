// Cleans a raw april payload for FTUSA-automation testing: strips fields
// that aren't needed to fill/compare a return, and replaces PII with
// fake-but-plausibly-formatted values. Mirrors the manual pass done
// earlier by hand on the first sample payload — see the walkthrough plan
// for the reasoning behind each category.
//
// Usage:
//   node lib/anonymize.js <input> <output>

import { readFile, writeFile } from "fs/promises";
import { pathToFileURL } from "node:url";

function repairJsonText(text) {
  return text
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/,(\s*[}\]])/g, "$1"); // trailing commas before } or ]
}

// --- generic recursive strips: drop these keys wherever they appear ---

const STRIP_KEYS_ANYWHERE = new Set([
  "uploaded_document", // file paths / OCR status — not needed to fill or compare
]);

const BANK_KEYS_ANYWHERE = new Set([
  "account_number",
  "routing_number",
  "bank_accounts",
  "preferred_partner_bank_account",
]);

function stripKeysRecursive(node, keys) {
  if (Array.isArray(node)) {
    node.forEach((item) => stripKeysRecursive(item, keys));
  } else if (node && typeof node === "object") {
    for (const key of Object.keys(node)) {
      if (keys.has(key)) {
        delete node[key];
      } else {
        stripKeysRecursive(node[key], keys);
      }
    }
  }
}

// Every income document's input_form_addressing_info.recipients is an
// array of `{ _id }` references back to profile.primary._id / spouse._id —
// on a joint return this is how april (and now the crosswalk — see
// personal.js's resolveOwnerFlag) determines whose W-2/1099 a document is,
// for FTUSA's "Skyler/Jane/Both" ts_flag questions. `_id` is otherwise
// pure april/product bookkeeping and gets stripped everywhere (see
// STRIP_KEYS_ANYWHERE above) — this is the one exception: keep it on each
// recipient entry. profile.primary._id/spouse._id themselves are restored
// separately in main(), since "primary"/"spouse" aren't array entries this
// function's keyname check can key off of.
function stripIdsExceptRecipients(node, keepId = false) {
  if (Array.isArray(node)) {
    node.forEach((item) => stripIdsExceptRecipients(item, keepId));
    return;
  }
  if (!node || typeof node !== "object") return;
  for (const key of Object.keys(node)) {
    if (key === "_id") {
      if (!keepId) delete node[key];
      continue;
    }
    stripIdsExceptRecipients(node[key], key === "recipients");
  }
}

// Removes now-empty objects left behind by stripKeysRecursive (e.g. a
// "recipients": [{ "_id": "..." }] entry that held nothing but an id).
function pruneEmptyObjects(node) {
  if (Array.isArray(node)) {
    node.forEach(pruneEmptyObjects);
    for (let i = node.length - 1; i >= 0; i--) {
      if (isEmptyObject(node[i])) node.splice(i, 1);
    }
  } else if (node && typeof node === "object") {
    for (const key of Object.keys(node)) {
      pruneEmptyObjects(node[key]);
      if (isEmptyObject(node[key])) delete node[key];
    }
  }
}

function isEmptyObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0;
}

// Every income document carries its own redundant "form_owner_first_name"
// tag, separate from primary.basic_info.name — replace it everywhere too.
function replaceOwnerNames(node, fakeFirstName) {
  if (Array.isArray(node)) {
    node.forEach((item) => replaceOwnerNames(item, fakeFirstName));
  } else if (node && typeof node === "object") {
    for (const key of Object.keys(node)) {
      if (key === "form_owner_first_name" && typeof node[key] === "string") {
        node[key] = fakeFirstName;
      } else {
        replaceOwnerNames(node[key], fakeFirstName);
      }
    }
  }
}

// --- explicit whole-branch drops: april/product bookkeeping, not tax data ---

const DROP_PATHS = [
  "household.application_household_metadata", // device/session/partner billing
  "household.submissions", // post-filing acceptance status, not filing input
  "pro", // april's own DIY/DIFM/DIWM pricing flags
  "ofx",
  "consulting",
  "primary.application_person_metadata", // consent/signature records
  "flow.investment", // UI entry-method bookkeeping, redundant with the actual docs
  "flow.pro",
  "flow.pro_review",
];

function dropPath(root, path) {
  const parts = path.split(".");
  const key = parts.pop();
  let node = root;
  for (const part of parts) {
    if (node == null) return;
    node = node[part];
  }
  if (node && key in node) delete node[key];
}

// --- fake-but-plausibly-formatted replacements ---

const STREET_NAMES = ["Main St", "Oak Ave", "Maple Dr", "Cedar Ln", "5th St", "Elm St"];

function randomOf(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function fakeSsn() {
  // Valid per SSA's post-2011 randomization scheme: area 001-665 (excludes
  // 000, 666, and the 900-999 ITIN range), group 01-99 (excludes 00),
  // serial 0001-9999 (excludes 0000).
  const area = 1 + Math.floor(Math.random() * 665);
  const group = 1 + Math.floor(Math.random() * 99);
  const serial = 1 + Math.floor(Math.random() * 9999);
  return `${String(area).padStart(3, "0")}-${String(group).padStart(2, "0")}-${String(serial).padStart(4, "0")}`;
}

function fakeDigits(length) {
  let out = "";
  for (let i = 0; i < length; i++) out += Math.floor(Math.random() * 10);
  return out;
}

function fakePhone() {
  return "510" + "555" + fakeDigits(4); // 555-01XX-style fictional-number convention
}

function fakeLicenseNumber() {
  return randomOf("ABCDEFGHJKLMNPQRSTUVWXYZ".split("")) + fakeDigits(7);
}

function fakeStreetAddress() {
  return `${1 + Math.floor(Math.random() * 998)} ${randomOf(STREET_NAMES)}`;
}

function fakeHex(length) {
  let out = "";
  for (let i = 0; i < length; i++) out += "0123456789ABCDEF"[Math.floor(Math.random() * 16)];
  return out;
}

// original → fake values recorded while anonymizing the payload, so the
// federal/state XML gets the exact same fakes (SSNs, names, address, PINs).
function newSubs() {
  return { digits: new Map(), lastNames: new Set(), addresses: new Map(), licenses: new Map(), memo: new Map() };
}

function recordDigits(subs, original, fake) {
  const o = String(original).replace(/\D/g, "");
  if (subs && o) subs.digits.set(o, String(fake).replace(/\D/g, ""));
}

// --- identity anonymization: name / SSN / phone / license / pins / address ---
// city/state/zip/county are left untouched — they affect state-return logic.
// birth_date is also left untouched (never referenced below) — it affects
// age-based logic (dependent qualification, standard deduction, etc.), so
// changing it could change what the correct filled-in return looks like.
// first_name is kept as-is and last_name defaults to "Doe" for everyone
// (primary, spouse, dependents) — per instructions.

function anonymizeIdentity({ basicInfo, identification, address } = {}, subs) {
  let firstName;
  if (basicInfo?.name) {
    firstName = basicInfo.name.first_name;
    if (basicInfo.name.last_name) subs?.lastNames.add(basicInfo.name.last_name);
    basicInfo.name.last_name = "Doe";
  }
  if (basicInfo?.contact_info) {
    // delete basicInfo.contact_info.email_address;
    if (basicInfo.contact_info.phone_number) {
      const fake = fakePhone();
      recordDigits(subs, basicInfo.contact_info.phone_number, fake);
      basicInfo.contact_info.phone_number = fake;
    }
  }
  const ipPin = basicInfo?.pin?.identity_protection_pin;
  if (ipPin?.ip_pin) {
    const fake = fakeDigits(ipPin.ip_pin.length);
    recordDigits(subs, ipPin.ip_pin, fake);
    ipPin.ip_pin = fake;
  }

  const ssPin = basicInfo?.pin?.self_select_pin?.federal;
  if (ssPin?.next_year_self_select_pin) {
    const fake = fakeDigits(ssPin.next_year_self_select_pin.length);
    recordDigits(subs, ssPin.next_year_self_select_pin, fake);
    ssPin.next_year_self_select_pin = fake;
  }

  const license = basicInfo?.drivers_license_or_state_id;
  if (license?.id_number) {
    const fake = fakeLicenseNumber();
    subs?.licenses.set(String(license.id_number).toUpperCase(), fake);
    license.id_number = fake;
  }

  if (identification?.ssn_social_security_number) {
    const fake = fakeSsn();
    recordDigits(subs, identification.ssn_social_security_number, fake);
    identification.ssn_social_security_number = fake;
  }

  const residency = address?.residency_address;
  if (residency) {
    const fake = fakeStreetAddress();
    if (residency.address_line_1) subs?.addresses.set(norm(residency.address_line_1), fake);
    residency.address_line_1 = fake;
    if (residency.apt_number) {
      subs?.addresses.set(norm(residency.apt_number), "Apt 100");
      residency.apt_number = "Apt 100";
    }
  }

  return firstName;
}

function norm(text) {
  return String(text).trim().replace(/\s+/g, " ").toUpperCase();
}

function anonymizeDependent(relatedParty, subs) {
  anonymizeIdentity(
    {
      basicInfo: relatedParty.basic_info,
      identification: relatedParty.identification,
    },
    subs
  );

  const trumpAccount = relatedParty.dependent_info?.qualifiers?.trump_account;
  if (trumpAccount) {
    // delete trumpAccount.responsible_party_owner_email_address;
    if (trumpAccount.responsible_party_owner_phone_number) {
      const fake = fakePhone();
      recordDigits(subs, trumpAccount.responsible_party_owner_phone_number, fake);
      trumpAccount.responsible_party_owner_phone_number = fake;
    }
  }
}

// --- anonymize one payload object (mutates a clone; returns the clone) ---

export function anonymizePayload(data, subs) {
  const out = JSON.parse(JSON.stringify(data));
  const profile = out.profile;
  if (!profile) throw new Error('Input is missing a top-level "profile" key.');

  // Stashed before the strip and restored after — see
  // stripIdsExceptRecipients's comment for why these two specifically
  // survive alongside the recipients[]._id references that point at them.
  const primaryId = profile.primary?._id;
  const spouseId = profile.spouse?._id;

  stripKeysRecursive(profile, STRIP_KEYS_ANYWHERE);
  stripIdsExceptRecipients(profile);
  if (profile.primary && primaryId != null) profile.primary._id = primaryId;
  if (profile.spouse && spouseId != null) profile.spouse._id = spouseId;
  for (const drop of DROP_PATHS) dropPath(profile, drop);
  stripKeysRecursive(profile, BANK_KEYS_ANYWHERE);
  // Employer/issuer info (including EIN/TIN) is kept as-is — per
  // instructions, no anonymization pass over tin_tax_identification_number.
  pruneEmptyObjects(profile); // cleans up e.g. recipients: [{}] left behind by the _id strip (now only for docs with truly no owner recorded)

  const primaryFirstName = anonymizeIdentity({
    basicInfo: profile.primary?.basic_info,
    identification: profile.primary?.identification,
    address: profile.primary?.address,
  }, subs);
  replaceOwnerNames(profile, primaryFirstName); // form_owner_first_name on every income document

  if (profile.spouse) {
    anonymizeIdentity({
      basicInfo: profile.spouse.basic_info,
      identification: profile.spouse.identification,
      address: profile.spouse.address,
    }, subs);
  }

  for (const relatedParty of profile.related_parties ?? []) {
    anonymizeDependent(relatedParty, subs);
  }

  return out;
}

// --- e-file XML (federal + state) ---
// Same fakes as the payload via `subs`, plus tag-based rules for PII that only
// the XML carries (signature PINs, IP/device, bank). Amounts, EINs, employer
// names/addresses, city/state/zip, birth dates and email stay, mirroring the
// payload policy. Text-only edits: IRS name lines contain a raw "<"
// ("PARKER J & ALYSSA M<BETTAG"), so this tokenizes tags instead of parsing.

const XML_TAG_RE = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s[^<>]*)?)(\/?)>/g;
const ORG_CTX_RE = /Employer|Payer|Lender|Issuer|Preparer|Business|Trustee|Institution|Partnership|Corporation|Paid|Filer?Organization/;
const PERSON_CTX_RE = /^(Filer|Primary|Secondary|Spouse|Taxpayer|Employee|Recipient|Dependent|PrincipalResidence|Borrower|Student|Mailing|Home)/;

function isPersonContext(stack) {
  for (let i = stack.length - 1; i >= 0; i--) {
    if (ORG_CTX_RE.test(stack[i])) return false;
    if (PERSON_CTX_RE.test(stack[i])) return true;
  }
  return false;
}

function memoFake(subs, kind, original, make) {
  const key = `${kind}:${original}`;
  if (!subs.memo.has(key)) subs.memo.set(key, make());
  return subs.memo.get(key);
}

function matchCase(original, fake) {
  return original === original.toUpperCase() ? fake.toUpperCase() : fake;
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function anonymizeXmlText(tag, stack, text, subs) {
  const value = text.trim();
  const digits = value.replace(/\D/g, "");
  const isDigits = /^[\d-]+$/.test(value) && digits.length > 0;

  if (isDigits && (/SSN|ITIN/.test(tag) || /PIN$/.test(tag) || /Phone/i.test(tag))) {
    return subs.digits.get(digits) ??
      memoFake(subs, "digits", digits, () => (/SSN|ITIN/.test(tag) ? fakeSsn().replace(/-/g, "") : fakeDigits(digits.length)));
  }
  if (tag === "IPv4AddressTxt") return memoFake(subs, "ip", value, () => `192.0.2.${1 + Math.floor(Math.random() * 254)}`);
  if (tag === "IPv6AddressTxt") return memoFake(subs, "ip", value, () => `2001:db8::${fakeHex(4).toLowerCase()}`);
  if (tag === "DeviceId") return memoFake(subs, "hex", value, () => fakeHex(value.length));
  if (/Routing|Account(Num|Number)$/.test(tag) && isDigits) {
    return memoFake(subs, "digits", digits, () => fakeDigits(digits.length));
  }
  if (/(DrvrLcns|DriversLicense|StateIssdId|StateIssuedId).*(Num|Txt)$/.test(tag)) {
    return subs.licenses.get(value.toUpperCase()) ?? memoFake(subs, "license", value, fakeLicenseNumber);
  }
  if (/NameControlTxt$/.test(tag) && /^(Primary|Spouse|Dependent|Taxpayer)/.test(tag)) return "DOE";
  if (/^(LastName|LastNm|PersonLastNm|DependentLastNm)$/.test(tag)) return matchCase(value, "Doe");
  if (/^AddressLine[12]Txt$/.test(tag) && isPersonContext(stack)) {
    const fake = subs.addresses.get(norm(value)) ?? memoFake(subs, "address", norm(value), fakeStreetAddress);
    return matchCase(value, fake);
  }

  let out = text;
  for (const lastName of subs.lastNames) {
    out = out.replace(new RegExp(`\\b${escapeRegex(lastName)}\\b`, "gi"), (m) => matchCase(m, "Doe"));
  }
  const addressFake = subs.addresses.get(norm(out));
  if (addressFake) return matchCase(value, addressFake);
  for (const [original, fake] of subs.digits) {
    if (original.length < 4) continue;
    out = out.replace(new RegExp(`(?<!\\d)${original}(?!\\d)`, "g"), fake);
  }
  return out;
}

export function anonymizeXml(xml, subs) {
  if (!xml) return xml;
  let out = "";
  let last = 0;
  const stack = [];
  for (const m of xml.matchAll(XML_TAG_RE)) {
    const text = xml.slice(last, m.index);
    const leafTag = stack[stack.length - 1];
    const isLeafText = text && m[1] && m[2] === leafTag;
    out += isLeafText ? anonymizeXmlText(leafTag, stack, text, subs) : text;
    out += m[0];
    last = m.index + m[0].length;
    const [, closing, name, , selfClosing] = m;
    if (closing) {
      const idx = stack.lastIndexOf(name);
      if (idx !== -1) stack.length = idx;
    } else if (!selfClosing && !name.startsWith("?")) {
      stack.push(name);
    }
  }
  return out + xml.slice(last);
}

// --- ProConnect payloads (PC_automation/normalize-proconnect.js) ---
// Same policy as anonymizePayload: first names kept, last names -> "Doe",
// SSN/phone/IP PIN/street faked, payer/business EINs kept. A person's SSN
// and last name also appear on forms (e.g. f1098t student), so those copies
// get the same fakes.

function anonymizePcPerson(person, subs) {
  if (!person) return;
  if (person.last_name) {
    subs.lastNames.add(person.last_name);
    person.last_name = "Doe";
  }
  if (person.ssn) {
    const fake = fakeSsn();
    recordDigits(subs, person.ssn, fake);
    person.ssn = fake;
  }
  for (const key of ["work_phone", "home_phone", "cell_phone"]) {
    if (!person[key]) continue;
    const fake = fakePhone();
    recordDigits(subs, person[key], fake);
    person[key] = fake;
  }
  if (person.ip_pin) {
    const fake = fakeDigits(String(person.ip_pin).length);
    recordDigits(subs, person.ip_pin, fake);
    person.ip_pin = fake;
  }
}

function replacePcCopies(node, subs) {
  if (Array.isArray(node)) {
    node.forEach((child) => replacePcCopies(child, subs));
    return;
  }
  if (!node || typeof node !== "object") return;
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === "string") {
      if (key === "last_name" && subs.lastNames.has(value)) node[key] = "Doe";
      if (key === "ssn") {
        const fake = subs.digits.get(value.replace(/\D/g, ""));
        node[key] = fake ? `${fake.slice(0, 3)}-${fake.slice(3, 5)}-${fake.slice(5)}` : fakeSsn();
      }
    } else {
      replacePcCopies(value, subs);
    }
  }
}

export function anonymizePcPayload(data, subs = newSubs()) {
  const out = JSON.parse(JSON.stringify(data));
  const client = out.profile?.client;
  anonymizePcPerson(client?.taxpayer, subs);
  anonymizePcPerson(client?.spouse, subs);
  if (client?.address?.street) client.address.street = fakeStreetAddress();
  for (const [key, value] of Object.entries(out.profile ?? {})) {
    if (key !== "client") replacePcCopies(value, subs);
  }
  return out;
}

/**
 * Anonymizes the payload and its federal/state e-file XML together so all
 * three share the same fake SSNs, names, address and PINs.
 */
export function anonymizeReturn(data, { xmlFederal = null, xmlState = null } = {}) {
  const subs = newSubs();
  const payload =
    data?.source === "proconnect" ? anonymizePcPayload(data, subs) : anonymizePayload(data, subs);
  return {
    payload,
    xmlFederal: anonymizeXml(xmlFederal, subs),
    xmlState: anonymizeXml(xmlState, subs),
  };
}

// --- main ---

async function main() {
  const [inputPath, outputPath] = process.argv.slice(2);
  if (!inputPath || !outputPath) {
    throw new Error("Usage: node lib/anonymize.js <input> <output>");
  }

  const raw = await readFile(inputPath, "utf8");
  const data = JSON.parse(repairJsonText(raw));
  const anonymized = anonymizePayload(data);

  await writeFile(outputPath, JSON.stringify(anonymized, null, 2));
  console.log(`Wrote anonymized payload to ${outputPath}`);
}

const isCli = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isCli) await main();
