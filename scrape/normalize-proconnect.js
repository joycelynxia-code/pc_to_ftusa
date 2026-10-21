#!/usr/bin/env node
/**
 * normalize-proconnect.js
 *
 * Turns a proconnect-dump.js output file into a payload keyed by IRS form and
 * line (client.*, f1099r[], sch_c[], f8829[], ...) that ftusa_automation can
 * fill from via `pc:` sources in mapping/fields.json. Field ids -> payload
 * paths live in pc-map.json; nothing is dropped silently: any visible,
 * non-empty value that pc-map.json doesn't place lands in profile._unmapped.
 *
 * Usage:
 *   node normalize-proconnect.js output/proconnect_dump_<ts>.json [--out out.json]
 *
 * Output contains taxpayer PII, same as the dump.
 */
const fs = require('fs');
const path = require('path');

const MAP_PATH = path.join(__dirname, 'pc-map.json');
const GLOBAL_IGNORED_IDS = new Set(['QuickEntry-grid-search-box']);
const FILING_STATUS = { 1: 'SINGLE', 2: 'MFJ', 3: 'MFS', 4: 'HOH', 5: 'QSS' };

const decoders = {
  // "2 = Married filing jointly" -> "2"; ProConnect's empty select reads "Select".
  code(v) {
    if (v == null || v === '' || v === 'Select') return null;
    return String(v).split(' = ')[0].trim();
  },
  bool(v) {
    return Boolean(v);
  },
  money(v) {
    if (v == null || v === '') return null;
    const n = Number(String(v).replace(/[,$\s]/g, ''));
    return Number.isFinite(n) ? n : String(v);
  },
  amountOrPercent(v) {
    if (v == null || v === '') return null;
    return /%$/.test(String(v).trim()) ? String(v).trim() : decoders.money(v);
  },
  filingStatus(v) {
    const code = decoders.code(v);
    return code == null ? null : FILING_STATUS[code] ?? code;
  },
  owner12(v) {
    return decoders.code(v) === '2' ? 'spouse' : 'taxpayer';
  },
  spouseCheckbox(v) {
    return v ? 'spouse' : 'taxpayer';
  },
  // ProConnect's "First Name & Initial" box holds both ("Mary J").
  firstNameAndInitial(v) {
    if (v == null || v === '') return null;
    const parts = String(v).trim().split(/\s+/);
    const last = parts[parts.length - 1];
    if (parts.length > 1 && /^[A-Za-z]\.?$/.test(last)) {
      return { first_name: parts.slice(0, -1).join(' '), middle_initial: last.replace('.', '') };
    }
    return { first_name: parts.join(' ') };
  },
};

function rawValue(field) {
  if (field.type === 'checkbox' || field.type === 'radio') return Boolean(field.checked);
  if (field.tag === 'select') return field.displayValue ?? field.value;
  return field.value;
}

function isEmpty(v) {
  return v == null || v === '' || v === false || v === 'Select';
}

function decode(spec, raw) {
  if (!spec.decode) return isEmpty(raw) ? null : raw;
  const fn = decoders[spec.decode];
  if (!fn) throw new Error(`pc-map.json: unknown decode "${spec.decode}"`);
  return fn(raw);
}

function setPath(root, dotted, value) {
  const keys = dotted.split('.');
  let node = root;
  keys.forEach((key, i) => {
    const last = i === keys.length - 1;
    if (last) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        node[key] = Object.assign(node[key] ?? {}, value);
      } else {
        node[key] = value;
      }
      return;
    }
    if (node[key] == null) node[key] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    node = node[key];
  });
}

function fieldId(field) {
  return field.attributes?.id ?? '';
}

// Parent nav items re-dump whatever screen was already showing, so the same
// content can appear under several nav labels; keep the first.
function screenSignature(screen) {
  const values = screen.fields.filter((f) => f.visible).map((f) => [fieldId(f), rawValue(f)]);
  return JSON.stringify([screen.title, values]);
}

