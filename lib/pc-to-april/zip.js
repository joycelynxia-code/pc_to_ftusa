import { filled, zip5 } from "./util.js";

// Fallback ZIP per state (state capital), for source data whose ZIP is missing or
// outside the state's range. City is the ZIP's USPS city, for screens that check both.
export const STATE_DEFAULT_ZIP = Object.freeze({
  AL: { zip: "36104", city: "Montgomery" },
  AK: { zip: "99801", city: "Juneau" },
  AZ: { zip: "85004", city: "Phoenix" },
  AR: { zip: "72201", city: "Little Rock" },
  CA: { zip: "95814", city: "Sacramento" },
  CO: { zip: "80202", city: "Denver" },
  CT: { zip: "06103", city: "Hartford" },
  DE: { zip: "19901", city: "Dover" },
  FL: { zip: "32301", city: "Tallahassee" },
  GA: { zip: "30303", city: "Atlanta" },
  HI: { zip: "96813", city: "Honolulu" },
  ID: { zip: "83702", city: "Boise" },
  IL: { zip: "62701", city: "Springfield" },
  IN: { zip: "46204", city: "Indianapolis" },
  IA: { zip: "50309", city: "Des Moines" },
  KS: { zip: "66603", city: "Topeka" },
  KY: { zip: "40601", city: "Frankfort" },
  LA: { zip: "70802", city: "Baton Rouge" },
  ME: { zip: "04330", city: "Augusta" },
  MD: { zip: "21401", city: "Annapolis" },
  MA: { zip: "02108", city: "Boston" },
  MI: { zip: "48933", city: "Lansing" },
  MN: { zip: "55102", city: "Saint Paul" },
  MS: { zip: "39201", city: "Jackson" },
  MO: { zip: "65101", city: "Jefferson City" },
  MT: { zip: "59601", city: "Helena" },
  NE: { zip: "68508", city: "Lincoln" },
  NV: { zip: "89701", city: "Carson City" },
  NH: { zip: "03301", city: "Concord" },
  NJ: { zip: "08608", city: "Trenton" },
  NM: { zip: "87501", city: "Santa Fe" },
  NY: { zip: "12207", city: "Albany" },
  NC: { zip: "27601", city: "Raleigh" },
  ND: { zip: "58501", city: "Bismarck" },
  OH: { zip: "43215", city: "Columbus" },
  OK: { zip: "73102", city: "Oklahoma City" },
  OR: { zip: "97301", city: "Salem" },
  PA: { zip: "17101", city: "Harrisburg" },
  RI: { zip: "02903", city: "Providence" },
  SC: { zip: "29201", city: "Columbia" },
  SD: { zip: "57501", city: "Pierre" },
  TN: { zip: "37219", city: "Nashville" },
  TX: { zip: "78701", city: "Austin" },
  UT: { zip: "84111", city: "Salt Lake City" },
  VT: { zip: "05602", city: "Montpelier" },
  VA: { zip: "23219", city: "Richmond" },
  WA: { zip: "98501", city: "Olympia" },
  WV: { zip: "25301", city: "Charleston" },
  WI: { zip: "53703", city: "Madison" },
  WY: { zip: "82001", city: "Cheyenne" },
  DC: { zip: "20001", city: "Washington" },
});

