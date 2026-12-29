#!/usr/bin/env node
// Match PC dictionary labels to April schema labels (writes_to_profile paths).
// High-confidence + reviewed rows stay in pc-april-matches.json.
// Medium matcher rows go to pc-april-matches-review.json for hand review.
//
//   node mapping/match-pc-april.js [--form w2 ...] [--dry-run]

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { optionsOf, proposeValueMap, typeConflict } from "./pc-options.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const APRIL_SCHEMA = join(HERE, "../april-diy-filer-profile-fields-2025.json");
const OUT = join(HERE, "pc-april-matches.json");
const REVIEW = join(HERE, "pc-april-matches-review.json");
const REJECTED = join(HERE, "pc-april-matches-rejected.json");

export const FORM_PAIRS = {
  w2: [/form_staging_data\.jobs/, "w2"],
  f1099int: [/f1099int_forms/, "f1099int"],
  f1099div: [/f1099div_forms/, "f1099div"],
  f1099r: [/f1099r_forms/, "f1099r"],
  f1099b: [/investment_gain_loss|f1099b_info/, "sch_d"],
  f1099g: [/f1099g_forms/, "f1099g"],
  f1099nec_misc: [/f1099(nec|misc)_forms/, "f1099misc"],
  schedule_c: [/schedule_c_businesses/, "sch_c"],
  education: [/educational_expenses|f1098t/, "f1098t"],
  k1_s_corp: [/k1_related\.k1_forms/, "k1_s_corp"],
  k1_partnership: [/k1_related\.k1_forms/, "k1_partnership"],
  dependent: [/related_parties/, "dependents"],
  taxpayer: [/^profile\.primary\./, "client"],
  spouse: [/^profile\.spouse\./, "client"],
  household: [/^profile\.household\./, "client"],
  energy: [/energy_credit/, "credits"],
  childcare: [/cdcc_child_dependent_care/, "f2441_providers"],
  childcare_dependents: [/cdcc_child_dependent_care/, "f2441_dependents"],
  sch_a: [/deductions\.|charity\./, "sch_a"],
  ptc: [/ptc_premium_tax_credit|f1095a_forms/, "f1095a"],
  estimates: [/estimated_tax_payments/, "estimates_2025"],
  f2210: [/underpayment|estimated_tax/, "f2210"],
  f2106: [/vehicles_standard_mileage|vehicles_actual/, "f2106"],
  f8829: [/home_business/, "f8829"],
};

const STOP = new Set(
  "a an the of and or to for from on in by at as is was be this that these your you any all if it its with per enter amount amounts profile form_staging_data info".split(" ")
);

function tokens(text) {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !STOP.has(w) && !/^\d$/.test(w));
}

function score(aprilTokens, row) {
  const own = new Set(tokens(`${row.label ?? ""} ${row.section ?? ""}`));
  if (!aprilTokens.length) return 0;
  const hit = aprilTokens.filter((t) => own.has(t)).length;
  return hit / aprilTokens.length;
}

function pcLeaf(key) {
  return String(key ?? "")
    .split(".")
    .pop()
    .replace(/__(taxpayer|spouse)$/i, "");
}

function dataKeyMatch(dataKey, row) {
  if (!dataKey) return false;
  const want = dataKey.replace(/^qualified_/, "");
  const leaf = pcLeaf(row.key);
  return leaf === dataKey || leaf === want || leaf.replace(/^qualified_/, "") === want;
}

function isSpouseTwin(a, b) {
  return pcLeaf(a) === pcLeaf(b) && a !== b;
}

const STATE_PATH = /\.state_([a-z]{2})(?:\.|\[|$)/;
const GENERIC_LABEL = /^(amount|city|state|zip|zip code|name|address|street address|apartment number|apt number|date|date of death|yes|no|county|code|telephone|phone|email|beginning balance|ending balance|tuition and fees)$/;

function isStateLocalityPath(path) {
  if (!STATE_PATH.test(path)) return false;
  // W-2 / 1099 / Sch C state boxes stay on the federal form matchers.
  return !/form_staging_data\.(jobs|interest_income\.f1099|dividend_income|retirement\.f1099|government_payments\.f1099g|schedule_c|educational|k1_related|gambling|cdcc)/.test(path);
}

function normLabel(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/\(click on[^)]*\)?|\[(?:override|adjust)\]/gi, " ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pcRowsForState(pcDict, st) {
  return pcDict.fields.filter((r) => {
    if (r.unlabeled) return false;
    if (st === "ma" && r.form === "ma_hc") return true;
    return r.form.startsWith(`${st}_`);
  });
}

