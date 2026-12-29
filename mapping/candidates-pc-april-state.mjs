#!/usr/bin/env node
// Candidate PC→April matches for one state's April paths, looser than match-pc-april.js, for hand
// review. Writes them to pc-april-matches-review.json (source "state-candidates"); walk them with
//   npm run approve -- --state ny
//
//   node mapping/candidates-pc-april-state.mjs --state ny [--min 0.5] [--dry-run]

import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FTUSA_FIELDS = join(resolve(process.env.FTUSA_DIR ?? join(HERE, "..", "..", "ftusa_automation")), "mapping", "fields.json");
const REVIEW = join(HERE, "pc-april-matches-review.json");
const SOURCE = "state-candidates";

const STATE_NAMES = {
  al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california", co: "colorado", ct: "connecticut",
  de: "delaware", dc: "district_of_columbia", fl: "florida", ga: "georgia", hi: "hawaii", id: "idaho", il: "illinois",
  in: "indiana", ia: "iowa", ks: "kansas", ky: "kentucky", la: "louisiana", me: "maine", md: "maryland",
  ma: "massachusetts", mi: "michigan", mn: "minnesota", ms: "mississippi", mo: "missouri", mt: "montana",
  ne: "nebraska", nv: "nevada", nh: "new_hampshire", nj: "new_jersey", nm: "new_mexico", ny: "new_york",
  nc: "north_carolina", nd: "north_dakota", oh: "ohio", ok: "oklahoma", or: "oregon", pa: "pennsylvania",
  ri: "rhode_island", sc: "south_carolina", sd: "south_dakota", tn: "tennessee", tx: "texas", ut: "utah",
  vt: "vermont", va: "virginia", wa: "washington", wv: "west_virginia", wi: "wisconsin", wy: "wyoming",
};

const STOP = new Set(
  "a an the of and or to for from on in by at as is was be this that these your you any all if it its with per enter amount amounts did do does have has had what how which who were are state 2025 2024 yes no".split(" ")
);
const GENERIC = /^(amount|city|state|zip|zip code|name|address|street address|date|yes|no|county|code|telephone|phone|email)$/;

const tokens = (s) => String(s ?? "").toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w));
const norm = (s) => tokens(s).join(" ");

const loadJson = async (p, fallback) => {
  try {
    return JSON.parse(await readFile(p, "utf8"));
  } catch (err) {
    if (fallback !== undefined && err.code === "ENOENT") return fallback;
    throw err;
  }
};

function pcRowsForState(dict, st) {
  const clientPrefix = `client.${STATE_NAMES[st] ?? st}`;
  return dict.fields.filter((r) => {
    if (r.unlabeled || !r.label) return false;
    if (r.form === "client") return r.key.startsWith(clientPrefix) || r.dumpId.startsWith(`${st.toUpperCase()}-`);
    if (st === "ma" && r.form === "ma_hc") return true;
    return r.form.startsWith(`${st}_`);
  });
}

// Share of the April label's words found in the PC label/section, nudged by the reverse share so
// short PC labels that cover a long April question don't win on a single shared word.
function score(aprilTok, pcTok) {
  if (!aprilTok.length || !pcTok.length) return 0;
  const pcSet = new Set(pcTok);
  const aSet = new Set(aprilTok);
  const fwd = aprilTok.filter((t) => pcSet.has(t)).length / aprilTok.length;
  const back = pcTok.filter((t) => aSet.has(t)).length / pcTok.length;
  return 0.7 * fwd + 0.3 * back;
}

