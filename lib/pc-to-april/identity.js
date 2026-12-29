import { getByPath } from "./util.js";

// Identity leaves the converter may write. Every value must come from anonymizeExtract.
export const IDENTITY_PATHS = [
  "primary.basic_info.name.first_name",
  "primary.basic_info.name.last_name",
  "primary.identification.ssn_social_security_number",
  "primary.address.residency_address.address_line_1",
  "primary.basic_info.contact_info.phone_number",
  "primary.basic_info.pin.identity_protection_pin.ip_pin",
  "spouse.basic_info.name.first_name",
  "spouse.basic_info.name.last_name",
  "spouse.identification.ssn_social_security_number",
];

export const IDENTITY_LIST_PATHS = [
  { list: "related_parties", fields: ["basic_info.name.last_name", "identification.ssn_social_security_number"] },
  { list: "form_staging_data.jobs", fields: ["w2_info.input_form_addressing_info.issuer.name", "w2_info.input_form_addressing_info.issuer.tin_tax_identification_number"] },
  { list: "form_staging_data.educational_expenses", fields: ["f1098t_forms.0.input_form_addressing_info.issuer.name"] },
  { list: "primary.cdcc_child_dependent_care_credit.caregivers", fields: ["business.name", "business.ein_employer_identification_number"] },
];

export function collectIdentity(profile) {
  const out = {};
  for (const path of IDENTITY_PATHS) {
    const v = getByPath(profile, path);
    if (v != null && v !== "") out[path] = v;
  }
  for (const { list, fields } of IDENTITY_LIST_PATHS) {
    const arr = getByPath(profile, list) ?? [];
    arr.forEach((item, i) => {
      for (const field of fields) {
        const v = getByPath(item, field);
        if (v != null && v !== "") out[`${list}.${i}.${field}`] = v;
      }
    });
  }
  return out;
}

const ANON_LAST = "Doe";
const ANON_STREET = "84 Maple Dr";
const ANON_SSNS = new Set(["214014482", "318441907", "402187731", "214-01-4482", "318-44-1907", "402-18-7731"]);
const ANON_PHONE = "5105550148";

export function assertAnonymizedIdentity(profile) {
  const values = collectIdentity(profile);
  const problems = [];
  for (const [path, value] of Object.entries(values)) {
    if (path.endsWith("last_name") && value !== ANON_LAST) problems.push(`${path}=${value}`);
    if (path.endsWith("address_line_1") && value !== ANON_STREET) problems.push(`${path}=${value}`);
    if (path.includes("ssn") && !ANON_SSNS.has(String(value))) problems.push(`${path}=${value}`);
    if (path.endsWith("phone_number") && String(value).replace(/\D/g, "") !== ANON_PHONE) problems.push(`${path}=${value}`);
  }
  return problems;
}
