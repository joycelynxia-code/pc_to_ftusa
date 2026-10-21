#!/usr/bin/env node
// Builds ftusa/ftusa-dictionary.json: every FTUSA field discovered so far, keyed by the same
// concept slug mapping/pc-source.js binds on (ftusa/concept.js fieldConcept), so a bindings.json
// key resolves at load iff it is a concept here.
//
// Sources (synced from ftusa_automation by `npm run sync-ftusa`):
//   ftusa/fields.json          screens the FTUSA engine knows; `april` = "mapped" | "no-source"
//   ftusa/unconfirmed.json     fields seen live but not in fields.json; `april` = "unmapped"
//   ftusa/ignored-fields.json  same, minus real noise (random ids, display-only, bare radio options)
// April coverage is only a flag: ProConnect can fill fields April can't.
//
//   node mapping/build-ftusa-dictionary.js

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveSharedFields } from "../ftusa/util.js";
import { isPcKeyTransform } from "../ftusa/resolvers.js";
import {
  STATE_NAMES, STATE_ABBREV_RE, STATE_ABBREV_ANYWHERE,
  allDomIds, conceptFor, fieldConcept, fieldKey, inferRepeat, radioStem, seedScreenRepeats,
} from "../ftusa/concept.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FTUSA = join(ROOT, "ftusa");
const OUT = join(FTUSA, "ftusa-dictionary.json");
const readJson = (name, fallback) => {
  try {
    return JSON.parse(readFileSync(join(FTUSA, name), "utf8"));
  } catch (err) {
    if (fallback !== undefined && err.code === "ENOENT") return fallback;
    throw err;
  }
};

const fieldsMapping = resolveSharedFields(readJson("fields.json"));
const unconfirmed = readJson("unconfirmed.json", []);
const ignored = readJson("ignored-fields.json", []);
const bindings = JSON.parse(readFileSync(join(ROOT, "mapping", "bindings.json"), "utf8"));

// ---------------------------------------------------------------------------
// Federal vs state screens
// ---------------------------------------------------------------------------
const STATE_ONLY_TITLES = new Set([
  "Yonkers Residency Information", "Nonresident Yonkers Income", "New York City Resident",
  "New York City Residency Information", "New York Yonkers Resident", "Philadelphia Information",
  "Portland Arts Address", "Portland Arts Exempt", "Portland Arts Selection", "Portland/Multnomah Business Tax",
  "Portland/Multnomah Sales", "Portland Credits", "Other Portland Business Taxes", "Total Worldwide Business Income",
  "Choose a State Return", "More State Returns", "Full-Year Resident", "Resident Credit for Taxes to Another State",
  "Taxes Paid to Other States", "Taxes Paid to Another State", "Your Taxes Paid to Another State",
  "Pass-Through Entity Tax Credit", "Pass-Through Entity Taxes Paid", "Pass-Through Entity Credit",
  "Pass-Through Entity Elective Tax Payment Credit", "Credit for Taxes Paid to Another State Summary",
  "Reinforce State Value", "Military Retirement Pay Subtraction", "Partnership Long-Term Care Insurance",
  "Nonrefundable Credit", "Months of Exemption or Coverage", "Retired Info", "Deceased Spouse", "Enter your purchases",
  "the taxpayer's Employer Information", "Spouse's Employer Information", "Federal ID Numbers Sent to MS",
  "Health Insurance Information", "Health Care Coverage Alerts", "Business Income Deduction", "Business Income",
  "Business Information", "Prior Year Ohio Tax", "New SSN", "Where to find Oregon K-1 Adjustments",
  "Passive Activity Loss", "Your Student and School information", "Student and School information",
  "Child Care Tax Credit", "Child Care Credit Details", "Refundable SC Credits",
  "Miscellaneous MD Subtractions Selection", "Disabled Veteran Property Tax Credit",
  "Disabled Veteran Property Tax Credit Information", "Your Disabled Veteran Property Tax Credit Information",
  "Motor Vehicle Property Tax Information", "Your Motor Vehicle Property Tax Information",
  "Alternative Fuel Vehicle Conversion and Infrastructure Credit",
]);

