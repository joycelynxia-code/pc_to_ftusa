#!/usr/bin/env node
// Proposes FTUSA concept -> ProConnect dictionary key matches into mapping/pc-ftusa-matches.json.
// Each FTUSA repeat is only matched against its paired PC forms (FORM_PAIRS), by IRS box/line
// and by label wording. Hand-written or reviewed entries are never touched; re-running replaces
// only earlier matcher output. Nothing is written to bindings.json.
//
//   node mapping/match-pc-ftusa.js [--repeat k1_s_corp ...] [--dry-run]

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fieldConcept, seedScreenRepeats } from "../ftusa/concept.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "pc-ftusa-matches.json");
const FIELDS_PATH = join(resolve(process.env.FTUSA_DIR ?? join(HERE, "..", "..", "ftusa_automation")), "mapping", "fields.json");

// FTUSA repeat -> PC dictionary forms that hold the same items.
export const FORM_PAIRS = {
  w2: ["w2"],
  f1099int: ["f1099int"],
  f1099div: ["f1099div"],
  f1099r: ["f1099r"],
  ira: ["adjustments", "f1099r"],
  w2g: ["w2g"],
  f1099g: ["f1099g"],
  ssa1099: ["ss_misc"],
  f1099nec_misc: ["ss_misc", "sch_c"],
  schedule_c: ["sch_c"],
  schedule_c_vehicle: ["f2106", "sch_c"],
  schedule_e: ["sch_e"],
  k1_s_corp: ["k1_s_corp"],
  k1_partnership: ["k1_partnership"],
  investment_sale: ["sch_d"],
  depreciable_asset: ["f4562"],
  hsa: ["f8889"],
  education: ["f1098t"],
  childcare: ["f2441_providers", "f2441_dependents"],
  dependent: ["dependents"],
  f1098: ["sch_a"],
  f1098e: ["adjustments"],
  charity: ["sch_a", "f8283_donee", "f8283_a", "f8283_b"],
  energy_credit: ["credits"],
  f1095a: ["f1095a"],
};

const STOP = new Set(
  "a an the of and or to for from on in by at as is was be this that these your you any all if it its with per enter amount amounts click arrow select list button expand override adjust mandatory none blank only than see note line box form federal temp entered".split(" ")
);
const SYNONYMS = {
  dividends: "dividend", gains: "gain", losses: "loss", deductions: "deduction", deduct: "deduction",
  carryforward: "carryover", carryovers: "carryover", cf: "carryover", inc: "income", int: "interest",
  div: "dividend", gov: "government", govt: "government", contributions: "contribution", cont: "contribution",
  expenses: "expense", exp: "expense", withheld: "withholding", distributions: "distribution", dist: "distribution",
  stcgl: "short term capital gain loss", ltcgl: "long term capital gain loss", ein: "employer identification number",
  tp: "taxpayer", sp: "spouse", py: "prior year", contrib: "contribution", emp: "employer", ins: "insurance",
  med: "medical", qual: "qualified", ret: "retirement",
};
// FTUSA concept tails that are resolver names, not wording.
const RESOLVER_TAIL = /^(first_defined_at_paths|sum_of|sum_item_field|any_true|any_of|value_in|constant_if_any_positive)$/;
// Code/amount list rows (K-1 box 12/13/16 codes) need a list mapping, not a single key.
const CODE_LIST = /(^|\.)(code|amt|\w+_[ta]\d+)$/;
const BOOL_KINDS = /^(radio-bool|checkbox)/;
const SELECT_KINDS = /^(select|radio-enum)/;
// Flow / UI concepts drive FTUSA navigation and are never filled from a PC value.
const FLOW_CONCEPT = /^ui\.|(flag|_by_keyword|xml_tag_nth|intro_has_\w+)$/;
const OWNER_COLUMN = /^(Taxpayer|Spouse)$/;

function stem(w) {
  if (SYNONYMS[w]) return SYNONYMS[w];
  return w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
}

export function tokens(text) {
  return String(text ?? "")
    .toLowerCase()
    .replace(/\(click on [^)]*\)?|\[(override|adjust)\]|\(mandatory\)/g, " ")
    .replace(/\bu\.?\s?s\.?\b/g, " us ")
    .split(/[^a-z0-9%]+/)
    .flatMap((w) => (w ? stem(w).split(" ") : []))
    .filter((w) => w && !STOP.has(w) && !/^\d$/.test(w));
}

