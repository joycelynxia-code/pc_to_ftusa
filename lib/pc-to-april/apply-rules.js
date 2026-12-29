import { readFileSync } from "node:fs";
import { applyTransform, filled, getByPath, selectCode, setByPath } from "./util.js";

function isZipApril(april) {
  return /(^|[._])zip(_code)?$/i.test(april) || /city_state_zip_code\.zip_code/i.test(april);
}

let cached;
let cachedDict;

export function loadDictionary() {
  if (cachedDict) return cachedDict;
  cachedDict = JSON.parse(readFileSync(new URL("../../mapping/pc-federal-dictionary.json", import.meta.url)));
  return cachedDict;
}

function loadRules() {
  if (cached) return cached;
  const raw = JSON.parse(readFileSync(new URL("../../mapping/pc-to-april.json", import.meta.url)));
  // Hand/classifier-reviewed rules live beside the seeded file so re-seeding doesn't drop them.
  let extra = [];
  try {
    extra = JSON.parse(readFileSync(new URL("../../mapping/pc-to-april-extra.json", import.meta.url))).rules ?? [];
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const dict = loadDictionary();
  const byFormDump = new Map(dict.fields.map((r) => [`${r.form}|${r.dumpId}`, r]));
  cached = [...(raw.rules ?? []), ...extra].map((rule) => ({
    ...rule,
    key: byFormDump.get(`${rule.form}|${rule.dumpId}`)?.key ?? null,
  }));
  return cached;
}

function keyedValue(pc, rule, index) {
  if (rule.aprilList || rule.repeat) {
    const form = rule.form;
    const item = pc.pc_items?.[form]?.[index];
    if (rule.key && item?._keyed?.[rule.key] !== undefined) return item._keyed[rule.key];
    if (rule.pc) {
      const rel = rule.pc.replace(/^(dependents|w2|f1099int|f1099r|f1099div|f1099misc|sch_c|f1098t|f1099b|f1099g)\./, "");
      const arrName = rule.form ?? rule.pc.split(".")[0];
      return getByPath(pc[arrName]?.[index], rel) ?? getByPath(pc[rule.pc.split(".")[0]]?.[index], rel) ?? getByPath(item, rel);
    }
    return undefined;
  }
  if (rule.key && pc._keyed?.[rule.key] !== undefined) return pc._keyed[rule.key];
  if (rule.pc) return getByPath(pc, rule.pc);
  return undefined;
}

// k1_forms mixes S-corp and partnership K-1s; a K-1 rule only applies to its own type, indexed within that type.
const LIST_ITEM_FORM = {
  k1_s_corp: (item) => item?.k1_type === "S_CORPORATION",
  k1_partnership: (item) => item?.k1_type === "PARTNERSHIP",
};

const SKIP_APRIL = new Set(["distribution_codes", "input_form_addressing_info.recipients", "w2_info.box12_info"]);
const KEEP_FILLED = new Set([
  "w2_info.input_form_addressing_info.issuer.address.state",
  "input_form_addressing_info.issuer.address.state",
  "input_form_addressing_info.issuer.name",
  // The extractor drops state-only (source S) box 1 rows; the rule's raw box 1 is the all-state total.
  "w2_info.wages",
  // Extract/convert already turned PC -1 ("disallow all") into a dollar amount.
  "f1099b_info.wash_sale_loss_disallowed",
  // QE list is the row identity; duplicate Details keyed values must not overwrite it.
  "ordinary_dividends_amount",
  "qualified_dividends_amount",
  "total_capital_gain_dist_amount",
  "nonemployee_compensation_amt",
]);

export function applyRules(pc, april, { only } = {}) {
  const rules = loadRules();
  for (const rule of rules) {
    if (SKIP_APRIL.has(rule.april) || /birth_date$/.test(rule.april)) continue;
    // A field of a nested list item can't be set from here; form modules build those lists.
    if (rule.concept?.includes(`${rule.april}[*]`)) continue;
    if (String(rule.april).includes("[*]")) continue;
    if (only && !only.has(rule.form) && !only.has(rule.repeat)) continue;
    if (rule.aprilList) {
      const list = getByPath(april, rule.aprilList);
      if (!Array.isArray(list)) continue;
      const ofForm = LIST_ITEM_FORM[rule.form];
      let formIndex = -1;
      list.forEach((item, i) => {
        if (ofForm) {
          if (!ofForm(item)) return;
          formIndex += 1;
        }
        // Prefer the item's own PC values: filtered lists (e.g. Sch E) drift from the pc_items index.
        const own = rule.key ? item?._keyed?.[rule.key] : undefined;
        const raw = own !== undefined ? own : keyedValue(pc, rule, ofForm ? formIndex : i);
        const value = ruleValue(rule, raw);
        if (value === undefined) return;
        const existing = getByPath(item, rule.april);
        if (Array.isArray(existing) && !Array.isArray(value)) return;
        if (KEEP_FILLED.has(rule.april) && filled(existing)) return;
        setByPath(item, rule.april, value);
      });
      continue;
    }
    const raw = keyedValue(pc, rule);
    const value = ruleValue(rule, raw);
    if (value !== undefined) setByPath(april, rule.april, value);
  }
  return april;
}

// A reviewed `valueMap` turns a PC dropdown code into April's enum; codes it doesn't list are dropped.
function ruleValue(rule, raw) {
  if (!rule.valueMap) return applyTransform(ruleTransform(rule), raw);
  if (raw == null || raw === "") return undefined;
  return rule.valueMap[String(selectCode(raw)).trim()] ?? rule.valueMap[String(raw).trim()];
}

function ruleTransform(rule) {
  if (isZipApril(rule.april) && (!rule.transform || rule.transform === "digitsOnly")) return "zip5";
  return rule.transform;
}

export function keyedByDumpId(pc, form, dumpId, index) {
  const row = loadDictionary().fields.find((r) => r.form === form && r.dumpId === dumpId);
  if (!row?.key) return undefined;
  if (index != null) return pc.pc_items?.[form]?.[index]?._keyed?.[row.key];
  return pc._keyed?.[row.key];
}

export function resetRulesCache() {
  cached = undefined;
  cachedDict = undefined;
}