function pickStateMatch(field, path, pcRows) {
  const aNorm = normLabel(field.label);
  if (!aNorm || aNorm.length < 10 || GENERIC_LABEL.test(aNorm)) return null;
  const spousePath = /\.spouse\./.test(path);
  const rows = (spousePath
    ? pcRows.filter((r) => /spouse/i.test(`${r.key} ${r.column ?? ""} ${r.label ?? ""}`))
    : pcRows.filter((r) => !/__spouse$|spouse_information|spouse_authentication/i.test(r.key ?? "")))
    .filter((r) => !typeConflict(r, field));
  if (!rows.length) return null;

  const exact = rows.filter((r) => normLabel(r.label) === aNorm);
  if (exact.length === 1) return { row: exact[0], s: 1, how: "exact" };
  if (exact.length > 1) {
    const topic = [...new Set(tokens(`${field.section_name ?? ""} ${field.screen_name ?? ""}`))];
    const ranked = exact.map((row) => ({ row, s: score(topic, row) })).sort((a, b) => b.s - a.s);
    if (ranked[0] && ranked[0].s >= 0.5 && ranked[0].s - (ranked[1]?.s ?? 0) >= 0.15) {
      return { ...ranked[0], how: "exact+topic" };
    }
    return null;
  }

  const fTokens = [...new Set(tokens(`${field.label ?? ""} ${field.data_key ?? ""}`))];
  const ranked = rows.map((row) => ({ row, s: score(fTokens, row) })).sort((a, b) => b.s - a.s);
  const best = ranked[0];
  if (!best) return null;
  const gap = best.s - (ranked[1]?.s ?? 0);
  const pcNorm = normLabel(best.row.label);
  const contained = aNorm.length >= 18 && pcNorm.length >= 18 && (pcNorm.includes(aNorm) || aNorm.includes(pcNorm));
  const keyHit = dataKeyMatch(field.data_key, best.row);
  if (keyHit && gap >= 0.2 && best.s >= 0.85) return { ...best, how: "datakey" };
  if (contained && gap >= 0.2 && best.s >= 0.85) return { ...best, how: "contained" };
  return null;
}

// A PC dropdown feeding an April choice question carries a proposed valueMap; one whose options
// name none of April's is demoted to review.
function choiceEvidence(pcDict, row, field) {
  if (row.type !== "select" || !field.options?.length) return {};
  const valueMap = proposeValueMap(optionsOf(pcDict, row), field.options);
  return Object.keys(valueMap).length ? { valueMap } : { noChoiceOverlap: true };
}

