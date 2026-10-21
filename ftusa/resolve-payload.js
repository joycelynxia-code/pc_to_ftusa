// Offline preview: resolves a specific April payload against
// mapping/fields.json WITHOUT touching a live FTUSA session, and writes
// out exactly what fill.js would type/click for every field it knows how
// to answer — plus which required fields would come up empty and which
// screens have known gaps in mapping/unconfirmed.json. Uses the exact same
// resolution logic (mapping/engine-support.js) as the live engine, so
// nothing shown here can drift from what a real run would actually do.
//
// This can't fully replace live verification: it has no DOM, so it can't
// discover a field FTUSA shows that isn't already in mapping/fields.json
// (that's still only found live, via engine.js's own unmapped-fields.json/
// unconfirmed.json tracking) or resolve the handful of same-title screens
// whose real variant depends on live conditional rendering rather than
// payload data alone (see the `_note` on such variants below and in
// mapping/fields.json). It's a pre-flight review of what WOULD be
// entered, not a guarantee of what a live run will encounter.
//
// Usage:
//   node mapping/resolve-payload.js <path-to-payload.json-or-txt> [out.json]
// Defaults to writing "<payload-basename>.resolved.json" alongside the input.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getByPath, resolveSharedFields, collectPayloadLeaves, readPriorRun, intersectSorted } from "./util.js";
import { resolveTransform } from "./resolvers.js";
import { resolveValue, resolveItems, evalCondition, checkItemsCondition, resolveSubRepeatRows } from "./engine-support.js";
import fieldsMappingRaw from "./fields.json" with { type: "json" };
import { isPcPayload, bindPcSource, normalizePcProfile } from "../mapping/pc-source.js";

const aprilFieldsMapping = resolveSharedFields(structuredClone(fieldsMappingRaw));
const pcFieldsMapping = resolveSharedFields(bindPcSource(fieldsMappingRaw));
let fieldsMapping = aprilFieldsMapping;

function fixSmartQuotes(text) {
  return text.replace(/[""]/g, '"').replace(/['']/g, "'");
}

function pickVariant(title, ctx, { requireItems = false } = {}) {
  let variants = (fieldsMapping[title] ?? []).filter((v) => !v._comment);
  if (requireItems) variants = variants.filter((v) => v.items);
  const withCondition = variants.filter((v) => v.condition);
  const matching = withCondition.find((v) => evalCondition(v.condition, ctx));
  if (matching) return matching;
  if (withCondition.length > 0 && !matching) return null; // every conditioned variant said "not this one"
  return variants.find((v) => !v.condition) ?? variants[0] ?? null;
}

// Resolves one screen's own `fields` (not its loop/items) into concrete
// values, flagging required-but-missing and enumMap misses along the way.
function resolveScreenFields(title, screenDef, ctx) {
  const resolved = [];
  const warnings = [];
  (screenDef?.fields ?? []).forEach((field, fieldIndex) => {
    if (!field.ftusa) return; // documentation-only entry
    const value = resolveValue(field, ctx);
    if (field.required && (value === null || value === undefined)) {
      warnings.push(`required field with no value (${field.april ?? field.derivedFrom?.fn ?? "constant"})`);
    }
    let resolvedTo = value;
    if (field.ftusa.kind === "select" || field.ftusa.kind === "radio-enum") {
      resolvedTo = field.enumMap ? field.enumMap[value] : value;
      // radio-enum deliberately leaves some source values unmapped (the
      // matching FTUSA default already applies, see e.g. is_temp_tp_dep in
      // mapping/fields.json) — engine.js itself only warns for `select`,
      // which FTUSA requires an explicit option for. Only flag a radio-enum
      // miss when the field is `required`, matching engine.js's own rule.
      const isRealMiss = value != null && field.enumMap && !(String(value) in field.enumMap);
      if (isRealMiss && (field.ftusa.kind === "select" || field.required)) {
        warnings.push(`value "${value}" has no enumMap entry for #${field.ftusa.id ?? "(radio group)"}`);
      }
    }
    resolved.push({
      // `fieldIndex` is this field's position in mapping/fields.json's
      // `fields[]` array for this screen — the stable key an override file
      // (see runFlow's optional overrides param) matches against, since
      // `id` alone isn't unique for radio-enum ("(radio group)") and can't
      // disambiguate two such fields on the same screen.
      fieldIndex,
      id: field.ftusa.id ?? (field.ftusa.kind === "radio-bool" ? `${field.ftusa.trueId}/${field.ftusa.falseId}` : "(radio group)"),
      kind: field.ftusa.kind,
      april: field.april ?? null,
      value,
      resolvedTo,
    });
  });
  return { resolved, warnings };
}

