#!/usr/bin/env node
// Refresh the FTUSA reference data in ftusa/ from a ftusa_automation checkout.
// resolvers.js, engine-support.js and resolve-payload.js are NOT synced: ftusa/ keeps the
// last version that still carried the ProConnect resolvers, which the preview needs.
//
//   node scripts/sync-ftusa.js            # FTUSA_DIR defaults to ../ftusa_automation

import { copyFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FTUSA_DIR = resolve(process.env.FTUSA_DIR ?? join(ROOT, "..", "ftusa_automation"));

// ftusa-dictionary.json is built here (mapping/build-ftusa-dictionary.js), not copied: it covers
// every discovered field, not just April-mapped ones.
const FILES = [
  ["mapping/fields.json", "fields.json"],
  ["mapping/unconfirmed.json", "unconfirmed.json"],
  ["mapping/ignored-fields.json", "ignored-fields.json"],
  ["mapping/concept.js", "concept.js"],
  ["mapping/util.js", "util.js"],
  ["mapping/nd-school-districts.json", "nd-school-districts.json"],
  ["april-diy-filer-profile-fields-2025.json", "april-diy-filer-profile-fields-2025.json"],
];

for (const [from, to] of FILES) {
  await copyFile(join(FTUSA_DIR, from), join(ROOT, "ftusa", to));
  console.log(`ftusa/${to} <- ${join(FTUSA_DIR, from)}`);
}
await import("../mapping/build-ftusa-dictionary.js");
console.log("Rebuild the PC dictionary next: npm run dictionary");
