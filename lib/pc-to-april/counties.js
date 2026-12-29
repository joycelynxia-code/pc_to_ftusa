import { readFileSync } from "node:fs";
import { keyedByDumpId } from "./apply-rules.js";
import { selectCode } from "./util.js";

const counties = JSON.parse(readFileSync(new URL("../../ftusa/counties.json", import.meta.url)));
const njMunis = JSON.parse(readFileSync(new URL("../../ftusa/nj-municipalities.json", import.meta.url)));
const caCities = JSON.parse(readFileSync(new URL("../../ftusa/ca-city-county.json", import.meta.url))).cities;

export function caCityKey(s) {
  return String(s ?? "")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .replace(/^SAINT /, "ST ")
    .replace(/^MOUNT /, "MT ");
}

// PC has no county for CA residents; FTUSA's CA County screen needs one.
export function lookupCaCityCounty(city) {
  const key = caCities[caCityKey(city)];
  return key ? lookupCounty("CA", key) : undefined;
}

function keyName(s) {
  return String(s ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .replace(/_COUNTY$/, "");
}

export function lookupNjMunicipality(raw) {
  const code = String(raw ?? "").trim().match(/^(\d{4})\b/)?.[1];
  if (!code) return undefined;
  return njMunis.codes[code];
}

export function lookupCounty(state, raw) {
  const st = selectCode(state);
  const list = st ? counties.states?.[st] : undefined;
  if (!list || raw == null || raw === "") return undefined;
  const text = String(raw).trim();
  const fromState = text.match(/^STATE_([A-Z]{2})_(.+)$/i);
  const key = keyName(fromState ? fromState[2].replace(/_COUNTY_.*$/, "") : text.replace(/^\s*\d+\s*=\s*/, ""));
  const row = list[key];
  if (!row) return undefined;
  return { state: st, key, ...row, april: `STATE_${st}_${key}` };
}

// County by name in each state's section of Client Information (coded ones — IA, MS, SC, MD — not here).
const CLIENT_STATE_COUNTY = {
  IL: "IL-215-3-287", KS: "KS-218-3-289", KY: "KY-219-3-input", MN: "MN-225-3-input",
  MO: "MO-227-4-293", NE: "NE-229-3-input", NY: "NY-234-5-input", NC: "NC-235-3-295",
  OH: "OH-237-3-298", OK: "OK-238-3-300", UT: "UT-247-3-303", VA: "VA-249-3-305",
  WV: "WV-251-3-307", WI: "WI-252-6-308",
};

export function residencyCounty(client = {}, pc = {}) {
  const addr = client.address ?? {};
  const state = selectCode(client.resident_state) ?? selectCode(addr.state);
  const nj = lookupNjMunicipality(client.nj_municipality);
  if (nj) {
    return {
      county: nj.aprilCounty,
      municipality: nj.aprilMunicipality,
      countyName: lookupCounty("NJ", nj.county)?.name,
    };
  }
  if (client.va_locality_code) return { county: client.va_locality_code };
  const clientScreen = CLIENT_STATE_COUNTY[state] ? keyedByDumpId(pc, "client", CLIENT_STATE_COUNTY[state]) : undefined;
  const named = lookupCounty(state, clientScreen ?? client.county ?? addr.county);
  if (named) return { county: named.april };
  const fromCity = state === "CA" ? lookupCaCityCounty(addr.city) : undefined;
  if (fromCity) return { county: fromCity.april };
  return undefined;
}
