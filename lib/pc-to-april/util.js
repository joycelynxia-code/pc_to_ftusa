export function getByPath(obj, path) {
  if (!path || obj == null) return undefined;
  return path.split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

export function setByPath(obj, path, value) {
  if (value === undefined || !path) return obj;
  const parts = path.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    if (cur[key] == null || typeof cur[key] !== "object") cur[key] = {};
    cur = cur[key];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

export function filled(v) {
  return v != null && v !== "" && v !== false;
}

export function money(v) {
  if (v == null || v === "" || v === true || v === false) return undefined;
  const n = Number(String(v).replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : undefined;
}

export function digitsOnly(v) {
  return v == null ? v : String(v).replace(/\D/g, "");
}

export function zip5(v) {
  const d = digitsOnly(v);
  if (!d) return v;
  if (d.length >= 5) return d.slice(0, 5);
  return d.length >= 3 ? d.padStart(5, "0") : d;
}

export function selectCode(v) {
  if (v == null) return v;
  return String(v).match(/^\s*([A-Z0-9]+)\s*=/i)?.[1] ?? v;
}

export function splitFirstName(v) {
  if (v == null) return v;
  return String(v).trim().split(/\s+/)[0] || v;
}

export function splitMiddleInitial(v) {
  if (v == null) return undefined;
  const parts = String(v).trim().split(/\s+/);
  if (parts.length < 2) return undefined;
  return parts[1].replace(/\./g, "").slice(0, 1) || undefined;
}

export function isoDateToUsDate(v) {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : v;
}

export function usDateToIso(v) {
  const m = String(v ?? "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return v;
  return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
}

export function pcRelationship(v) {
  if (v == null || v === "") return v;
  const code = selectCode(v);
  if (code && code !== v) return String(code);
  return String(v).trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_");
}

// PC codes Sch C inventory method 1=cost, 2=lower of cost or market, 3=other (no April option).
const PC_INVENTORY_METHODS = { 1: "cost", 2: "lower_cost_market" };
const SUFFIXES = new Set(["JR", "SR", "II", "III", "IV", "V"]);

export function applyTransform(name, value) {
  if (!name || value === undefined) return value;
  const fns = {
    pcInventoryMethod: (v) => PC_INVENTORY_METHODS[String(selectCode(v) ?? "").trim()],
    // PC "-1=none" amount fields: -1 is PC's default, not an entered amount.
    noneMinusOneToNull: (v) => (Number(v) === -1 ? undefined : v),
    // PC "1=maximum" amount fields: 1 is a code, not dollars.
    skipMaxCode: (v) => (Number(v) === 1 ? undefined : v),
    // PC "(% or amount)" fields: values <= 1 are a percentage of another box.
    amountNotPercent: (v) => (Number(v) > 1 ? v : undefined),
    suffixCode: (v) => {
      const s = String(v ?? "").toUpperCase().replace(/[^A-Z]/g, "");
      return SUFFIXES.has(s) ? s : undefined;
    },
    money,
    digitsOnly,
    zip5,
    selectCode,
    splitFirstName,
    splitMiddleInitial,
    isoDateToUsDate,
    usDateToIso,
    pcRelationship,
    checkboxToBool: (v) => v === true,
    checkboxToBoolInverted: (v) => v !== true,
    invertCheckbox: (v) => v !== true,
    nonZeroToBool: (v) => Number(v) !== 0 && filled(v),
    nonEmptyToBool: (v) => filled(v),
    twelveMonthsToBool: (v) => Number(v) >= 12,
    codeIsOne: (v) => String(v ?? "").trim() === "1",
    codeOneOrTwo: (v) => ["1", "2"].includes(String(v ?? "").trim()),
    positiveAmountToBool: (v) => Number(v) > 0,
    orZero: (v) => (v == null || v === "" ? 0 : v),
    boolOrFalse: (v) => Boolean(v),
    none: (v) => v,
  };
  return fns[name] ? fns[name](value) : value;
}

export function newId(prefix, i) {
  return i == null ? `pc-${prefix}` : `pc-${prefix}-${i}`;
}

export function recipientsFor(owner, ids) {
  if (owner === "spouse" || owner === "SPOUSE") return [{ _id: ids.spouse }];
  if (owner === "joint" || owner === "BOTH") return [{ _id: ids.primary }, { _id: ids.spouse }];
  return [{ _id: ids.primary }];
}

export function k1Owner(owner) {
  if (owner === "spouse" || owner === "SPOUSE") return "SPOUSE";
  if (owner === "joint" || owner === "BOTH") return "BOTH";
  return "PRIMARY";
}

export function issuerAddress(src = {}) {
  const street = src.street ?? src.address_line_1;
  const out = {};
  if (street) out.address_line_1 = street;
  if (src.city) out.city = src.city;
  if (src.state) out.state = selectCode(src.state);
  if (src.zip || src.zip_code) out.zip_code = zip5(src.zip ?? src.zip_code);
  return Object.keys(out).length ? out : undefined;
}

export function clone(v) {
  return v == null ? v : JSON.parse(JSON.stringify(v));
}
