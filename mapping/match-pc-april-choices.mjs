#!/usr/bin/env node
// Pairs PC dropdowns with April SINGLE_CHOICE questions by their choices: a PC dropdown whose options
// name most of an April question's options (and whose label/form fit) is proposed with a valueMap.
// Writes mapping/pc-april-choice-matches.json for review; reviewed rows go into
// pc-to-april-extra.json as rules with `valueMap`.
//
//   node mapping/match-pc-april-choices.mjs

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FORM_PAIRS } from "./match-pc-april.js";
import { normAprilPath, optionsOf, proposeValueMap } from "./pc-options.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "pc-april-choice-matches.json");
const load = async (p) => JSON.parse(await readFile(join(HERE, p), "utf8"));

const [dict, aprilSchema, seeded, extra] = await Promise.all([
  load("pc-federal-dictionary.json"),
  load("../april-diy-filer-profile-fields-2025.json"),
  load("pc-to-april.json"),
  load("pc-to-april-extra.json"),
]);

const STOP = new Set("a an the of and or to for from on in by at as is was be your you any all if it its with per enter click arrow select list".split(" "));
const words = (s) => String(s ?? "").toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));
function overlap(a, b) {
  const A = new Set(words(a));
  const B = new Set(words(b));
  if (!A.size || !B.size) return 0;
  return [...A].filter((w) => B.has(w)).length / Math.min(A.size, B.size);
}

// April paths some rule already writes (full path, no [*]).
const ruled = new Map();
for (const r of [...(seeded.rules ?? []), ...(extra.rules ?? [])]) {
  const p = normAprilPath(r.aprilList ? `${r.aprilList}.${r.april}` : r.april);
  ruled.set(p, r);
}

// PC forms an April path may come from (FORM_PAIRS), else any form.
function formsFor(path) {
  const forms = Object.values(FORM_PAIRS).filter(([re]) => re.test(path)).map(([, f]) => f);
  const st = path.match(/\.state_([a-z]{2})(?:\.|$)/)?.[1];
  return { forms, state: st };
}

const isYesNo = (opts) => opts.every((o) => /^(yes|no|true|false|y|n)$/i.test(String(o.value)));
const pcRows = dict.fields.filter((r) => r.type === "select" && !r.unlabeled && r.optionSet !== "set1" && r.optionSet !== "set2" && optionsOf(dict, r)?.length >= 2);

const out = [];
for (const field of aprilSchema.fields ?? []) {
  if (field.question_type !== "SINGLE_CHOICE" || !(field.options?.length >= 2) || isYesNo(field.options)) continue;
  for (const raw of field.writes_to_profile ?? []) {
    const path = normAprilPath(raw);
    const { forms, state } = formsFor(raw);
    const candidates = [];
    for (const row of pcRows) {
      // State questions only from that state's PC forms; federal ones from their paired forms.
      if (state && !row.form.startsWith(`${state}_`)) continue;
      if (!state && forms.length && !forms.includes(row.form)) continue;
      const pcOptions = optionsOf(dict, row);
      const valueMap = proposeValueMap(pcOptions, field.options);
      const aprilHit = new Set(Object.values(valueMap)).size;
      if (aprilHit < 2) continue;
      const coverage = aprilHit / field.options.length;
      const label = overlap(`${field.label} ${field.data_key}`, `${row.label} ${row.section ?? ""}`);
      const score = Number((0.7 * coverage + 0.3 * Math.min(1, label)).toFixed(2));
      candidates.push({ row, valueMap, coverage: Number(coverage.toFixed(2)), label: Number(label.toFixed(2)), score });
    }
    if (!candidates.length) continue;
    candidates.sort((a, b) => b.score - a.score);
    const [best, next] = candidates;
    const existing = ruled.get(path);
    const confidence = best.coverage >= 0.6 && best.label >= 0.3 && best.score - (next?.score ?? 0) >= 0.1 ? "high" : "medium";
    out.push({
      april: path,
      data_key: field.data_key,
      aprilLabel: field.label,
      confidence,
      score: best.score,
      coverage: best.coverage,
      labelScore: best.label,
      form: best.row.form,
      dumpId: best.row.dumpId,
      pcLabel: best.row.label,
      valueMap: best.valueMap,
      aprilOptions: field.options.map((o) => `${o.value} = ${o.label}`),
      pcOptions: optionsOf(dict, best.row).map((o) => o.text),
      ...(existing ? { existingRule: { form: existing.form, dumpId: existing.dumpId, ...(existing.valueMap ? { valueMap: true } : {}), ...(existing.transform ? { transform: existing.transform } : {}) } } : {}),
      ...(next ? { runnerUp: { form: next.row.form, dumpId: next.row.dumpId, pcLabel: next.row.label, score: next.score } } : {}),
    });
  }
}

out.sort((a, b) => (a.confidence === b.confidence ? b.score - a.score : a.confidence === "high" ? -1 : 1));
const counts = { high: out.filter((o) => o.confidence === "high").length, medium: out.filter((o) => o.confidence === "medium").length, alreadyRuled: out.filter((o) => o.existingRule).length };
await writeFile(OUT, `${JSON.stringify({
  _comment: "PC dropdown ↔ April SINGLE_CHOICE pairs found by matching their choices, with proposed valueMap (PC code → April value). Review, then add as rules with `valueMap` in pc-to-april-extra.json. Regenerate: node mapping/match-pc-april-choices.mjs",
  _meta: { generatedAt: new Date().toISOString(), counts },
  matches: out,
}, null, 2)}\n`);
console.log(counts);
console.log(`Wrote ${OUT}`);