function findScreenMap(map, screen) {
  return (
    map.screens.find((m) => m.title && screen.title && screen.title.startsWith(m.title)) ??
    map.screens.find((m) => m.nav && (screen.navLabel === m.nav || screen.key === m.nav)) ??
    null
  );
}

function screenName(screen) {
  return screen.title || screen.navLabel || screen.key;
}

function normalizeFields(screen, screenMap, target, unmapped) {
  let filled = 0;
  for (const field of screen.fields) {
    if (!field.visible) continue;
    const id = fieldId(field);
    if (GLOBAL_IGNORED_IDS.has(id)) continue;
    const raw = rawValue(field);
    const spec = screenMap?.fields?.[id];
    if (!spec) {
      if (!isEmpty(raw)) unmapped.push({ screen: screenName(screen), id, label: field.label, value: raw });
      continue;
    }
    if (spec.ignore) continue;
    // Checkbox false is a real answer; an empty text box is not.
    if (isEmpty(raw) && !(spec.decode === 'bool' && field.type === 'checkbox')) continue;
    const value = decode(spec, raw);
    if (value == null) continue;
    setPath(target, spec.to, value);
    filled++;
  }
  return filled;
}

function normalizeGrid(screen, grid, profile, unmapped) {
  const rows = new Map();
  for (const field of screen.fields) {
    if (!field.visible || !field.table || GLOBAL_IGNORED_IDS.has(fieldId(field))) continue;
    const { rowIndex, columnIndex } = field.table;
    if (!rows.has(rowIndex)) rows.set(rowIndex, []);
    rows.get(rowIndex).push([columnIndex, field]);
  }
  const items = [];
  for (const [, cells] of [...rows.entries()].sort((a, b) => a[0] - b[0])) {
    const item = {};
    let hasData = false;
    for (const [col, field] of cells) {
      const raw = rawValue(field);
      const spec = grid.columns[String(col)];
      if (!spec) {
        if (!isEmpty(raw)) unmapped.push({ screen: screenName(screen), id: fieldId(field), label: `column ${col}`, value: raw });
        continue;
      }
      const value = decode(spec, raw);
      if (value == null) continue;
      setPath(item, spec.to, value);
      // Owner/flag columns default to a value even on blank rows.
      if (!isEmpty(raw) && !['owner12', 'spouseCheckbox', 'bool'].includes(spec.decode)) hasData = true;
    }
    if (hasData) items.push(item);
  }
  profile[grid.to] = [...(profile[grid.to] ?? []), ...items];
  return items.length;
}

function engagementIdFromUrl(url) {
  try {
    return new URL(url).searchParams.get('engagementId');
  } catch {
    return null;
  }
}

