#!/usr/bin/env node
// Walks ftusa_automation fields.json + bindings.json and writes one-to-one
// `april path ← (form, dumpId) + transform` rules. Derived/constant/gate
// bindings are left for form modules. Keys are stored as (form, dumpId).
//
//   node scripts/seed-pc-to-april.mjs [--dry-run]

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fieldConcept, seedScreenRepeats } from "../ftusa/concept.js";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const FTUSA_DIR = path.resolve(process.env.FTUSA_DIR ?? path.join(ROOT, "../ftusa_automation"));
const OUT = path.join(ROOT, "mapping", "pc-to-april.json");

const REPEAT_LIST = {
  w2: { aprilList: "form_staging_data.jobs", form: "w2" },
  dependent: { aprilList: "related_parties", form: "dependents" },
  f1099r: { aprilList: "form_staging_data.retirement.f1099r_forms", form: "f1099r" },
  f1099int: { aprilList: "form_staging_data.interest_income.f1099int_forms", form: "f1099int" },
  f1099div: { aprilList: "form_staging_data.dividend_income.f1099div_forms", form: "f1099div" },
  f1099nec_misc: { aprilList: "form_staging_data.f1099misc_forms", form: "f1099misc" },
  schedule_c: { aprilList: "form_staging_data.schedule_c_businesses", form: "sch_c" },
  schedule_c_vehicle: { aprilList: null, form: "f2106" },
  education: { aprilList: "form_staging_data.educational_expenses", form: "f1098t" },
  k1_s_corp: { aprilList: "form_staging_data.k1_related.k1_forms", form: "k1_s_corp" },
  k1_partnership: { aprilList: "form_staging_data.k1_related.k1_forms", form: "k1_partnership" },
  investment_sale: { aprilList: "form_staging_data.capital_gain_loss.capital_gain_loss_items.investment_gain_loss", form: "sch_d" },
  f1099g: { aprilList: "primary.government_payments.f1099g_forms", form: "f1099g" },
  w2g: { aprilList: "form_staging_data.gambling_income.w2g_forms", form: "w2g" },
  childcare: { aprilList: "primary.cdcc_child_dependent_care_credit.caregivers", form: "f2441_providers" },
  energy_credit: { aprilList: null, form: "credits" },
};

// Legacy-only coercions for FTUSA radios; the April path keeps the raw value
// and fields.json applies its own transform (e.g. equalsTwelve).
const FTUSA_ONLY_TRANSFORMS = new Set(["twelveMonthsToBool"]);

function aprilTransform(spec) {
  const t = spec.pcTransform || spec.pcKeyTransform;
  return t && !FTUSA_ONLY_TRANSFORMS.has(t) ? t : null;
}

function isPlainBinding(spec) {
  if (!spec || typeof spec !== "object") return false;
  if (typeof spec.pc === "string") return true;
  if (spec.pcKey || spec.pcKeys) return true;
  return false;
}

function dictIndexes(dictionary) {
  const byKey = new Map();
  const byPc = new Map();
  const byFormDump = new Map();
  for (const row of dictionary.fields ?? []) {
    if (row.key) byKey.set(row.key, row);
    byFormDump.set(`${row.form}|${row.dumpId}`, row);
    if (row.pc && !byPc.has(row.pc)) byPc.set(row.pc, row);
  }
  return { byKey, byPc, byFormDump };
}

function resolveRow(spec, dict) {
  const keys = spec.pcKeys ?? (spec.pcKey ? [spec.pcKey] : []);
  for (const key of keys) {
    const row = dict.byKey.get(key);
    if (row) return row;
  }
  if (typeof spec.pc === "string") {
    const row = dict.byPc.get(spec.pc);
    if (row) return row;
    const m = spec.pc.match(/^(dependents|w2|f1099int|f1099r|f1099div|f1099misc|sch_c|f1098t)\.(.+)$/);
    if (m) return dict.byPc.get(`${m[1]}.${m[2]}`) ?? dict.byPc.get(spec.pc);
  }
  return null;
}