// April path → FTUSA fields that read it (directly or inside a resolver's args).
function ftusaReaders(fields) {
  const out = new Map();
  for (const [title, variants] of Object.entries(fields)) {
    if (!Array.isArray(variants)) continue;
    for (const v of variants) {
      const all = [...(v.fields ?? []), ...Object.values(v.subRepeats ?? {}).flatMap((r) => r.fields ?? [])];
      for (const f of all) {
        const text = JSON.stringify([f.april, f.derivedFrom, f.fallbackDerivedFrom]);
        for (const m of text.matchAll(/"((?:primary|spouse|household)\.[^"]*state_[a-z]{2}[^"]*)"/g)) {
          const list = out.get(m[1]) ?? [];
          list.push(`${title} #${f.ftusa?.id ?? f.ftusa?.trueId ?? f.ftusa?.idPattern ?? "?"}`);
          out.set(m[1], list);
        }
      }
    }
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (name) => argv.find((a, i) => argv[i - 1] === name) ?? argv.find((a) => a.startsWith(`${name}=`))?.split("=")[1];
  const st = String(arg("--state") ?? "").toLowerCase();
  if (!/^[a-z]{2}$/.test(st)) throw new Error("Usage: candidates-pc-april-state.mjs --state ny [--min 0.5] [--dry-run]");
  const min = Number(arg("--min") ?? 0.5);
  const dryRun = argv.includes("--dry-run");

  const [dict, schema, approved, rejected, rulesDoc, extraDoc, review, fields] = await Promise.all([
    loadJson(join(HERE, "pc-federal-dictionary.json")),
    loadJson(join(HERE, "..", "april-diy-filer-profile-fields-2025.json")),
    loadJson(join(HERE, "pc-april-matches.json"), { matches: {} }),
    loadJson(join(HERE, "pc-april-matches-rejected.json"), { matches: {} }),
    loadJson(join(HERE, "pc-to-april.json"), { rules: [] }),
    loadJson(join(HERE, "pc-to-april-extra.json"), { rules: [] }),
    loadJson(REVIEW, { matches: {} }),
    loadJson(FTUSA_FIELDS, {}),
  ]);
  const ruled = new Set([...rulesDoc.rules, ...extraDoc.rules].map((r) => r.april));
  const pcRows = pcRowsForState(dict, st).map((row) => ({ row, tok: tokens(`${row.label} ${row.section ?? ""}`), labelTok: tokens(row.label) }));
  const readers = ftusaReaders(fields);
  const statePath = new RegExp(`\\.state_${st}(?:\\.|\\[|$)`);

  let listSkipped = 0;
  let considered = 0;
  const candidates = [];
  for (const field of schema.fields ?? []) {
    for (const full of field.writes_to_profile ?? []) {
      const path = full.replace(/^profile\./, "");
      if (!statePath.test(path)) continue;
      if (/form_staging_data\./.test(path)) continue;
      if (path.includes("[*]")) {
        listSkipped++;
        continue;
      }
      if (approved.matches[full] || rejected.matches[full] || ruled.has(path)) continue;
      const label = String(field.label ?? "").replace(/\$\{[^}]*\}\$?/g, " ");
      if (!norm(label) || GENERIC.test(norm(label))) continue;
      considered++;
      const spouse = /^spouse\./.test(path);
      const pool = pcRows.filter(({ row }) => (spouse ? /spouse/i.test(`${row.key} ${row.column ?? ""}`) : !/__spouse$|spouse_information/i.test(row.key)));
      const aTok = tokens(`${label} ${field.data_key ?? ""}`);
      const topic = new Set(tokens(`${field.section_name ?? ""} ${field.screen_name ?? ""}`));
      const ranked = pool
        .map((c) => {
          let s = score(aTok, c.labelTok.length ? c.labelTok : c.tok);
          if (norm(c.row.label) === norm(label)) s = 1;
          // Section/screen words break ties between same-labelled PC rows.
          s += 0.05 * c.tok.filter((t) => topic.has(t)).length;
          return { ...c, s: Math.min(1, s) };
        })
        .sort((a, b) => b.s - a.s);
      const best = ranked[0];
      if (!best || best.s < min) continue;
      // A Yes/No April question fed by a PC amount or checkbox needs a bool transform.
      const transform = field.question_type === "YES_NO"
        ? (best.row.type === "checkbox" ? "checkboxToBool" : best.row.type === "text" ? "positiveAmountToBool" : undefined)
        : undefined;
      candidates.push({
        path: full,
        row: {
          form: best.row.form,
          dumpId: best.row.dumpId,
          pcKey: best.row.key,
          ...(transform ? { transform } : {}),
          confidence: "medium",
          source: SOURCE,
          score: Number(best.s.toFixed(2)),
          evidence: {
            april: label.trim(),
            aprilScreen: [field.section_name, field.screen_name].filter(Boolean).join(" > "),
            aprilType: field.question_type,
            pc: best.row.label,
            pcSection: [best.row.formTitle, best.row.section].filter(Boolean).join(" > "),
            pcType: best.row.type,
            path: full,
            data_key: field.data_key,
            ftusa: readers.get(path) ?? [],
          },
          alternatives: ranked.slice(1, 4).filter((c) => c.s >= min * 0.8).map((c) => ({
            form: c.row.form,
            dumpId: c.row.dumpId,
            pcKey: c.row.key,
            score: Number(c.s.toFixed(2)),
            pc: c.row.label,
            pcSection: [c.row.formTitle, c.row.section].filter(Boolean).join(" > "),
          })),
        },
      });
    }
  }
  candidates.sort((a, b) => b.row.score - a.row.score);

  const kept = Object.fromEntries(Object.entries(review.matches ?? {}).filter(([p, v]) => !(v.source === SOURCE && statePath.test(p))));
  for (const c of candidates) kept[c.path] = c.row;
  review.matches = kept;
  review._meta = { ...(review._meta ?? {}), generatedAt: new Date().toISOString(), count: Object.keys(kept).length };

  console.log(`${st.toUpperCase()}: ${pcRows.length} PC rows, ${considered} open April paths (${listSkipped} list paths skipped), ${candidates.length} candidates ≥ ${min}`);
  console.log(`  ${candidates.filter((c) => c.row.evidence.ftusa.length).length} of them are already read by FTUSA fields.json`);
  if (!dryRun) await writeFile(REVIEW, `${JSON.stringify(review, null, 2)}\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