const FEDERAL_KEEP = new Set([
  "2025 State of Residence", "Resident State", "Employment State", "Reciprocal State Wages",
  "Duplicate State Tax Information", "Duplicate Local Tax Information", "State Tax-Exempt Dividends",
  "State Tax-Exempt Interest", "Taxable State Refund (Form 1099-G, Box 2)", "State or Local Tax Refund",
  "Reduce Taxable State and Local Refund", "Taxable State Refund Amount", "Nontaxable Refunds",
  "Your State or Local Tax Refund", "Taxable State Refunds", "SDI / SUI Information from W-2",
  "Community Property Income", "New Car Loan Interest",
]);

const STATE_NAME_IN_TITLE =
  /Alabama |Arizona |Hawaii |Illinois |Indiana |Iowa |Kansas |Louisiana |Maine |Michigan |Minnesota |Montana |Nebraska |Oregon |Virginia |West Virginia |Utah |Oklahoma |Colorado |Georgia /;

const isStatePath = (s) => Boolean(s) && (/\.state_[a-z]{2}\b/.test(s) || /other_state_adjustments/.test(s) || /localities\.state_/.test(s));

function variantLooksState(variant) {
  const blobs = [];
  const take = (fields) => {
    for (const f of fields ?? []) {
      if (f.april) blobs.push(f.april);
      if (f.derivedFrom?.args) blobs.push(JSON.stringify(f.derivedFrom.args));
    }
  };
  take(variant.fields);
  for (const r of Object.values(variant.subRepeats ?? {})) take(r.fields);
  if (variant.items?.path) blobs.push(variant.items.path);
  if (variant.itemScope?.path) blobs.push(variant.itemScope.path);
  return blobs.some(isStatePath);
}

function isStateScreen(title, variants = []) {
  if (FEDERAL_KEEP.has(title)) return false;
  if (STATE_ONLY_TITLES.has(title)) return true;
  const t = title.replace(/^(Your|Spouse's|Taxpayer's) /, "");
  if (STATE_ABBREV_RE.test(t) || STATE_ABBREV_ANYWHERE.test(title)) return true;
  if (STATE_NAMES.some((n) => t === n || t.startsWith(`${n} `) || t.startsWith(`${n}'`))) return true;
  if (/^(Yonkers|New York City)\b/.test(t) || STATE_NAME_IN_TITLE.test(title)) return true;
  return variants.some(variantLooksState);
}

// ---------------------------------------------------------------------------
// Collect records
// ---------------------------------------------------------------------------
const screenRepeat = seedScreenRepeats(fieldsMapping);
const screenScope = new Map();
const scopeOf = (title) => {
  if (!screenScope.has(title)) {
    const variants = Array.isArray(fieldsMapping[title]) ? fieldsMapping[title] : [];
    screenScope.set(title, isStateScreen(title, variants) ? "state" : "federal");
  }
  return screenScope.get(title);
};

const hasAprilSource = (f) => f.april != null || Boolean(f.derivedFrom) || f.constant !== undefined;
const records = [];
const knownIds = new Set(); // `${title}::${id}` already covered by fields.json

for (const [title, variants] of Object.entries(fieldsMapping)) {
  if (!Array.isArray(variants) || title.startsWith("_")) continue;
  for (const variant of variants) {
    // Same field set pc-source.js binds: the variant's fields plus its subRepeats' fields.
    const all = [...(variant.fields ?? []), ...Object.values(variant.subRepeats ?? {}).flatMap((r) => r.fields ?? [])];
    for (const field of all) {
      if (!field?.ftusa) continue;
      const key = fieldKey(field);
      if (!key) continue;
      const ids = allDomIds(field);
      for (const id of [key, ...ids]) {
        knownIds.add(`${title}::${id}`);
        knownIds.add(`${title}::${radioStem(id)}`);
      }
      records.push({
        key,
        concept: fieldConcept(title, variant, field, screenRepeat),
        kind: field.ftusa.kind,
        screen: title,
        repeat: inferRepeat(title, variant, null, field.april, screenRepeat) ?? null,
        scope: scopeOf(title),
        april: hasAprilSource(field) ? "mapped" : "no-source",
        ids,
      });
    }
  }
}