function conceptTail(concept) {
  const tail = concept.split(".").pop();
  // The leading segment is the repeat name, except taxpayer./spouse. which name the owner.
  const parts = concept.split(".");
  const words = /^(taxpayer|spouse)$/.test(parts[0]) ? parts : parts.slice(1);
  return RESOLVER_TAIL.test(tail) ? "" : words.join(" ").replace(/(^|\s)(is|has)_/g, "$1");
}

// FTUSA wording for a group of concepts sharing one input: its label if any member has one, else concept names.
function groupText(members) {
  const label = members.find(([, v]) => v.label)?.[1].label;
  if (label) return label.replace(/^box\s*\d+[a-z]?\s*-\s*/i, "");
  return [...new Set(members.map(([k]) => conceptTail(k)).filter(Boolean))].join(" ");
}

const boxOf = (label) => label?.match(/^box\s*(\d+[a-z]?)\b/i)?.[1].toLowerCase() ?? null;

// How FTUSA's fields.json already sources each concept, so the matcher only works on real gaps:
// "derived" (an April resolver that still runs in PC mode), "constant" (fixed answer by design).
export function conceptSources(fieldsJson) {
  const copy = structuredClone(fieldsJson);
  const screenRepeat = seedScreenRepeats(copy);
  const seen = new Map();
  for (const [title, variants] of Object.entries(copy)) {
    if (!Array.isArray(variants) || title.startsWith("_")) continue;
    for (const variant of variants) {
      const subFields = Object.values(variant.subRepeats ?? {}).flatMap((r) => r.fields ?? []);
      for (const field of [...(variant.fields ?? []), ...subFields]) {
        if (!field?.ftusa) continue;
        const concept = fieldConcept(title, variant, field, screenRepeat);
        if (!concept) continue;
        const kind = field.april != null ? "april" : field.derivedFrom ? "derived" : field.constant != null && !field._needsMapping ? "constant" : "open";
        seen.set(concept, [...(seen.get(concept) ?? []), kind]);
      }
    }
  }
  // A concept is only settled when every field carrying it is.
  return new Map([...seen].map(([c, kinds]) => [c, kinds.every((k) => k === kinds[0]) ? kinds[0] : "open"]));
}

function isBound(spec) {
  return Boolean(spec && (spec.pc != null || spec.pcKey || spec.pcKeys || spec.pcDerivedFrom || spec.pcBoolDerivedFrom || spec.pcConstant != null));
}

// The pcKeyTransform a pairing needs, or null when kinds can't be bridged.
// The pcKeyTransform a pairing needs (clean = same kind on both sides), or null when kinds can't be bridged.
function transformFor(ftusaKind, row) {
  const pcBool = row.type === "checkbox" || row.type === "radio";
  if (BOOL_KINDS.test(ftusaKind)) {
    if (pcBool) return { transform: "checkboxToBool", clean: true };
    if (/\b1\s*=\s*yes/i.test(row.label ?? "")) return { transform: "codeIsOne", clean: false };
    return row.type === "text" ? { transform: "nonZeroToBool", clean: false } : null;
  }
  if (pcBool) return null;
  if (SELECT_KINDS.test(ftusaKind)) return { transform: row.type === "select" ? "selectCode" : "none", clean: row.type === "select" };
  return { transform: "none", clean: ftusaKind === "text" && row.type === "text" };
}

const labelTokens = (row) => new Set(tokens(`${row.label ?? ""} ${row.row ?? ""}`));
// Section / tab / column only confirm a word ("Employer Information" for a bare "City"); they never cost.
const contextTokens = (row) => new Set(tokens(`${row.section ?? ""} ${row.tab ?? ""} ${row.column ?? ""}`));

function score(fTokens, row, weight) {
  const own = labelTokens(row);
  const ctx = contextTokens(row);
  const total = fTokens.reduce((s, t) => s + weight(t), 0);
  if (!total) return 0;
  const hit = fTokens.reduce((s, t) => s + (own.has(t) ? weight(t) : ctx.has(t) ? 0.6 * weight(t) : 0), 0);
  const extra = [...own].filter((t) => !fTokens.includes(t)).length;
  return hit / total - Math.min(0.3, 0.03 * extra) - (row.disabled ? 0.1 : 0);
}

const sameExceptOwner = (a, b) =>
  a && b && OWNER_COLUMN.test(a.row.column ?? "") && OWNER_COLUMN.test(b.row.column ?? "") && a.row.column !== b.row.column &&
  a.row.label === b.row.label && a.row.section === b.row.section;

