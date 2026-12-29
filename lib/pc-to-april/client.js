import { residencyCounty } from "./counties.js";
import { digitsOnly, filled, newId, selectCode, setByPath, usDateToIso, zip5 } from "./util.js";

const FILING = {
  MFJ: "MFJ",
  MFS: "MFS",
  HOH: "HOH",
  QSS: "QSS",
  SINGLE: "SINGLE",
  MARRIED_FILING_JOINTLY: "MFJ",
  MARRIED_FILING_SEPARATELY: "MFS",
  HEAD_OF_HOUSEHOLD: "HOH",
  QUALIFYING_SURVIVING_SPOUSE: "QSS",
};

const MA_COUNTIES = [
  "Barnstable", "Berkshire", "Bristol", "Dukes", "Essex",
  "Franklin", "Hampden", "Hampshire", "Middlesex", "Nantucket",
  "Norfolk", "Plymouth", "Suffolk", "Worcester",
];

const MA_CITY_COUNTY = {
  pembroke: "Plymouth",
  plymouth: "Plymouth",
  boston: "Suffolk",
};

const MA_ZIP_COUNTY = {
  "02359": "Plymouth",
};

export function maCountyCode(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return undefined;
  const named = text.match(/=\s*([A-Za-z]+)\s*$/)?.[1] ?? (MA_COUNTIES.find((n) => n.toLowerCase() === text.toLowerCase()));
  if (named) return MA_COUNTIES.find((n) => n.toLowerCase() === named.toLowerCase());
  const code = Number(text.match(/^\s*(\d+)/)?.[1]);
  return Number.isInteger(code) ? MA_COUNTIES[code - 1] : undefined;
}

export function maCountyFromAddress(addr = {}) {
  const state = selectCode(addr.state);
  if (state && state !== "MA") return undefined;
  const zip = zip5(addr.zip ?? addr.zip_code);
  if (zip && MA_ZIP_COUNTY[zip]) return MA_ZIP_COUNTY[zip];
  const city = String(addr.city ?? "").trim().toLowerCase();
  return MA_CITY_COUNTY[city];
}

function person(src = {}, role) {
  const out = { _id: newId(role) };
  const first = src.first_name;
  const last = src.last_name;
  if (first || last || src.middle_initial) {
    setByPath(out, "basic_info.name.first_name", first);
    if (src.middle_initial) setByPath(out, "basic_info.name.middle_name", src.middle_initial);
    setByPath(out, "basic_info.name.last_name", last);
  }
  if (src.occupation) setByPath(out, "basic_info.occupation", src.occupation);
  if (src.dob) setByPath(out, "basic_info.age.birth_date", usDateToIso(src.dob));
  if (src.ssn) setByPath(out, "identification.ssn_social_security_number", digitsOnly(src.ssn));
  if (src.work_phone) setByPath(out, "basic_info.contact_info.phone_number", digitsOnly(src.work_phone));
  if (src.ip_pin) setByPath(out, "basic_info.pin.identity_protection_pin", { ip_pin: src.ip_pin, is_ip_pin: true });
  return out;
}

export function convertClient(pc, april) {
  const client = pc.client ?? {};
  april.primary = person(client.taxpayer, "primary");
  april.spouse = person(client.spouse, "spouse");
  const addr = client.address ?? {};
  if (addr.street || addr.city || addr.state || addr.zip) {
    setByPath(april.primary, "address.residency_address.address_line_1", addr.street);
    setByPath(april.primary, "address.residency_address.city", addr.city);
    setByPath(april.primary, "address.residency_address.state", selectCode(addr.state));
    setByPath(april.primary, "address.residency_address.zip_code", zip5(addr.zip));
  }
  const loc = residencyCounty(client, pc);
  if (loc?.county) setByPath(april.primary, "address.residency_address.county", loc.county);
  if (loc?.municipality) setByPath(april.primary, "other_state_adjustments_or_info.all_states.municipality", loc.municipality);
  if (!loc?.county) {
    const ma = maCountyCode(client.ma_county) ?? maCountyFromAddress(addr);
    if (ma) setByPath(april.primary, "address.residency_address.county", `STATE_MA_${ma.toUpperCase()}`);
  }
  const status = FILING[client.filing_status] ?? client.filing_status ?? "SINGLE";
  setByPath(april, "household.filing_status.federal", status);
  const state = selectCode(client.resident_state) ?? selectCode(addr.state);
  if (state) setByPath(april, "household.state_nexus", [String(state).replace(/\s*=.*/, "")]);
  if (client.full_year_resident != null) {
    setByPath(april, "flow.residency.is_full_year_resident", client.full_year_resident === true);
  }
  return { primary: april.primary._id, spouse: april.spouse._id, hasSpouse: filled(client.spouse?.last_name) || filled(client.spouse?.ssn) || status === "MFJ" || status === "MFS" };
}