// Session-random ids (32 alnum chars) and display-only ids are never fillable.
const NOISE_ID = /^[A-Za-z0-9]{32}$|^ssn_display$/;
const NOISE_TYPE = new Set(["hidden", "submit", "button", "image", "reset", "file", "password"]);

function discoveredKind(e) {
  if (e.tag === "select") return "select";
  if (e.type === "checkbox") return "checkbox";
  if (e.type === "radio") return "radio";
  return "text";
}

// One record per (screen, field): radio options and Yes/No pairs fold onto their stem.
const discovered = new Map();
const addDiscovered = (e, source) => {
  if (!e?.id || !e.title || NOISE_ID.test(e.id) || NOISE_TYPE.has(e.type) || e.tag === "button") return;
  const bareOption = source === "ignored" && e.reason === "bare Yes/No option";
  const isOption = bareOption || e.type === "radio";
  const key = isOption ? radioStem(e.id) : e.id;
  if (knownIds.has(`${e.title}::${e.id}`) || knownIds.has(`${e.title}::${key}`)) return;
  const mapKey = `${e.title}::${key}`;
  const prev = discovered.get(mapKey);
  if (prev) {
    if (!prev.ids.includes(e.id)) prev.ids.push(e.id);
    if (isOption && /^(yes|no)$/i.test(e.label ?? "")) prev.kind = "radio-bool";
    prev.label ??= e.label ?? null;
    return;
  }
  discovered.set(mapKey, {
    key,
    title: e.title,
    kind: isOption ? (/^(yes|no)$/i.test(e.label ?? "") ? "radio-bool" : "radio") : discoveredKind(e),
    label: isOption ? null : e.label ?? null,
    ids: [e.id],
    source,
  });
};
for (const e of unconfirmed) addDiscovered(e, "unconfirmed");
for (const e of ignored) addDiscovered(e, "ignored");

for (const d of discovered.values()) {
  const variant = (Array.isArray(fieldsMapping[d.title]) ? fieldsMapping[d.title][0] : null) ?? {};
  const repeat = inferRepeat(d.title, variant, null, null, screenRepeat) ?? null;
  records.push({
    key: d.key,
    concept: conceptFor({}, repeat, d.key),
    kind: d.kind,
    screen: d.title,
    repeat,
    scope: scopeOf(d.title),
    april: "unmapped",
    discoveredIn: d.source,
    ...(d.label ? { label: d.label.replace(/Open FAQ window$/, "").trim() } : {}),
    ids: d.ids,
  });
}

// ---------------------------------------------------------------------------
// Index: fields by DOM id, concepts by slug
// ---------------------------------------------------------------------------
const APRIL_RANK = { mapped: 0, "no-source": 1, unmapped: 2 };
const better = (a, b) => (APRIL_RANK[a] <= APRIL_RANK[b] ? a : b);

