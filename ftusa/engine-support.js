// Pure (no Playwright/DOM) resolution logic shared by engine.js (the live
// fill) and resolve-payload.js (the offline preview) — kept in one place so
// the two can never drift: whatever value the preview shows for a field is
// exactly what the live run would type/click for it.

import { getByPath } from "./util.js";
import { resolveDerive as resolveDeriveStatic, resolveTransform as resolveTransformStatic, derive, isScheduleCExpenseGatedOff } from "./resolvers.js";

// Mutable so pause→retry can swap in a freshly imported resolvers module
// (engine.reloadFieldsMapping) — static ESM imports are otherwise frozen
// for the life of the process, and new transforms/derives would throw
// "unknown transform/derive" on retry.
let resolveTransform = resolveTransformStatic;
let resolveDerive = resolveDeriveStatic;

export function setResolveTransform(fn) {
  resolveTransform = fn;
}

export function setResolveDerive(fn) {
  resolveDerive = fn;
}

// Which ftusa ids a field descriptor answers (radio-enum's enumMap values
// count too) — used to tell "this visible DOM field is covered by the
// mapping" apart from "no entry at all for it".
export function fieldIds(field) {
  const { kind, id, trueId, falseId } = field.ftusa ?? {};
  const ids = [];
  if (id) ids.push(id);
  if (trueId) ids.push(trueId);
  if (falseId) ids.push(falseId);
  if (kind === "radio-enum" && field.enumMap) ids.push(...Object.values(field.enumMap));
  return ids;
}

export function findMappingForId(screenDef, id) {
  for (const field of screenDef?.fields ?? []) {
    if (fieldIds(field).includes(id)) return field;
    // FTUSA sometimes suffixes stable prefixes with a per-form instance id
    // (e.g. mortgage_ending_balance_f_183618). idPattern matches those.
    const pattern = field.ftusa?.idPattern;
    if (pattern && new RegExp(pattern).test(id)) return field;
  }
  return null;
}