function matchRepeat(repeat, groups, pcRows) {
  const df = new Map();
  for (const r of pcRows) for (const t of labelTokens(r)) df.set(t, (df.get(t) ?? 0) + 1);
  const weight = (t) => Math.log(1 + pcRows.length / (df.get(t) ?? 0.5));

  const proposals = [];
  const unmatched = [];
  const miss = (members, extra) => members.forEach(([concept]) => unmatched.push({ concept, ...extra }));
  for (const members of groups) {
    const [concept0, spec] = members[0];
    const text = groupText(members);
    const fTokens = [...new Set(tokens(text))];
    if (CODE_LIST.test(concept0)) {
      miss(members, { reason: "code/amount list" });
      continue;
    }
    if (!fTokens.length) {
      miss(members, { reason: "no FTUSA label" });
      continue;
    }
    const labeled = members.some(([, v]) => v.label);
    const box = boxOf(members.find(([, v]) => v.label)?.[1].label);
    const ranked = pcRows
      .map((row) => {
        const kind = transformFor(spec.kind, row);
        if (!kind) return null;
        let s = score(fTokens, row, weight);
        if (box && row.line) s += row.line === box ? 0.3 : -0.3;
        return { row, s, ...kind };
      })
      .filter(Boolean)
      .sort((a, b) => b.s - a.s);
    const [best] = ranked;
    // A Taxpayer/Spouse pair of one PC line is one answer per owner, not two rival candidates.
    const ownerPair = sameExceptOwner(best, ranked[1]) && !fTokens.some((t) => t === "taxpayer" || t === "spouse");
    const next = ranked[ownerPair ? 2 : 1];
    const margin = best ? best.s - (next?.s ?? 0) : 0;
    const boxMatch = Boolean(box && best?.row.line === box);
    const confidence =
      !best || best.s < 0.5 ? null
      // Concept names alone ("payer ein") are too terse to trust without a label or box.
      : best.clean && !ownerPair && ((boxMatch && margin >= 0.1) || (labeled && best.s >= 0.85 && margin >= 0.2)) ? "high"
      : margin >= 0.05 || boxMatch ? "medium"
      : null;
    const candidates = ranked.slice(0, 3).map((c) => ({ pcKey: c.row.key, score: Number(c.s.toFixed(2)) }));
    if (!confidence) {
      miss(members, { ftusaText: text, reason: best ? "no clear winner" : "no compatible PC field", candidates });
      continue;
    }
    const keys = ownerPair
      ? [best, ranked[1]].sort((a, b) => (a.row.column === "Taxpayer" ? -1 : 1) - (b.row.column === "Taxpayer" ? -1 : 1)).map((c) => c.row.key)
      : [best.row.key];
    for (const [concept, cspec] of members) {
      proposals.push({
        concept,
        score: best.s,
        entry: {
          ...(keys.length > 1 ? { pcKeys: keys } : { pcKey: keys[0] }),
          confidence,
          ...(best.transform !== "none" ? { transform: best.transform } : {}),
          ...(ownerPair ? { note: "Taxpayer / Spouse columns: pick by the item's owner" } : {}),
          ftusaId: cspec.ftusaId,
          ftusaScreen: cspec.screen,
          domain: repeat,
          source: "matcher",
          score: Number(best.s.toFixed(2)),
          evidence: { ftusa: text, pc: best.row.label ?? best.row.row, ...(boxMatch ? { box } : {}) },
          ...(confidence === "medium" ? { alternatives: candidates.slice(1) } : {}),
        },
      });
    }
  }
  // One PC field rarely feeds two FTUSA inputs; the weaker claim drops to medium for review.
  const byKey = new Map();
  for (const p of proposals.sort((a, b) => b.score - a.score)) {
    const pcKey = p.entry.pcKey ?? p.entry.pcKeys[0];
    const owner = byKey.get(pcKey);
    if (owner && owner.ftusaId !== p.entry.ftusaId) {
      p.entry.confidence = "medium";
      p.entry.note = `Same PC field as ${owner.concept}`;
    } else if (!owner) byKey.set(pcKey, { concept: p.concept, ftusaId: p.entry.ftusaId });
  }
  return { proposals, unmatched };
}

