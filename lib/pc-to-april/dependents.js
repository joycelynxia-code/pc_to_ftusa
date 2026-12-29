import { digitsOnly, newId, pcRelationship, setByPath, usDateToIso } from "./util.js";

export function convertDependents(pc, april) {
  const rows = pc.dependents ?? [];
  april.related_parties = rows.map((d, i) => {
    const out = { _id: newId("dep", i) };
    setByPath(out, "basic_info.name.first_name", d.first_name);
    setByPath(out, "basic_info.name.last_name", d.last_name);
    if (d.dob) setByPath(out, "basic_info.age.birth_date", usDateToIso(d.dob));
    if (d.ssn) setByPath(out, "identification.ssn_social_security_number", digitsOnly(d.ssn));
    if (d.relationship) out.relationship_to_filer = pcRelationship(d.relationship);
    if (d.months_lived_at_home != null) {
      setByPath(out, "dependent_info.qualifiers.number_months_living_with_taxpayer", d.months_lived_at_home);
    }
    return out;
  });
  // FTUSA gates the whole related_parties loop on this flag.
  if (rows.length) setByPath(april, "primary.basic_info.tax_situation_indicators.is_dependents", true);
  return april.related_parties;
}