// True when this DOM id should be left alone (not filled, not logged to
// unconfirmed). `globalIgnored` entries look like
// { title, id? , idPattern? }. Screen-local patterns live on
// screenDef.ignoreIdPatterns as regex source strings.
export function isIgnoredId(title, id, screenDef, globalIgnored = []) {
  for (const p of screenDef?.ignoreIdPatterns ?? []) {
    if (new RegExp(p).test(id)) return true;
  }
  for (const e of globalIgnored) {
    if (e.title && e.title !== title) continue;
    if (e.id && e.id === id) return true;
    if (e.idPattern && new RegExp(e.idPattern).test(id)) return true;
  }
  return false;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A subRepeats field's id is index-parameterized (`idTemplate`, e.g.
// "emp_use_c{i1}") or an explicit per-index list (`idByIndex`) rather than
// a fixed string — turns a template into a regex that matches any row's
// concrete id, by splitting on the {i}/{i1} placeholders and escaping the
// literal segments in between.
function idTemplateToRegex(template) {
  const parts = template.replace(/\{i1\}|\{i\}/g, "\0").split("\0").map(escapeRegExp);
  return new RegExp(`^${parts.join("\\d+")}$`);
}

export function subRepeatCoversId(screenDef, id) {
  for (const repeat of Object.values(screenDef?.subRepeats ?? {})) {
    for (const field of repeat.fields) {
      const ftusa = field.ftusa;
      if (ftusa.id === id) return true;
      if (ftusa.idByIndex?.includes(id)) return true;
      if (ftusa.idTemplate && idTemplateToRegex(ftusa.idTemplate).test(id)) return true;
    }
  }
  return false;
}

export function deriveValue(fn, ctx, args) {
  return resolveDerive(fn, ctx, args);
}

export function resolveSubRepeatRows(repeat, ctx) {
  if (repeat.derivedRows) return resolveDerive(repeat.derivedRows.fn, ctx, repeat.derivedRows.args) ?? [];
  if (isScheduleCExpenseGatedOff(ctx.item, repeat.aprilArrayPath)) return [];
  return getByPath(ctx.item, repeat.aprilArrayPath) ?? [];
}

export const DEFAULT_PHONE = "5555555555";

export function isPhoneNumberField(fieldOrVisible) {
  const kind = fieldOrVisible.ftusa?.kind ?? fieldOrVisible.type;
  if (kind && kind !== "text" && kind !== "tel") return false;
  const tokens = [
    fieldOrVisible.ftusa?.id,
    fieldOrVisible.ftusa?.idTemplate,
    fieldOrVisible.id,
    fieldOrVisible.name,
    ...(fieldOrVisible.ftusa?.idByIndex ?? []),
  ].filter(Boolean);
  return tokens.some((t) => /phone/i.test(String(t)) && !/^is_/i.test(String(t)));
}

export function resolveValue(field, ctx) {
  let value;
  if ("constant" in field) {
    value = field.constant;
  } else if (field.derivedFrom) {
    value = resolveDerive(field.derivedFrom.fn, ctx, field.derivedFrom.args);
  } else if (field.april) {
    // Prefer ctx.item (list/hub entry). Absolute April paths (primary.*/spouse.*/
    // household.*/flow.*/form_staging_data.*) still resolve from the profile when
    // the current item is a synthetic singleton (e.g. 1098 mortgage_int ←
    // home_mortgage_interest_amt while item is {}).
    value = getByPath(ctx.item, field.april);
    if (isScheduleCExpenseGatedOff(ctx.item, field.april)) value = undefined;
    if (
      value === undefined &&
      ctx.profile &&
      ctx.item !== ctx.profile &&
      /^(primary|spouse|household|flow|form_staging_data|related_parties|client|ira|f8606|sch_a|f2210)\./.test(field.april)
    ) {
      value = getByPath(ctx.profile, field.april);
    }
  } else {
    value = undefined;
  }
  // Apply after derivedFrom too (e.g. K-1 CODE_A → select option "A",
  // hsaTotalDistributions → positiveAmountOrNull).
  if (field.transform) value = resolveTransform(field.transform, value);
  if ((value == null || value === "") && isPhoneNumberField(field)) return DEFAULT_PHONE;
  return value;
}

// A screen/loop's `condition` may be:
//   - a plain boolean payload path (string)
//   - a named zero-arg boolean resolver, e.g. { fn: "hasSpouseOnReturn" }
//   - a payload path checked against a set of values, e.g.
//     { path: "household.filing_status.federal", in: ["MFS", "MARRIED_FILING_SEPARATELY"] }
export function evalCondition(condition, ctx) {
  if (condition == null) return true;
  if (typeof condition === "string") return Boolean(getByPath(ctx.profile, condition));
  if (condition.not) return !evalCondition(condition.not, ctx);
  if (condition.fn) return Boolean(resolveDerive(condition.fn, ctx, condition.args));
  if (condition.path && condition.in) return condition.in.includes(getByPath(ctx.profile, condition.path));
  throw new Error(`evalCondition: unrecognized condition shape ${JSON.stringify(condition)}`);
}

// Resolves a screen entry's `items` declaration into an actual array — a
// section with zero items is naturally never entered (no data to loop
// over), which is what replaces a fixed milestone list (see the refactor
// plan §4): "does this filer have retirement/gambling/dependents" comes
// straight from whether April's own arrays are populated.
//
// The array itself is the AUTHORITATIVE signal, never `itemsDecl.condition`
// — `condition` is kept only as a secondary consistency check (see
// checkItemsCondition below), not a gate. Exceptions opt in via
// `gateOnCondition` or a computed `fn` (Sch C: is_self_employment_selected
// falsy wins over leftover schedule_c_businesses — see scheduleCBusinesses).
// Gambling W-2Gs use the forms array even when is_gambling_income is false.
export function resolveItems(itemsDecl, ctx) {
  if (!itemsDecl) return null;
  // Opt-in exception to the array-authoritative rule above (per
  // instructions, for "Your Dependents and Qualifying Children"): when a
  // screen explicitly sets `gateOnCondition: true`, a false `condition`
  // suppresses the array outright — e.g. related_parties may still contain
  // a person no longer actually claimed as a dependent (aged out, etc.)
  // while tax_situation_indicators.is_dependents already correctly says
  // No; unlike gambling income, this flag is the more reliable of the two
  // signals here, so the exception is scoped to just this opt-in rather
  // than changing the default for every list screen.
  if (itemsDecl.gateOnCondition && itemsDecl.condition && !evalCondition(itemsDecl.condition, ctx)) {
    return [];
  }
  if (itemsDecl.source === "profile") return getByPath(ctx.profile, itemsDecl.path) ?? [];
  if (itemsDecl.source === "item") return getByPath(ctx.item, itemsDecl.path) ?? [];
  if (itemsDecl.source === "computed") return resolveDerive(itemsDecl.fn, ctx, itemsDecl.args) ?? [];
  throw new Error(`resolveItems: unknown items source "${itemsDecl.source}"`);
}

// Cross-checks itemsDecl.condition (e.g. income_generated.is_gambling_
// income) against the array it's paired with, purely as a payload
// data-quality signal — returns a warning string on mismatch, or null.
// Never used to suppress real data (see resolveItems above).
export function checkItemsCondition(itemsDecl, items, ctx) {
  if (!itemsDecl?.condition) return null;
  const flagSaysYes = evalCondition(itemsDecl.condition, ctx);
  const hasItems = items.length > 0;
  if (flagSaysYes === hasItems) return null;
  return flagSaysYes
    ? `payload flag says this section applies but its array (${itemsDecl.path ?? itemsDecl.fn}) is empty`
    : `payload flag says this section does NOT apply but its array (${itemsDecl.path ?? itemsDecl.fn}) has ${items.length} item(s) — entering them anyway`;
}

// --- AZ / state "selection" tile helpers ---
// For screens like "Arizona Subtractions from Income Selection": each visible
// checkbox label is keyword-matched against the April profile. No match →
// leave unchecked and Continue (do not enter that addition/subtraction).

const LABEL_STOPWORDS = new Set([
  "a", "an", "and", "any", "certain", "during", "for", "from", "of", "on", "or",
  "other", "plan", "plans", "received", "related", "the", "to", "with", "open",
  "faq", "window", "addition", "additions", "contribution", "contributions",
  "account", "amount", "s",
]);

export function keywordsFromLabel(label) {
  if (!label) return [];
  return String(label)
    .replace(/Open FAQ window/gi, " ")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !LABEL_STOPWORDS.has(w) && (w.length >= 4 || /^\d{3,}$/.test(w)));
}