function resolveSubRepeats(screenDef, ctx) {
  const rows = [];
  for (const [name, repeat] of Object.entries(screenDef?.subRepeats ?? {})) {
    const arr = resolveSubRepeatRows(repeat, ctx);
    arr.forEach((row, i) => {
      const values = {};
      for (const field of repeat.fields) {
        let value = getByPath(row, field.april);
        if (field.transform) value = resolveTransform(field.transform, value);
        values[field.april] = value;
      }
      rows.push({ subRepeat: name, index: i, values });
    });
  }
  return rows;
}

function resolveListSection(listTitle, ctx, report) {
  const listDef = pickVariant(listTitle, ctx, { requireItems: true });
  if (!listDef) {
    report.push({ screen: listTitle, note: "no applicable variant for this payload" });
    return;
  }
  const items = resolveItems(listDef.items, ctx);
  if (items === null) {
    report.push({ screen: listTitle, note: "no `items` declared" });
    return;
  }
  const mismatch = checkItemsCondition(listDef.items, items, ctx);
  if (items.length === 0) {
    report.push({ screen: listTitle, note: "no items in this filer's payload — the live engine clicks past this with no items to add (declared doneButton, or an auto-detected \"Continue\"-style button)", warnings: mismatch ? [mismatch] : undefined });
    return;
  }
  if (mismatch) report.push({ screen: listTitle, note: "payload flag/array mismatch", warnings: [mismatch] });
  items.forEach((item, i) => {
    const itemCtx = { ...ctx, item };
    const label = `${listTitle} item ${i + 1}/${items.length}`;
    if (listDef.entryScreen) {
      resolveOneScreen(listDef.entryScreen, itemCtx, label, report);
    } else if (listDef.entryScreens) {
      for (const t of listDef.entryScreens) resolveOneScreen(t, itemCtx, label, report);
    }
    // Documentation-only metadata (the live engine discovers these
    // generically from whatever title actually appears; it never reads
    // `possibleFollowUps`) — lets the preview also show follow-up screens
    // like Tips and Overtime / SDI-SUI so they can be reviewed without a
    // live session. Not every one of these will actually appear for every
    // item; each is just resolved as if it did, for review.
    for (const t of [...(listDef.possibleFollowUps ?? []), ...followUpsOf(listTitle, listDef)]) {
      resolveOneScreen(t, itemCtx, `${label} (possible follow-up)`, report);
    }
  });
}

// Screens tied to this list (the K-1 entry flows) besides its own entry screen(s): they declare
// `followUpUntil` this list, or scope their item to the list's computed items.
function followUpsOf(listTitle, listDef) {
  const entry = new Set([listDef.entryScreen, ...(listDef.entryScreens ?? []), ...(listDef.possibleFollowUps ?? [])]);
  const itemsFn = listDef.items?.fn;
  return Object.entries(fieldsMapping)
    .filter(([t, variants]) => !entry.has(t) && Array.isArray(variants) &&
      variants.some((v) => v.followUpUntil === listTitle || (itemsFn && v.itemScope?.fn === itemsFn)))
    .map(([t]) => t);
}

