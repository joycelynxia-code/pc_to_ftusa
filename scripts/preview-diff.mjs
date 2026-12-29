#!/usr/bin/env node
// Record or compare field-id → value previews, resolved with stock ftusa_automation.
// --from-convert compares a PC run's convert() output against its stored preview-baseline.json.
//
//   node scripts/preview-diff.mjs --record-april
//   node scripts/preview-diff.mjs --compare-april
//   node scripts/preview-diff.mjs --from-convert [runId]

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const FTUSA_DIR = path.resolve(process.env.FTUSA_DIR ?? path.join(ROOT, "../ftusa_automation"));
const APRIL_BASELINE_DIR = path.join(ROOT, "baselines", "april");

function compactReport(report) {
  const fields = {};
  for (const entry of report) {
    const loc = [entry.screen ?? "", entry.label ?? ""].join("|");
    for (const f of entry.fields ?? []) {
      fields[`${loc}|${f.fieldIndex}|${f.id}`] = f.resolvedTo ?? f.value ?? null;
    }
    for (const row of entry.subRepeats ?? []) {
      for (const [k, v] of Object.entries(row.values ?? {})) {
        fields[`${loc}|sub:${row.subRepeat}:${row.index}|${k}`] = v ?? null;
      }
    }
    if (entry.note && !entry.fields) fields[`${loc}|note`] = entry.note;
  }
  return fields;
}

export function diffFields(before, after) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const added = [];
  const removed = [];
  const changed = [];
  for (const key of [...keys].sort()) {
    const a = before[key];
    const b = after[key];
    const same = JSON.stringify(a) === JSON.stringify(b);
    if (a === undefined) added.push({ key, after: b });
    else if (b === undefined) removed.push({ key, before: a });
    else if (!same) changed.push({ key, before: a, after: b });
  }
  return { added, removed, changed, equal: !added.length && !removed.length && !changed.length };
}

function printDiff(label, diff) {
  const n = diff.added.length + diff.removed.length + diff.changed.length;
  if (diff.equal) {
    console.log(`${label}: identical (${Object.keys(diff).length ? "0" : "0"} field diffs)`);
    return;
  }
  console.log(`${label}: ${diff.changed.length} changed, ${diff.added.length} added, ${diff.removed.length} removed`);
  for (const row of diff.changed.slice(0, 40)) {
    console.log(`  ~ ${row.key}\n    - ${JSON.stringify(row.before)}\n    + ${JSON.stringify(row.after)}`);
  }
  if (diff.changed.length > 40) console.log(`  … ${diff.changed.length - 40} more changed`);
  if (n && !diff.changed.length) console.log(`  (${n} add/remove only)`);
}

async function listPcRuns() {
  const runsDir = path.join(ROOT, "runs");
  const names = (await readdir(runsDir).catch(() => [])).filter((n) => !n.startsWith("."));
  const out = [];
  for (const name of names) {
    const payload = path.join(runsDir, name, "payload.json");
    if (existsSync(payload)) out.push({ id: name, payload, dir: path.join(runsDir, name) });
  }
  return out;
}

async function listAprilPayloads() {
  const dir = path.join(FTUSA_DIR, "payloads");
  const names = (await readdir(dir)).filter((n) => n.endsWith(".json") && !/\.(audit|coverage|resolved)\.json$/.test(n) && !n.includes(".audit."));
  return names.sort().map((name) => ({
    id: name.replace(/\.json$/, ""),
    payload: path.join(dir, name),
  }));
}

async function resolveApril(payloadPath) {
  const { writeResolvedPreview } = await import(path.join(FTUSA_DIR, "mapping/resolve-payload.js"));
  const tmpDir = path.join(ROOT, "baselines", ".tmp");
  await mkdir(tmpDir, { recursive: true });
  const tmp = path.join(tmpDir, `${path.basename(payloadPath, ".json")}.resolved.json`);
  const { report } = await writeResolvedPreview(payloadPath, { resolvedOut: tmp, coverageOut: path.join(tmpDir, `${path.basename(payloadPath, ".json")}.coverage.json`) });
  return compactReport(report);
}

async function recordApril() {
  await mkdir(APRIL_BASELINE_DIR, { recursive: true });
  const payloads = await listAprilPayloads();
  const index = [];
  for (const p of payloads) {
    const fields = await resolveApril(p.payload);
    const dest = path.join(APRIL_BASELINE_DIR, `${p.id}.json`);
    await writeFile(dest, `${JSON.stringify({ generatedAt: new Date().toISOString(), source: "april", id: p.id, fields }, null, 2)}\n`);
    index.push({ id: p.id, fieldCount: Object.keys(fields).length });
    console.log(`April baseline ${p.id}: ${Object.keys(fields).length} fields`);
  }
  await writeFile(path.join(APRIL_BASELINE_DIR, "index.json"), `${JSON.stringify({ generatedAt: new Date().toISOString(), payloads: index }, null, 2)}\n`);
  console.log(`April baselines: ${payloads.length} payloads → ${APRIL_BASELINE_DIR}`);
}

async function resolveConverted(run) {
  const { convert } = await import("../lib/pc-to-april/index.js");
  const data = JSON.parse(await readFile(run.payload, "utf8"));
  const profile = convert(data.profile);
  const tmp = path.join(run.dir, "april-payload.preview.json");
  await writeFile(tmp, `${JSON.stringify({ profile }, null, 2)}\n`);
  return resolveApril(tmp);
}

async function compareConverted(runId) {
  const runs = await listPcRuns();
  const selected = runId ? runs.filter((r) => r.id.startsWith(runId) || r.id === runId) : runs;
  let failed = 0;
  for (const run of selected) {
    const baselinePath = path.join(run.dir, "preview-baseline.json");
    if (!existsSync(baselinePath)) {
      console.log(`${run.id}: no preview-baseline.json`);
      failed++;
      continue;
    }
    const before = JSON.parse(await readFile(baselinePath, "utf8")).fields;
    const after = await resolveConverted(run);
    const diff = diffFields(before, after);
    printDiff(`${run.id} convert vs baseline`, diff);
    await writeFile(path.join(run.dir, "preview-diff-convert.json"), `${JSON.stringify(diff, null, 2)}\n`);
    if (!diff.equal) failed++;
  }
  return failed;
}

async function compareApril() {
  const payloads = await listAprilPayloads();
  let failed = 0;
  for (const p of payloads) {
    const baselinePath = path.join(APRIL_BASELINE_DIR, `${p.id}.json`);
    if (!existsSync(baselinePath)) {
      console.log(`${p.id}: no April baseline`);
      failed++;
      continue;
    }
    const before = JSON.parse(await readFile(baselinePath, "utf8")).fields;
    const after = await resolveApril(p.payload);
    const diff = diffFields(before, after);
    printDiff(p.id, diff);
    if (!diff.equal) failed++;
  }
  return failed;
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  const args = process.argv.slice(2);
  if (args.includes("--record-april")) await recordApril();
  else if (args.includes("--compare-april")) {
    const n = await compareApril();
    if (n) process.exitCode = 1;
  } else if (args.includes("--from-convert")) {
    const runId = args.find((a) => !a.startsWith("--"));
    const n = await compareConverted(runId);
    if (n) process.exitCode = 1;
  } else {
    console.error("Usage: preview-diff.mjs --record-april | --compare-april | --from-convert [runId]");
    process.exitCode = 1;
  }
}