// An open concept sharing its FTUSA input with a bound one takes the same source.
function aliasEntry(repeat, cspec, fromConcept, from) {
  const keys = from.pcKeys ?? (from.pcKey ? [from.pcKey] : null);
  const transform = from.pcKeyTransform ?? from.transform;
  return {
    ...(keys ? (keys.length > 1 ? { pcKeys: keys } : { pcKey: keys[0] }) : { pc: from.pc, ...(from.pcTransform ? { pcTransform: from.pcTransform } : {}) }),
    confidence: "high",
    ...(keys && transform ? { transform } : {}),
    note: `Same FTUSA input as ${fromConcept}`,
    ftusaId: cspec.ftusaId,
    ftusaScreen: cspec.screen,
    domain: repeat,
    source: "matcher",
    aliasOf: fromConcept,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes("--dry-run");
  const only = argv.flatMap((a, i) => (argv[i - 1] === "--repeat" ? [a] : []));
  const [pcDict, ftusaDict, bindings, existing, fieldsJson] = await Promise.all(
    ["pc-federal-dictionary.json", "../ftusa/ftusa-dictionary.json", "bindings.json", "pc-ftusa-matches.json", FIELDS_PATH].map(async (p) =>
      JSON.parse(await readFile(resolve(HERE, p), "utf8"))
    )
  );
  const sources = conceptSources(fieldsJson);

  const kept = Object.fromEntries(
    Object.entries(existing.matches ?? {}).filter(([, v]) => v.source !== "matcher" || v.reviewed)
  );
  const repeats = only.length ? only : Object.keys(FORM_PAIRS);
  const matches = { ...kept };
  // A --repeat run keeps earlier matcher output for the other repeats.
  for (const [k, v] of Object.entries(existing.matches ?? {})) {
    if (v.source === "matcher" && !v.reviewed && !repeats.includes(v.domain)) matches[k] = v;
  }
  const unmatched = only.length ? { ...(existing.unmatched ?? {}) } : {};
  const summary = {};

  for (const repeat of repeats) {
    const forms = new Set(FORM_PAIRS[repeat]);
    const pcRows = pcDict.fields.filter((r) => forms.has(r.form) && !r.unlabeled && r.scope !== "state");
    const byId = new Map();
    for (const entry of Object.entries(ftusaDict.concepts)) {
      const [k, v] = entry;
      if (v.repeat !== repeat || v.scope !== "federal" || FLOW_CONCEPT.test(k) || v.kind === "radio-constant") continue;
      byId.set(v.ftusaId, [...(byId.get(v.ftusaId) ?? []), entry]);
    }
    const groups = [];
    let aliases = 0;
    const settled = [];
    for (const members of byId.values()) {
      const open = members.filter(([k]) => !isBound(bindings[k]) && !kept[k]);
      if (!open.length) continue;
      // Only concepts on a fields.json field get filled; other names for the same input need nothing.
      const filled = members.find(([k]) => sources.has(k))?.[0];
      const settle = (k, reason) => settled.push({ concept: k, reason });
      for (const [k] of open.filter(([k]) => !sources.has(k))) settle(k, filled ? `not in fields.json (same input as ${filled})` : "not in fields.json");
      const live = open.filter(([k]) => sources.has(k));
      // Resolver-backed and constant concepts need no PC source.
      for (const [k] of live.filter(([k]) => sources.get(k) === "derived")) settle(k, "FTUSA resolver");
      for (const [k] of live.filter(([k]) => sources.get(k) === "constant")) settle(k, "constant by design");
      const todo = live.filter(([k]) => !["derived", "constant"].includes(sources.get(k)));
      if (!todo.length) continue;
      const source = members.find(([k]) => isBound(bindings[k]) && (bindings[k].pc != null || bindings[k].pcKey || bindings[k].pcKeys)) ??
        members.find(([k]) => kept[k]?.confidence === "high");
      if (source) {
        const [fromConcept] = source;
        for (const [k, v] of todo) matches[k] = aliasEntry(repeat, v, fromConcept, bindings[fromConcept] ?? kept[fromConcept]);
        aliases += todo.length;
      } else groups.push(todo);
    }
    const { proposals, unmatched: miss } = matchRepeat(repeat, groups, pcRows);
    for (const p of proposals) matches[p.concept] = p.entry;
    unmatched[repeat] = [...miss, ...settled];
    summary[repeat] = {
      open: groups.reduce((n, g) => n + g.length, 0) + aliases,
      alias: aliases,
      high: proposals.filter((p) => p.entry.confidence === "high").length,
      medium: proposals.filter((p) => p.entry.confidence === "medium").length,
      unmatched: miss.length,
      settled: settled.length,
    };
  }


  const values = Object.values(matches);
  const out = {
    _comment: existing._comment,
    _meta: {
      generatedAt: new Date().toISOString(),
      count: values.length,
      high: values.filter((v) => v.confidence === "high").length,
      medium: values.filter((v) => v.confidence === "medium").length,
      matcher: values.filter((v) => v.source === "matcher").length,
    },
    matches,
    unmatched,
  };
  console.table(summary);
  if (dryRun) return;
  await writeFile(OUT, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`Wrote ${OUT}`);
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isCli) await main();