function aprilSearchCorpus(profile) {
  const keys = [];
  const strings = [];
  const walk = (node) => {
    if (node == null) return;
    if (typeof node === "string") {
      strings.push(node.toLowerCase());
      return;
    }
    if (typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    for (const [key, value] of Object.entries(node)) {
      keys.push(key.toLowerCase());
      keys.push(key.toLowerCase().replace(/_/g, " "));
      walk(value);
    }
  };
  walk(profile);
  return { keyText: keys.join("\n"), valueText: strings.join("\n") };
}

// Conservative: need ≥2 keyword hits in April keys. A single hit is too
// noisy (e.g. "nonqualified" ↔ W-2 nonqualified_plans, "credits" ↔ any
// *credit* flag). Numeric tokens (e.g. 529) only match as key segments so
// wages like 52979.38 do not count.
export function labelMatchesAprilPayload(label, profile) {
  const words = keywordsFromLabel(label);
  if (words.length === 0) return false;
  const { keyText, valueText } = aprilSearchCorpus(profile);
  const keyHits = words.filter((w) => {
    if (/^\d+$/.test(w)) return new RegExp(`(?:^|[\\s_])${w}(?:[\\s_]|$)`).test(keyText);
    return keyText.includes(w);
  });
  if (keyHits.length >= 2) return true;
  const phrase = words.join(" ");
  if (words.length >= 2 && valueText.includes(phrase)) return true;
  return false;
}