function normalize(dump, map) {
  const profile = { _source: 'proconnect' };
  const unmapped = [];
  const report = [];
  const seen = new Set();
  const screens = (dump.screens ?? []).filter((s) => Array.isArray(s.fields));

  // Details screens opened from a Quick Entry row (dump scriptVersion >= 0.2.0).
  const detailsByGrid = new Map();
  for (const s of screens) {
    if (s.detailsOf) detailsByGrid.set(s.detailsOf, [...(detailsByGrid.get(s.detailsOf) ?? []), s]);
  }
  // When a grid had to be used, its Details screens only feed _unmapped, so a
  // partly-mapped form isn't counted twice.
  const detailsAsUnmapped = new Set();
  // One entry's other chunk-bar sections (e.g. Sch C "Income Statement"),
  // merged into the item of the entry's first record, never on their own.
  // 0.5.0+ dumps: same detailsGroup + detailsTab. 0.4.0: chunkOf = parent key.
  const sectionsOf = new Map();
  const isSecondary = new Set();
  const entryKey = (s) => (s.detailsGroup != null && s.detailsTab != null ? `${s.detailsGroup}#${s.detailsTab}` : null);
  const firstOfEntry = new Map();
  for (const s of screens) {
    const k = entryKey(s);
    const primary = k ? firstOfEntry.get(k) : s.chunkOf ? screens.find((p) => p.key === s.chunkOf) : null;
    if (k && !primary) {
      firstOfEntry.set(k, s);
    } else if (primary) {
      sectionsOf.set(primary.key, [...(sectionsOf.get(primary.key) ?? []), s]);
      isSecondary.add(s);
    }
  }

  for (const screen of screens) {
    if (isSecondary.has(screen)) continue;
    // A Details screen later re-dumped (with its chunks) from its Quick Entry grid.
    if (screen.supersededBy) {
      report.push({ screen: screen.key, result: `superseded by ${screen.supersededBy}` });
      continue;
    }
    const sig = screenSignature(screen);
    if (seen.has(sig)) {
      report.push({ screen: screen.key, result: 'duplicate of an earlier screen, skipped' });
      continue;
    }
    seen.add(sig);

    const screenMap = detailsAsUnmapped.has(screen.key) ? null : findScreenMap(map, screen);
    const details = detailsByGrid.get(screen.key) ?? [];
    if (details.length) {
      const detailsMapped = details.every((d) => findScreenMap(map, d)?.instance);
      if (detailsMapped || !screenMap?.grid) {
        report.push({ screen: screen.key, result: `Quick Entry skipped; using its ${details.length} Details screen(s)` });
        continue;
      }
      details.forEach((d) => detailsAsUnmapped.add(d.key));
    }

    if (screenMap?.grid) {
      const n = normalizeGrid(screen, screenMap.grid, profile, unmapped);
      report.push({ screen: screen.key, result: `${n} row(s) -> ${screenMap.grid.to}[]` });
    } else {
      // Chunks share the parent's pc-map.json entry: their field ids go in it too.
      const chunks = sectionsOf.get(screen.key) ?? [];
      const target = screenMap?.instance ? {} : profile;
      let n = normalizeFields(screen, screenMap, target, unmapped);
      for (const chunk of chunks) n += normalizeFields(chunk, screenMap, target, unmapped);
      const withChunks = chunks.length ? ` (incl. ${chunks.map((c) => c.chunk).join(', ')})` : '';
      if (screenMap?.instance) {
        if (n > 0) profile[screenMap.instance] = [...(profile[screenMap.instance] ?? []), target];
        report.push({ screen: screen.key, result: `${n} field(s)${withChunks} -> ${screenMap.instance}[]` });
      } else {
        report.push({ screen: screen.key, result: screenMap ? `${n} field(s)${withChunks}` : `no pc-map.json entry${withChunks}` });
      }
    }
  }

  if (unmapped.length) profile._unmapped = unmapped;
  return {
    payload: {
      source: 'proconnect',
      meta: {
        engagementId: engagementIdFromUrl(dump.meta?.url),
        extractedAt: dump.meta?.extractedAt ?? null,
        normalizedAt: new Date().toISOString(),
        dumpScriptVersion: dump.meta?.scriptVersion ?? null,
      },
      profile,
    },
    report,
    unmapped,
  };
}

function main() {
  const args = process.argv.slice(2);
  const input = args.find((a) => !a.startsWith('--'));
  const outIdx = args.indexOf('--out');
  if (!input) {
    console.error('Usage: node normalize-proconnect.js <proconnect_dump.json> [--out out.json]');
    process.exit(1);
  }
  const dump = JSON.parse(fs.readFileSync(input, 'utf8'));
  const map = JSON.parse(fs.readFileSync(MAP_PATH, 'utf8'));
  const { payload, report, unmapped } = normalize(dump, map);

  const out =
    outIdx >= 0
      ? args[outIdx + 1]
      : path.join(path.dirname(input), path.basename(input).replace(/^proconnect_dump_/, 'proconnect_payload_'));
  fs.writeFileSync(out, JSON.stringify(payload, null, 2));

  for (const r of report) console.log(`  ${r.screen.padEnd(48)} ${r.result}`);
  if (unmapped.length) {
    console.log(`\n${unmapped.length} value(s) not in pc-map.json (kept in profile._unmapped):`);
    for (const u of unmapped) console.log(`  [${u.screen}] ${u.id} "${u.label}" = ${JSON.stringify(u.value)}`);
  }
  console.log(`\nWrote ${out}`);
}

if (require.main === module) main();

module.exports = { normalize, decoders };