// USPS 3-digit ZIP prefix ranges (inclusive). A few border ZIPs that share a
// prefix with a neighbor (e.g. Texarkana AR 755xx) read as invalid and fall back.
export const STATE_ZIP_PREFIXES = Object.freeze({
  AL: [[350, 369]],
  AK: [[995, 999]],
  AZ: [[850, 865]],
  AR: [[716, 729]],
  CA: [[900, 961]],
  CO: [[800, 816]],
  CT: [[60, 69]],
  DE: [[197, 199]],
  FL: [[320, 339], [341, 349]],
  GA: [[300, 319], [398, 399]],
  HI: [[967, 968]],
  ID: [[832, 838]],
  IL: [[600, 629]],
  IN: [[460, 479]],
  IA: [[500, 528]],
  KS: [[660, 679]],
  KY: [[400, 427]],
  LA: [[700, 714]],
  ME: [[39, 49]],
  MD: [[206, 219]],
  MA: [[10, 27], [55, 55]],
  MI: [[480, 499]],
  MN: [[550, 567]],
  MS: [[386, 397]],
  MO: [[630, 658]],
  MT: [[590, 599]],
  NE: [[680, 693]],
  NV: [[889, 898]],
  NH: [[30, 38]],
  NJ: [[70, 89]],
  NM: [[870, 884]],
  NY: [[5, 5], [100, 149]],
  NC: [[270, 289]],
  ND: [[580, 588]],
  OH: [[430, 459]],
  OK: [[730, 749]],
  OR: [[970, 979]],
  PA: [[150, 196]],
  RI: [[28, 29]],
  SC: [[290, 299]],
  SD: [[570, 577]],
  TN: [[370, 385]],
  TX: [[750, 799], [885, 885]],
  UT: [[840, 847]],
  VT: [[50, 54], [56, 59]],
  VA: [[201, 201], [220, 246]],
  WA: [[980, 994]],
  WV: [[247, 268]],
  WI: [[530, 549]],
  WY: [[820, 831]],
  DC: [[200, 200], [202, 205], [569, 569]],
});

function stateCode(state) {
  const s = String(state ?? "").trim().toUpperCase().match(/^[A-Z]{2}/)?.[0];
  return s && STATE_ZIP_PREFIXES[s] ? s : null;
}

export function isZipValidForState(zip, state) {
  const st = stateCode(state);
  const z = zip5(zip);
  if (!st || !/^\d{5}$/.test(String(z ?? ""))) return false;
  const prefix = Number(String(z).slice(0, 3));
  return STATE_ZIP_PREFIXES[st].some(([lo, hi]) => prefix >= lo && prefix <= hi);
}

// The source ZIP (as 5 digits) when it belongs to the state, else the state's default.
// Unknown states pass the source value through unchanged.
export function zipForState(zip, state) {
  const st = stateCode(state);
  if (!st) return zip5(zip);
  return isZipValidForState(zip, st) ? zip5(zip) : STATE_DEFAULT_ZIP[st].zip;
}

export const DEFAULT_PAYER_ADDRESS = Object.freeze({
  address_line_1: "123 main street",
  city: "some city",
  state: "NY",
  zip_code: "10001",
});

// PC often has no payer address; FTUSA requires one. Partial addresses are left to fixPayerZips.
export function defaultPayerAddresses(node) {
  if (Array.isArray(node)) return node.forEach(defaultPayerAddresses);
  if (!node || typeof node !== "object") return;
  const issuer = node.input_form_addressing_info?.issuer;
  if (issuer && !["address_line_1", "city", "state", "zip_code"].some((k) => filled(issuer.address?.[k]))) {
    issuer.address = { ...DEFAULT_PAYER_ADDRESS };
  }
  for (const [key, child] of Object.entries(node)) {
    if (key !== "educational_expenses") defaultPayerAddresses(child);
  }
}

// Payer addresses only (every input_form_addressing_info.issuer: W-2 employer, 1099s,
// W-2G, K-1): FTUSA won't save a payer whose ZIP is missing or outside its state.
// 1098-T schools and home/business/property addresses keep the source ZIP.
export function fixPayerZips(node) {
  if (Array.isArray(node)) return node.forEach(fixPayerZips);
  if (!node || typeof node !== "object") return;
  const addr = node.input_form_addressing_info?.issuer?.address;
  // Valid ZIPs (incl. ZIP+4) are left exactly as the source had them.
  if (addr && stateCode(addr.state) && !isZipValidForState(addr.zip_code, addr.state)) {
    addr.zip_code = STATE_DEFAULT_ZIP[stateCode(addr.state)].zip;
  }
  for (const [key, child] of Object.entries(node)) {
    if (key !== "educational_expenses") fixPayerZips(child);
  }
}