function resolveOneScreen(title, ctx, label, report) {
  const screenDef = pickVariant(title, ctx);
  if (!screenDef) {
    report.push({ screen: title, label, note: "no applicable variant for this payload (condition not met)" });
    return;
  }
  if (screenDef.kind === "manual" || screenDef.kind === "filler") {
    report.push({ screen: title, label, note: screenDef.kind === "manual" ? "manual by design" : "filler (no fields)" });
    return;
  }
  const { resolved, warnings } = resolveScreenFields(title, screenDef, ctx);
  const subRepeats = resolveSubRepeats(screenDef, ctx);
  report.push({
    screen: title,
    label,
    status: screenDef.status,
    fields: resolved,
    subRepeats: subRepeats.length ? subRepeats : undefined,
    warnings: warnings.length ? warnings : undefined,
  });
}

function buildCoverage(profile, payloadPath, report) {
  const payloadLeaves = new Set();
  collectPayloadLeaves(profile, "", payloadLeaves, true);

  const referencedAprilPaths = new Set();
  for (const entry of report) {
    for (const field of entry.fields ?? []) {
      if (field.april) referencedAprilPaths.add(field.april);
    }
  }

  const unmappedAprilFields = [...payloadLeaves].filter((p) => !referencedAprilPaths.has(p)).sort();
  const unmappedPercent = payloadLeaves.size === 0 ? 0 : unmappedAprilFields.length / payloadLeaves.size;
  const stubScreensVisited = [...new Set(report.filter((e) => e.status === "stub").map((e) => e.screen))].sort();

  return {
    generatedAt: new Date().toISOString(),
    payloadPath: path.resolve(payloadPath),
    totalPayloadLeaves: payloadLeaves.size,
    unmappedCount: unmappedAprilFields.length,
    unmappedPercent,
    unmappedAprilFields,
    stubScreensVisited,
  };
}