const fields = {};
const collisions = new Set();
for (const r of records) {
  const rec = { concept: r.concept, kind: r.kind, screen: r.screen, repeat: r.repeat, scope: r.scope, april: r.april };
  if (r.label) rec.label = r.label;
  if (r.discoveredIn) rec.discoveredIn = r.discoveredIn;
  if (r.ids.length > 1 || r.ids[0] !== r.key) rec.ids = r.ids;
  const prev = fields[r.key];
  if (!prev) {
    fields[r.key] = rec;
    continue;
  }
  const list = Array.isArray(prev) ? prev : [prev];
  const same = list.find((p) => p.concept === rec.concept && p.kind === rec.kind);
  if (same) {
    same.screens = [...new Set([...(same.screens ?? [same.screen]), rec.screen])];
    same.april = better(same.april, rec.april);
    if (rec.scope === "federal") same.scope = "federal";
    if (rec.ids) same.ids = [...new Set([...(same.ids ?? [r.key]), ...rec.ids])];
    continue;
  }
  collisions.add(r.key);
  fields[r.key] = [...list, rec];
}

const concepts = {};
const byConcept = {};
for (const [id, val] of Object.entries(fields)) {
  for (const rec of Array.isArray(val) ? val : [val]) {
    (byConcept[rec.concept] ??= []).push(id);
    const cur = concepts[rec.concept];
    if (!cur) {
      concepts[rec.concept] = {
        ftusaId: id, kind: rec.kind, screen: rec.screen, repeat: rec.repeat ?? null, scope: rec.scope, april: rec.april,
        ...(rec.label ? { label: rec.label } : {}),
      };
      continue;
    }
    if (cur.ftusaId !== id) cur.ids = [...new Set([cur.ftusaId, ...(cur.ids ?? []), id])];
    const screens = new Set([...(cur.screens ?? [cur.screen]), ...(rec.screens ?? [rec.screen])]);
    if (screens.size > 1) cur.screens = [...screens];
    cur.april = better(cur.april, rec.april);
    if (rec.scope === "federal") cur.scope = "federal";
    cur.label ??= rec.label;
  }
}

const count = (pred) => Object.values(concepts).filter(pred).length;
const bindingKeys = Object.keys(bindings).filter((k) => !k.startsWith("_"));
const deadBindings = bindingKeys.filter((k) => !concepts[k]);
// pc-source.js skips dictionary keys whose transform isn't in PC_KEY_TRANSFORMS.
const inertKeyBindings = bindingKeys.filter((k) => {
  const s = bindings[k];
  return s && (s.pcKey || s.pcKeys) && !isPcKeyTransform(s.pcKeyTransform);
});

const dict = {
  _comment:
    "Canonical FTUSA field dictionary: every discovered field, keyed by the concept mapping/pc-source.js binds on. `april` is April autofill coverage only (mapped | no-source | unmapped); `scope` is federal | state. Regenerate with: node mapping/build-ftusa-dictionary.js",
  _meta: {
    generatedAt: new Date().toISOString(),
    sources: ["ftusa/fields.json", "ftusa/unconfirmed.json", "ftusa/ignored-fields.json"],
    fieldCount: Object.keys(fields).length,
    conceptCount: Object.keys(concepts).length,
    federalConcepts: count((c) => c.scope === "federal"),
    stateConcepts: count((c) => c.scope === "state"),
    aprilMapped: count((c) => c.april === "mapped"),
    aprilNoSource: count((c) => c.april === "no-source"),
    unmapped: count((c) => c.april === "unmapped"),
    collidingIds: collisions.size,
  },
  concepts,
  fields,
  byConcept,
};

writeFileSync(OUT, `${JSON.stringify(dict, null, 2)}\n`);
console.log(JSON.stringify({ written: OUT, ...dict._meta, generatedAt: undefined }, null, 2));
if (deadBindings.length) {
  console.log(`\n${deadBindings.length} bindings.json concept(s) match no FTUSA field (pc-source.js will never apply them):`);
  for (const k of deadBindings) console.log(`  ${k}`);
}
if (inertKeyBindings.length) {
  console.log(`\n${inertKeyBindings.length} bindings.json pcKey binding(s) use a pcKeyTransform not in ftusa/resolvers.js PC_KEY_TRANSFORMS (skipped at load):`);
  for (const k of inertKeyBindings) console.log(`  ${k}  (${bindings[k].pcKeyTransform})`);
}
