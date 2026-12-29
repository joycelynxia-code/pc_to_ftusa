## Code Comments
- Only comment non-obvious logic (why, not what)
- No comments restating what the code already says
- Limit comments to 1-2 lines maximum

## ProConnect → April (`lib/pc-to-april`)
Default fill converts an extracted PC profile to April shape and runs stock `../ftusa_automation` (no overlay, no loader).
- Input is the extractor profile: `_keyed` / `pc_items` plus hand-built arrays (`w2[]`, `sch_c[]`, …) for structure and anonymized identity. Never read the raw dump to work around a missing key.
- Declarative 1:1 rules live in `mapping/pc-to-april.json` as `april path ← (form, dumpId) + transform`. Resolve the key at load from `mapping/pc-federal-dictionary.json`; never match by key string. Regenerate with `node scripts/seed-pc-to-april.mjs`.
- Reviewed rules that don't come from `fields.json`/`bindings.json` go in `mapping/pc-to-april-extra.json` (same shape, loaded after the seeded file, not touched by the seed). Candidates: `mapping/april-unmatched-pc-classified.json`.
- PC dropdown → April choice: put a reviewed `valueMap` (PC code → April value) on the rule in `mapping/pc-to-april-extra.json`. PC choices are in the dictionary (`options` / `optionSets`); `node mapping/review-pc-april-selects.mjs` lists dropdown rules needing one.
- List/owner/flag/default logic lives in `lib/pc-to-april/<form>.js`. Derived/constant/gate bindings that the seed skipped are rebuilt there.
- Extractor gaps (missing dump values): fix `scrape/pc-map.json` / the scraper / `lib/extract-pc-dump.js` or rebuild the dictionary — not the converter.
- April gaps (PC value, no April path): add an optional April-style path, record it in `mapping/april-gaps.json`, map it in `ftusa_automation/mapping/fields.json`. No `pc*` keys on that file. Recheck `april-gaps.json` against `april-diy-filer-profile-fields-2025.json` on schema updates.
- Anonymization happens only in `anonymizeExtract`. The converter must not invent identity data. `lib/pc-to-april/identity.js` lists the identity paths.

## Bindings (`mapping/bindings.json`)
Seed input for `mapping/pc-to-april.json` (`scripts/seed-pc-to-april.mjs`); nothing reads it at fill time. Keyed by FTUSA concept. Never add `pc*` keys to `fields.json`. Edit `fields.json` only in `../ftusa_automation/mapping/` (no local copy; April→FTUSA fills share it), and check edits don't change existing April paths, concepts or resolver names. Never JSON-round-trip `bindings.json` or `fields.json` (unicode mix).

## Dictionary keys (`mapping/pc-federal-dictionary.json`)
- Track matches by `(form, dumpId)` and re-resolve keys after a rebuild.
- State residency details (county, school district, NYC/Yonkers, …) live in each state's section of PC General > Client Information (`XX-nnn-*` ids, form `client`, keys `client.<state>_information.*`). They come into the dictionary from an all-states Client Information dump (`--extend scrape/output/proconnect_dump_2026-10-22T19-40-20-429Z.json`); read them with `keyedByDumpId(pc, "client", id)`, not hand-picked extractor fields.
- High-confidence PC↔April label matches go in `mapping/pc-april-matches.json` (`node mapping/match-pc-april.js`); review before seeding.

## Privacy
Dumps, runs, `baselines/`, `scrape/output/` and `mapping/pc-dictionary.json` hold client PII; `scrape/.pc-session.json` and `scrape/.pc-firefox-profile/` hold live login tokens. Keep them git-ignored and never copy raw values into the dictionary or bindings.