function walkFields(fieldsMapping, onField) {
  const screenRepeat = seedScreenRepeats(fieldsMapping);
  for (const [title, variants] of Object.entries(fieldsMapping)) {
    if (!Array.isArray(variants) || title.startsWith("_")) continue;
    for (const variant of variants) {
      if (!variant || variant._comment) continue;
      for (const field of variant.fields ?? []) {
        if (!field?.ftusa || !field.april) continue;
        onField(title, variant, field, screenRepeat);
      }
      for (const repeat of Object.values(variant.subRepeats ?? {})) {
        for (const field of repeat.fields ?? []) {
          if (!field?.ftusa || !field.april) continue;
          onField(title, variant, field, screenRepeat);
        }
      }
    }
  }
}

const dryRun = process.argv.includes("--dry-run");
const fieldsMapping = JSON.parse(await readFile(path.join(FTUSA_DIR, "mapping", "fields.json"), "utf8"));
const bindings = JSON.parse(await readFile(path.join(ROOT, "mapping", "bindings.json"), "utf8"));
const dictionary = JSON.parse(await readFile(path.join(ROOT, "mapping", "pc-federal-dictionary.json"), "utf8"));
const dict = dictIndexes(dictionary);

const seen = new Map();
const unmatched = [];
const skippedDerived = [];

walkFields(fieldsMapping, (title, variant, field, screenRepeat) => {
  const concept = fieldConcept(title, variant, field, screenRepeat);
  const spec = concept ? bindings[concept] : null;
  if (!spec) return;
  if (!isPlainBinding(spec)) {
    skippedDerived.push(concept);
    return;
  }
  const row = resolveRow(spec, dict);
  if (!row) {
    if (typeof spec.pc === "string") {
      const repeat = concept.includes(".") ? concept.split(".")[0] : null;
      const list = REPEAT_LIST[repeat] ?? null;
      const key = `${field.april}|pc:${spec.pc}|${list?.aprilList ?? ""}`;
      if (!seen.has(key)) {
        seen.set(key, {
          concept,
          april: field.april,
          ...(list ? { form: list.form, repeat, aprilList: list.aprilList } : {}),
          pc: spec.pc,
          ...(spec.pcTransform ? { transform: spec.pcTransform } : {}),
        });
      }
      return;
    }
    unmatched.push({ concept, april: field.april, pc: spec.pc, pcKey: spec.pcKey });
    return;
  }
  const repeat = concept.includes(".") ? concept.split(".")[0] : null;
  const list = REPEAT_LIST[repeat] ?? null;
  const key = `${field.april}|${row.form}|${row.dumpId}|${list?.aprilList ?? ""}`;
  if (seen.has(key)) return;
  seen.set(key, {
    concept,
    april: field.april,
    form: row.form,
    dumpId: row.dumpId,
    ...(spec.pc ? { pc: spec.pc } : {}),
    ...(aprilTransform(spec) ? { transform: aprilTransform(spec) } : {}),
    ...(list ? { repeat, aprilList: list.aprilList } : {}),
  });
});

const rules = [...seen.values()].sort((a, b) => a.april.localeCompare(b.april) || a.form.localeCompare(b.form));
const out = {
  _comment: "april path ← (form, dumpId) + transform. Resolve key at load from pc-federal-dictionary.json. Regenerated by scripts/seed-pc-to-april.mjs.",
  generatedAt: new Date().toISOString(),
  ruleCount: rules.length,
  rules,
};

if (!dryRun) await writeFile(OUT, `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify({
  wrote: dryRun ? null : OUT,
  rules: rules.length,
  unmatchedBindings: unmatched.length,
  derivedOrConstantSkipped: [...new Set(skippedDerived)].length,
}, null, 2));
if (unmatched.length) {
  console.log("unmatched (no dictionary row):");
  for (const row of unmatched.slice(0, 20)) console.log(`  ${row.concept} april=${row.april} pc=${row.pc ?? ""} pcKey=${row.pcKey ?? ""}`);
}
