// Shared helpers used by both engine.js and resolvers.js. Split out to
// avoid a circular import between those two (engine.js calls named
// resolvers, resolvers.js needs getByPath).

export function getByPath(obj, path) {
  if (!path) return undefined;
  return path.split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

// Renders a subRepeats idTemplate like "emp_use_c{i1}" for row index `i`
// (0-based). {i} is the raw 0-based index, {i1} is 1-based.
export function renderIdTemplate(template, i) {
  return template.replace(/\{i1\}/g, String(i + 1)).replace(/\{i\}/g, String(i));
}

// April dot-paths in mapping/fields.json come in two shapes: absolute
// (household.*, primary.*, ...) for root-scoped fields, and relative
// (e.g. w2_info.wages) for fields inside a loop item — resolved against
// ctx.item, not ctx.profile (see resolveValue in engine-support.js). To
// compare payload leaves against both shapes without re-deriving which
// screen/loop each payload leaf "belongs" to, array items are walked with
// their path PREFIX RESET at each array boundary, same as a loop item's
// own fields are referenced relative to itself. This is a heuristic: two
// different array types that happen to share a leaf key name (e.g.
// "amount") collapse into the same coverage bucket. Good enough for a
// human-review gap report; not a precise per-array accounting.
const SKIP_TOP_LEVEL_SECTIONS = new Set(["shoebox", "pro", "ofx", "consulting"]);

// Payload sub-trees that are never entered on FTUSA (identity/consent/
// e-file metadata with no on-screen equivalent) — reported as "unmapped"
// noise otherwise. Matched as a contiguous segment run anywhere in a leaf's
// dot-path (so "application_person_metadata" also skips
// "spouse.application_person_metadata.*", not just a bare top-level key).
export const SKIP_PATH_SEGMENT_RUNS = [
  ["basic_info", "drivers_license_or_state_id"],
  ["basic_info", "pin"],
  ["application_person_metadata"],
];

export function pathHasSkippedSegmentRun(path) {
  const segments = path.split(".");
  return SKIP_PATH_SEGMENT_RUNS.some((run) => {
    for (let start = 0; start <= segments.length - run.length; start++) {
      if (run.every((seg, i) => segments[start + i] === seg)) return true;
    }
    return false;
  });
}

// Flattens a payload profile object into the set of "leaf" dot-paths it
// contains (skipping empty/null values and the noise sub-trees above).
// `out` is mutated in place (a Set) so callers can pass an existing one.
export function collectPayloadLeaves(node, prefix, out, topLevel = false) {
  if (node == null) return;
  if (Array.isArray(node)) {
    for (const item of node) collectPayloadLeaves(item, "", out);
    return;
  }
  if (typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (topLevel && SKIP_TOP_LEVEL_SECTIONS.has(key)) continue;
      collectPayloadLeaves(value, prefix ? `${prefix}.${key}` : key, out);
    }
    return;
  }
  if (node === "" || node === undefined || prefix === "") return;
  if (pathHasSkippedSegmentRun(prefix)) return;
  out.add(prefix);
}

// resolve fields with the same id for different states / screens
export function resolveSharedFields(fieldsMapping) {
  const shared = fieldsMapping._sharedFields ?? {};
  for (const variants of Object.values(fieldsMapping)) {
    if (!Array.isArray(variants)) continue;
    for (const variant of variants) {
      if (typeof variant.fields !== "string") continue;
      const name = variant.fields.replace(/^\$sharedFields\./, "");
      if (!shared[name]) throw new Error(`resolveSharedFields: no _sharedFields entry named "${name}"`);
      variant.fields = shared[name];
    }
  }
  return fieldsMapping;
}

// Earlier run's JSON at the same path, or null. Reruns on one run dir OR their
// results together instead of the latest run replacing the earlier ones.
export async function readPriorRun(file, payloadPath) {
  try {
    const { readFile } = await import("node:fs/promises");
    const { resolve } = await import("node:path");
    const prior = JSON.parse(await readFile(file, "utf8"));
    return resolve(prior.payloadPath ?? "") === resolve(payloadPath) ? prior : null;
  } catch {
    return null;
  }
}

// A leaf stays unmapped only if no run mapped it.
export function intersectSorted(a, b) {
  const keep = new Set(b);
  return a.filter((x) => keep.has(x)).sort();
}

export function unionBy(a, b, key) {
  const out = new Map();
  for (const x of [...a, ...b]) out.set(key(x), x);
  return [...out.values()];
}
