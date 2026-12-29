#!/usr/bin/env node
// Lists every PC→April rule and pending match whose PC side is a dropdown (or whose control type
// can't feed the April question) with both sides' choices, so value maps can be reviewed.
// Writes mapping/pc-april-select-review.json. Statuses:
//   needs-valueMap  April has fixed options and the rule passes PC's value through
//   raw-code        PC values look like "2 = Married filing jointly" and nothing strips the code
//   type-mismatch   e.g. a PC checkbox feeding an April state, a dropdown feeding an ID number
//   ok              valueMap present, or PC's plain values (state codes) need no mapping
//
//   node mapping/review-pc-april-selects.mjs

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { aprilFieldsByPath, normAprilPath, optionsOf, proposeValueMap, typeConflict } from "./pc-options.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "pc-april-select-review.json");
const load = async (p) => JSON.parse(await readFile(join(HERE, p), "utf8"));

const [dict, seeded, extra, review, aprilSchema] = await Promise.all([
  load("pc-federal-dictionary.json"),
  load("pc-to-april.json"),
  load("pc-to-april-extra.json"),
  load("pc-april-matches-review.json"),
  load("../april-diy-filer-profile-fields-2025.json"),
]);
const rows = new Map(dict.fields.map((r) => [`${r.form}|${r.dumpId}`, r]));
const aprilByPath = aprilFieldsByPath(aprilSchema);
const CODE_TEXT = /^\s*[A-Z0-9]+\s*=\s*\S/i;

function entry(source, april, { form, dumpId, transform, valueMap }) {
  const row = rows.get(`${form}|${dumpId}`);
  const aprilField = aprilByPath.get(normAprilPath(april));
  const conflict = typeConflict(row, aprilField, { converted: !!(transform || valueMap) });
  if (row?.type !== "select" && !conflict) return null;
  const pcOptions = optionsOf(dict, row);
  const aprilOptions = aprilField?.options ?? null;
  const proposed = proposeValueMap(pcOptions, aprilOptions);
  const status = conflict ? "type-mismatch"
    : valueMap ? "ok"
    : aprilOptions?.length ? "needs-valueMap"
    : pcOptions?.some((o) => CODE_TEXT.test(o.text)) && !transform ? "raw-code"
    : "ok";
  return {
    status,
    source,
    april: normAprilPath(april),
    form,
    dumpId,
    pcLabel: row?.label ?? null,
    pcType: row?.type ?? null,
    ...(conflict ? { conflict } : {}),
    ...(transform ? { transform } : {}),
    ...(valueMap ? { valueMap } : {}),
    ...(Object.keys(proposed).length && !valueMap ? { proposedValueMap: proposed } : {}),
    pcOptions: row?.optionSet ? `optionSets.${row.optionSet}` : (pcOptions ?? []).map((o) => o.text),
    aprilQuestion: aprilField
      ? { data_key: aprilField.data_key, type: aprilField.question_type, ...(aprilOptions ? { options: aprilOptions.map((o) => `${o.value} = ${o.label}`) } : {}) }
      : null,
  };
}

const out = [];
for (const [source, doc] of [["pc-to-april.json", seeded], ["pc-to-april-extra.json", extra]]) {
  for (const r of doc.rules ?? []) {
    if (!r.dumpId) continue;
    const e = entry(source, r.aprilList ? `${r.aprilList}.${r.april}` : r.april, r);
    if (e) out.push(e);
  }
}
for (const [path, m] of Object.entries(review.matches ?? {})) {
  const e = entry("pc-april-matches-review.json", path, m);
  if (e) out.push(e);
}

const order = { "type-mismatch": 0, "needs-valueMap": 1, "raw-code": 2, ok: 3 };
out.sort((a, b) => order[a.status] - order[b.status] || a.april.localeCompare(b.april));
const counts = out.reduce((m, e) => ({ ...m, [e.status]: (m[e.status] ?? 0) + 1 }), {});
await writeFile(OUT, `${JSON.stringify({
  _comment: "PC dropdown → April rules/matches with both sides' choices. Regenerate: node mapping/review-pc-april-selects.mjs. Add reviewed maps as `valueMap` on the rule in pc-to-april-extra.json.",
  _meta: { generatedAt: new Date().toISOString(), counts },
  entries: out,
}, null, 2)}\n`);
console.log(counts);
console.log(`Wrote ${OUT}`);