function matchStateFields(pcDict, aprilSchema, found, rejected, summary) {
  let april = 0;
  let high = 0;
  for (const field of aprilSchema.fields ?? []) {
    for (const path of field.writes_to_profile ?? []) {
      if (!isStateLocalityPath(path) || found[path] || rejected.has(path)) continue;
      april++;
      const st = path.match(STATE_PATH)?.[1];
      if (!st) continue;
      const best = pickStateMatch(field, path, pcRowsForState(pcDict, st));
      if (!best) continue;
      high++;
      found[path] = {
        form: best.row.form,
        dumpId: best.row.dumpId,
        pcKey: best.row.key,
        confidence: "high",
        source: "matcher",
        score: Number(best.s.toFixed(2)),
        ...choiceEvidence(pcDict, best.row, field),
        evidence: { april: field.label, pc: best.row.label, path, data_key: field.data_key, how: best.how },
      };
    }
  }
  summary.state = { april, high, medium: 0 };
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const only = argv.flatMap((a, i) => (argv[i - 1] === "--form" ? [a] : []));
  const [pcDict, aprilSchema, existing, rejectedDoc] = await Promise.all([
    JSON.parse(await readFile(join(HERE, "pc-federal-dictionary.json"), "utf8")),
    JSON.parse(await readFile(APRIL_SCHEMA, "utf8")),
    JSON.parse(await readFile(OUT, "utf8").catch(() => ({}))),
    JSON.parse(await readFile(REJECTED, "utf8").catch(() => ({}))),
  ]);
  const rejected = new Set(Object.keys(rejectedDoc.matches ?? {}));
  const kept = Object.fromEntries(Object.entries(existing.matches ?? {}).filter(([, v]) => v.reviewed || v.source !== "matcher"));
  const forms = only.length ? only.filter((f) => FORM_PAIRS[f]) : Object.keys(FORM_PAIRS);
  const found = { ...kept };
  if (only.length) {
    for (const [k, v] of Object.entries(existing.matches ?? {})) {
      if (v.source === "matcher" && !v.reviewed) found[k] = v;
    }
  }
  const summary = {};

  for (const form of forms) {
    const [pathRe, pcForm] = FORM_PAIRS[form];
    const pcRowsAll = pcDict.fields.filter((r) => r.form === pcForm && !r.unlabeled);
    const aprilFields = (aprilSchema.fields ?? []).filter((f) => (f.writes_to_profile ?? []).some((p) => pathRe.test(p)));
    let high = 0;
    let medium = 0;
    for (const field of aprilFields) {
      const path = (field.writes_to_profile ?? []).find((p) => pathRe.test(p)) ?? (field.writes_to_profile ?? [])[0];
      if (!path || found[path] || rejected.has(path)) continue;
      const spousePath = /\.spouse\./.test(path) || /_spouse$|spouse_/.test(field.data_key ?? "");
      const pcRows = (spousePath
        ? pcRowsAll.filter((r) => /spouse/i.test(`${r.key} ${r.column ?? ""} ${r.label ?? ""}`))
        : pcRowsAll.filter((r) => !/__spouse$|spouse_information|spouse_authentication/i.test(r.key ?? "")))
        .filter((r) => !typeConflict(r, field));
      if (!pcRows.length) continue;
      const fTokens = [...new Set(tokens(`${field.label ?? ""} ${field.data_key ?? ""}`))];
      const ranked = pcRows.map((row) => ({ row, s: score(fTokens, row) })).sort((a, b) => b.s - a.s);
      const best = ranked[0];
      if (!best || best.s < 0.5) continue;
      const gap = best.s - (ranked[1]?.s ?? 0);
      const twin = ranked[1] && isSpouseTwin(best.row.key, ranked[1].row.key);
      const keyHit = dataKeyMatch(field.data_key, best.row);
      const choice = choiceEvidence(pcDict, best.row, field);
      const confidence = !choice.noChoiceOverlap && (keyHit || (best.s >= 0.85 && (gap >= 0.15 || twin))) ? "high" : "medium";
      if (confidence === "high") high++;
      else medium++;
      found[path] = {
        form: best.row.form,
        dumpId: best.row.dumpId,
        pcKey: best.row.key,
        confidence,
        source: "matcher",
        score: Number(best.s.toFixed(2)),
        ...choice,
        evidence: { april: field.label, pc: best.row.label, path, data_key: field.data_key },
      };
    }
    summary[form] = { april: aprilFields.length, high, medium };
  }

  if (!only.length || only.includes("state")) {
    for (const [path, row] of Object.entries(found)) {
      if (row.source === "matcher" && isStateLocalityPath(path)) delete found[path];
    }
    matchStateFields(pcDict, aprilSchema, found, rejected, summary);
  }

  const high = Object.fromEntries(Object.entries(found).filter(([, v]) => v.reviewed || v.confidence === "high"));
  const review = Object.fromEntries(Object.entries(found).filter(([, v]) => !v.reviewed && v.confidence === "medium"));

  const highOut = {
    _comment: "Reviewed + high-confidence PC (form, dumpId) → April schema paths. Seed into pc-to-april.json. Medium matcher rows live in pc-april-matches-review.json.",
    _meta: {
      generatedAt: new Date().toISOString(),
      count: Object.keys(high).length,
      high: Object.values(high).filter((v) => v.confidence === "high").length,
      reviewed: Object.values(high).filter((v) => v.reviewed).length,
    },
    matches: high,
  };
  const reviewOut = {
    _comment: "Medium-confidence matcher rows — review before promoting into pc-april-matches.json / pc-to-april.json.",
    _meta: {
      generatedAt: new Date().toISOString(),
      count: Object.keys(review).length,
    },
    matches: review,
  };

  console.table(summary);
  console.log(`high+reviewed ${Object.keys(high).length}  medium-review ${Object.keys(review).length}`);
  if (dryRun) return;
  await writeFile(OUT, `${JSON.stringify(highOut, null, 2)}\n`);
  console.log(`Wrote ${OUT}`);
  if (!only.length) {
    await writeFile(REVIEW, `${JSON.stringify(reviewOut, null, 2)}\n`);
    console.log(`Wrote ${REVIEW}`);
  }
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) await main();