function walkKnownScreens(profile, report, runDir = null) {
  const rootCtx = { profile, item: profile, runDir };

  resolveOneScreen("Taxpayer Information", rootCtx, undefined, report);
  resolveOneScreen("Filing Status", rootCtx, undefined, report);
  resolveOneScreen("Spouse Information", rootCtx, undefined, report);
  resolveOneScreen("Confirm Spouse Information", rootCtx, undefined, report);
  resolveOneScreen("Cryptocurrency", rootCtx, undefined, report);
  resolveOneScreen("Standard or Itemized Deductions", rootCtx, undefined, report);
  resolveOneScreen("Deductions Summary", rootCtx, undefined, report);
  resolveOneScreen("Marketplace Health Insurance (Form 1095-A)", rootCtx, undefined, report);
  resolveListSection("Your Marketplace Statement (Form 1095-A)", rootCtx, report);
  resolveOneScreen("Marketplace Statement Information (Form 1095-A)", rootCtx, undefined, report);
  resolveOneScreen("Health Care Information", rootCtx, undefined, report);
  resolveOneScreen("IRA Contributions", rootCtx, undefined, report);
  resolveOneScreen("IRA Contribution Amounts", rootCtx, undefined, report);
  resolveOneScreen("2025 IRA Withdrawal Information", rootCtx, undefined, report);
  resolveOneScreen("IRA Basis and Value", rootCtx, undefined, report);
  resolveOneScreen("Dependent Care Carryover and Forfeiture", rootCtx, undefined, report);
  resolveOneScreen("MA Family Information", rootCtx, undefined, report);
  resolveOneScreen("MA Taxpayer Health Insurance", rootCtx, undefined, report);
  resolveOneScreen("MA Spouse Health Insurance", rootCtx, undefined, report);
  resolveListSection("MA Taxpayer Private Insurance", rootCtx, report);
  resolveListSection("MA Spouse Private Insurance", rootCtx, report);
  resolveOneScreen("MA Income", rootCtx, undefined, report);
  resolveOneScreen("MA Rental Deduction", rootCtx, undefined, report);
  resolveOneScreen("MA Deductions", rootCtx, undefined, report);
  resolveOneScreen("Your Income", rootCtx, undefined, report);
  resolveListSection("Your Business Income (Schedule C)", rootCtx, report);
  resolveListSection("Your Partnership or LLC Income (Schedule K-1)", rootCtx, report);
  resolveListSection("Your S Corporation Income (Schedule K-1)", rootCtx, report);
  resolveOneScreen("College Tuition Expenses (Form 1098-T)", rootCtx, undefined, report);
  resolveOneScreen("Student Loan Interest (Form 1098-E)", rootCtx, undefined, report);
  resolveOneScreen("Earned Income Credit Questions", rootCtx, undefined, report);
  resolveOneScreen("Child Care Expenses", rootCtx, undefined, report);
  resolveOneScreen("Retirement Savings Credit", rootCtx, undefined, report);
  resolveOneScreen("Refund Maximizer", rootCtx, undefined, report);
  resolveOneScreen("Resident State", rootCtx, undefined, report);
  resolveOneScreen("Employment State", rootCtx, undefined, report);
  resolveOneScreen("Full-Year Resident", rootCtx, undefined, report);
  resolveOneScreen("CA Tax Return Information", rootCtx, undefined, report);
  resolveOneScreen("CA County", rootCtx, undefined, report);
  resolveOneScreen("CA Special Situations", rootCtx, undefined, report);
  resolveOneScreen("CA Common Tax Law Differences", rootCtx, undefined, report);
  resolveOneScreen("CA Uncommon Tax Law Differences", rootCtx, undefined, report);
  resolveOneScreen("CA Itemized Deductions", rootCtx, undefined, report);
  resolveOneScreen("CA Family & Dependent Credits", rootCtx, undefined, report);
  resolveOneScreen("CA Renter's Credit", rootCtx, undefined, report);
  resolveOneScreen("CA Earned Income Credit Information", rootCtx, undefined, report);
  resolveOneScreen("CA Health Insurance Coverage", rootCtx, undefined, report);
  resolveOneScreen("CA Marketplace Health Insurance (Form 3895)", rootCtx, undefined, report);
  resolveOneScreen("CA Info to Print", rootCtx, undefined, report);
  resolveOneScreen("More State Returns", rootCtx, undefined, report);
  resolveOneScreen("Welcome! We're so glad you're here", rootCtx, undefined, report);
  resolveOneScreen("Welcome!", rootCtx, undefined, report);
  resolveOneScreen("Let's double-check your info", rootCtx, undefined, report);

  resolveListSection("Your Dependents and Qualifying Children", rootCtx, report);
  resolveListSection("Your Wages (Form W-2)", rootCtx, report);

  // Investments: nested (visit -> entryChain -> kind-specific entry screen(s))
  {
    const invListDef = pickVariant("Your Investment and Savings Accounts", rootCtx, { requireItems: true });
    const visits = resolveItems(invListDef.items, rootCtx);
    if (visits.length === 0) {
      report.push({ screen: "Your Investment and Savings Accounts", note: "no investment income for this filer — the live engine clicks past this with no items to add" });
    } else {
      visits.forEach((visit, i) => {
        const visitCtx = { ...rootCtx, item: visit };
        const label = `Investment visit ${i + 1}/${visits.length}: ${visit.issuer?.name ?? "unknown issuer"} (${visit.kind})`;
        for (const t of invListDef.entryChain) resolveOneScreen(t, visitCtx, label, report);
        const kindScreens = invListDef.kindEntryScreens[visit.kind];
        if (Array.isArray(kindScreens)) {
          // stockSales: ["Type of Stock or Investment Sale", "Your Stocks or Investments Sold"]
          resolveOneScreen(kindScreens[0], visitCtx, label, report);
          resolveListSection(kindScreens[1], visitCtx, report);
        } else {
          // interest/dividends: entry screen itself declares items: {source:"item", path:"items"}
          const entryDef = pickVariant(kindScreens, visitCtx);
          const items = resolveItems(entryDef.items, visitCtx);
          items.forEach((item, k) => resolveOneScreen(kindScreens, { ...visitCtx, item }, `${label} item ${k + 1}/${items.length}`, report));
        }
      });
    }
  }

  resolveListSection("Your Retirement Income (Form 1099-R)", rootCtx, report);
  resolveListSection("Your Gambling Income (Form W-2G)", rootCtx, report);
}

/** Resolve payload against fields.json; write resolved.json + coverage.json. */
export async function writeResolvedPreview(payloadPath, { resolvedOut, coverageOut } = {}) {
  const raw = await readFile(payloadPath, "utf8");
  const data = JSON.parse(fixSmartQuotes(raw));
  const profile = isPcPayload(data) ? normalizePcProfile(data.profile) : data.profile;
  fieldsMapping = isPcPayload(data) ? pcFieldsMapping : aprilFieldsMapping;
  const report = [];
  walkKnownScreens(profile, report, path.dirname(path.resolve(payloadPath)));

  const outPath =
    resolvedOut ??
    path.join(path.dirname(payloadPath), `${path.basename(payloadPath).replace(/\.[^.]+$/, "")}.resolved.json`);
  await writeFile(outPath, JSON.stringify(report, null, 2));

  const warningCount = report.reduce((n, e) => n + (e.warnings?.length ?? 0), 0);
  console.log(`Resolved ${report.length} screen visit(s) → ${outPath}`);
  if (warningCount > 0) console.log(`${warningCount} warning(s) (required-but-empty / unmapped enum value) — see "warnings" in the output.`);

  const coverage = buildCoverage(profile, payloadPath, report);
  let pendingProposals;
  try {
    const proposedRaw = JSON.parse(await readFile(new URL("./proposed.json", import.meta.url), "utf8"));
    const samePayload = path.resolve(proposedRaw.payloadPath ?? "") === path.resolve(payloadPath);
    if (samePayload) {
      pendingProposals = {};
      for (const p of proposedRaw.proposals ?? []) {
        (pendingProposals[p.class] ??= []).push(p);
      }
    }
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  coverage.pendingProposals = pendingProposals;

  const coveragePath =
    coverageOut ??
    path.join(path.dirname(payloadPath), `${path.basename(payloadPath).replace(/\.[^.]+$/, "")}.coverage.json`);
  const prior = await readPriorRun(coveragePath, payloadPath);
  if (prior) {
    coverage.unmappedAprilFields = intersectSorted(coverage.unmappedAprilFields, prior.unmappedAprilFields ?? []);
    coverage.unmappedCount = coverage.unmappedAprilFields.length;
    coverage.unmappedPercent = coverage.totalPayloadLeaves ? coverage.unmappedCount / coverage.totalPayloadLeaves : 0;
    coverage.stubScreensVisited = [...new Set([...coverage.stubScreensVisited, ...(prior.stubScreensVisited ?? [])])].sort();
    coverage.runs = [...(prior.runs ?? [prior.generatedAt]), coverage.generatedAt];
  }
  await writeFile(coveragePath, JSON.stringify(coverage, null, 2));
  console.log(
    `Coverage: ${coverage.unmappedAprilFields.length}/${coverage.totalPayloadLeaves} payload field(s) unmapped (${(coverage.unmappedPercent * 100).toFixed(1)}%), ${coverage.stubScreensVisited.length} stub screen(s) visited → ${coveragePath}`
  );
  if (!pendingProposals) {
    console.log(`(mapping/proposed.json not found or is for a different payload — run mapping/suggest-mapping.js against this payload for a side-by-side review.)`);
  }

  return { report, coverage, resolvedPath: outPath, coveragePath };
}

const isCli =
  process.argv[1] &&
  (await import("node:url")).pathToFileURL(process.argv[1]).href === import.meta.url;
if (isCli) {
  const payloadPath = process.argv[2];
  if (!payloadPath) throw new Error("Usage: node mapping/resolve-payload.js <path-to-payload.json-or-txt> [out.json]");
  const resolvedOut = process.argv[3];
  await writeResolvedPreview(payloadPath, { resolvedOut });
}
