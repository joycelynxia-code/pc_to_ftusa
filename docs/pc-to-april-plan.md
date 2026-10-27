# Plan: convert ProConnect returns to April profiles

> **Status (2026-10-23):** `--legacy` was removed. The overlay (`pc-source.js`, `pc-fill-loader.mjs`) and the `ftusa/` resolver / engine-support / resolve-payload snapshot are deleted; `bindings.json` stays as the rule seed.

## Goal

Turn every ProConnect (PC) return into an April-shaped profile and fill FreeTaxUSA with `ftusa_automation`'s April mapping, unchanged. PC stops having its own field mapping: the only PC-specific logic is the converter, which grows with the number of PC forms (tens) instead of FreeTaxUSA fields (3,308).

Decisions so far:
- **Layout:** the converter and PC fill stay in `pc_to_ftusa`. They call `ftusa_automation`'s engine, `fields.json`, `resolvers.js` and `concept.js` directly.
- **April gaps:** when PC has a value April has no path for, add an optional April-style path and map it in `ftusa_automation`. April payloads leave it blank, so April fills don't change.
- **Migration:** convert every form, then switch over. A copy of `bindings.json` is kept and the current path stays runnable with `--legacy`.
- **Pilot:** Schedule C is converted first.
- **XML-only data:** where April gets a value only from its computed `federal.xml` / `state.xml`, the converter supplies it as a profile value from PC's data. The April resolvers read that profile value first, then fall back to the XML.
- **Converter input:** the PC profile from `extract-pc-dump.js`, read through its dictionary-keyed layer (`_keyed` / `pc_items`), not the raw dump. The hand-built arrays (`w2[]`, `sch_c[]`, ...) are used only where the extractor does structural work `_keyed` lacks.
- **Anonymization:** the extractor's anonymization (same policy as April's `lib/anonymize.js`) is the only pass. The converter never adds identity data from anywhere else, so the April profile it produces is already anonymized.

## Today vs. target

```
Today:   PC dump → extract-pc-dump → PC profile ──► bindPcSource(fields.json + bindings.json)
                                                    + ftusa/resolvers.js (25 PC branches, 19 pc* resolvers)
                                                    → ftusa_automation engine

Target:  PC dump → extract-pc-dump (anonymizes) → PC profile (_keyed / pc_items) → pc-to-april → April profile
                                                    → ftusa_automation engine, mapping, resolvers

Legacy:  pc-fill --legacy → today's path, from the copies in legacy/
```

## What gets reused

| File | Repo | Role in target | Change |
|---|---|---|---|
| `scrape/proconnect-dump.js` and the rest of the scraper | pc_to_ftusa | Capture PC | None |
| `lib/extract-pc-dump.js` | pc_to_ftusa | Dump → anonymized PC profile with `_keyed` / `pc_items` | Gap fixes only (see phase 1) |
| `scrape/normalize-proconnect.js`, `scrape/pc-map.json` | pc_to_ftusa | Older, unused second path to a different PC payload shape | Moved to `legacy/`; never a converter input |
| `mapping/pc-federal-dictionary.json`, `build-pc-dictionary.js` | pc_to_ftusa | Stable PC keys, looked up by `(form, dumpId)` | None |
| `lib/engine.js`, `lib/chrome-cdp.js`, `lib/signup.js` | ftusa_automation | Fill engine | None |
| `lib/anonymize.js` | ftusa_automation | The policy the extractor's anonymization follows | None; kept in step with `anonymizeExtract` |
| `mapping/fields.json`, `resolvers.js`, `concept.js`, `engine-support.js`, `util.js` | ftusa_automation | April → FTUSA mapping | Additions for April gaps, and profile-first reads in the XML-backed resolvers (phase 2) |
| `april-diy-filer-profile-fields-2025.json` | ftusa_automation | Converter target schema (2,356 profile paths with labels) | None |
| `mapping/resolve-payload.js` | ftusa_automation | Field-by-field preview without a browser; used for regression diffs | None |
| `scripts/pc-fill.mjs` | pc_to_ftusa | PC fill entry point | Default: convert, anonymize, then call the engine with no overlay and no loader. `--legacy`: today's path |
| `scripts/compare-pc-federal.mjs`, `compare-pc-state.mjs`, `pc-audit.mjs`, `lib/pc-federal-summary.js` | pc_to_ftusa | Acceptance checks against PC's own return totals | None |
| `mapping/bindings.json` | pc_to_ftusa | Seed for converter rules; kept for `--legacy` | Copied to `legacy/bindings.json` |
| `mapping/pc-source.js`, `scripts/pc-fill-loader.mjs`, `ftusa/resolvers.js`, `ftusa/engine-support.js`, `ftusa/concept.js` | pc_to_ftusa | Only used by `--legacy` | Moved to `legacy/` |
| `ftusa/fields.json`, `ftusa/ftusa-dictionary.json`, `scripts/sync-ftusa.js`, `mapping/build-ftusa-dictionary.js` | pc_to_ftusa | Not needed; the converter targets April paths, not FTUSA concepts | Moved to `legacy/` |
| `mapping/match-pc-ftusa.js` | pc_to_ftusa | Becomes `match-pc-april.js`: match PC dictionary labels to April schema labels | Retargeted |

New files:
- `lib/pc-to-april/index.js`: entry point, `convert(pcProfile) → aprilProfile`
- `lib/pc-to-april/<form>.js`: one module per PC form (lists, `_id`s, owner links, flags, defaults)
- `mapping/pc-to-april.json`: declarative `april path ← PC key (+ transform)` rules for one-to-one values
- `mapping/april-gaps.json`: April paths added for PC, each with its PC source and the FTUSA field it feeds
- `scripts/seed-pc-to-april.mjs`, `scripts/preview-diff.mjs`

## Phases

### 0. Legacy path and baseline
1. Create `legacy/` with copies of `bindings.json`, `pc-source.js`, `pc-fill-loader.mjs` and the `ftusa/` resolvers, engine support and `concept.js`. Point `pc-fill.mjs --legacy` at them and confirm a legacy fill matches a fill run from the current layout.
2. The legacy copies are a frozen snapshot, but the engine still loads `ftusa_automation`'s `fields.json`. Upstream changes can make legacy drift, the way they did with the 1099-G state field. Legacy is for side-by-side checks during migration, not ongoing fixes.
3. Record a baseline for every PC return in `runs/` and `dumps/`: the current path's preview (`resolve-payload` on the bound mapping) as `field id → value`. Phase 3 and 4 diffs compare against it.
4. Record the April baseline: preview all 38 `ftusa_automation/payloads` with the current April mapping. Every April-gap change in phase 2 must leave these identical.

### 1. Converter skeleton and seeded rules
1. `seed-pc-to-april.mjs` walks `ftusa_automation` `fields.json`, finds fields that have an `april` path and a plain `pc` / `pcKey` binding, and writes those pairs into `mapping/pc-to-april.json`. That covers about 231 of the 403 bindings. The other 165 are derived values, constants or gates and are rebuilt by hand in the form modules. 10 bindings no longer match any field and are dropped.
2. **Input rule:** rules read `_keyed` (single-instance forms) and `pc_items[form][n]._keyed` (repeat forms). Keys are resolved from `(form, dumpId)` at load, never by key string (per CLAUDE.md). The hand-built arrays are read only for structure `_keyed` doesn't have (e.g. the Sch C income statement grid, partnership K-1s, list item counts) and for identity values `_keyed` leaves out on purpose (SSNs, phones, payer IDs, which the arrays carry anonymized). Each such use is listed in its form module.
3. **Fix gaps in the extractor, not around it.** The extractor reports `keyedUnknownIds` (dump values with no dictionary entry, dropped) and `keyedMisaligned` (repeat forms whose item count doesn't match the array). The fix is a dictionary rebuild or an extractor change. The converter never reads the dump to work around one.
4. `index.js` builds the top level April expects (`household`, `primary`, `spouse`, `form_staging_data`, `flow`) and stamps `_id`s for primary, spouse, dependents and every list item, so owner links (`recipients[]._id`, `business_owner_or_signer._id`) work.
5. **Already April-shaped data:** the extractor writes `form_staging_data.k1_related.k1_forms` and `primary.estimated_tax_payments` in April's shape. The converter passes them through, and that code later moves from the extractor into the converter's form modules.
6. **Gate flags:** April gates read `life_events.sections_used.*` (22 distinct flags) and similar indicators. The converter sets each flag from whether the related PC data is present. Each flag is checked against how the April gate resolver uses it (e.g. `hasEnergyCreditDetails` needs real detail, not just the flag).

### 2. April gaps (in ftusa_automation)
1. For every PC value with no April path, add an April-style path, record it in `april-gaps.json`, and map it in `ftusa_automation/mapping/fields.json`. Known so far: Sch C QBI UBIA, the 1099-G payer state, 5695 Part II improvement rows with QMIDs, and the energy amounts on the hub's follow-up screens.
2. Where April has the path but the FTUSA field isn't mapped, add the field the normal April way (e.g. `qbi_ubia`).
3. **XML-backed resolvers:** about 20 April resolvers read April's computed `federal.xml` / `state.xml` from the run dir: care-provider persons, HSA, and several state screens (NJ K-1s, MD/MA health coverage, NY IT-112, IL retirement, IT-272 students). For each one:
   - Find the April profile path it should read (an existing one if April has it, or a new April-gap path), and the PC data that fills it.
   - Change the resolver in `ftusa_automation` to read that profile path first and fall back to the XML. April payloads don't have the new paths, so they still use the XML.
   - Record each one in `april-gaps.json` with `"replacesXml": "<file>:<tag>"`.
4. Every change here is checked against the April baseline from phase 0: all 38 April previews must be identical.

### 3. Schedule C pilot
Covers business info, income statement, COGS/inventory (0 when blank), vehicles (2106), home office (8829), Sch C-linked 1099-NEC/MISC, and QBI.
1. Build `lib/pc-to-april/sch_c.js` producing `form_staging_data.schedule_c_businesses[]` with `business_code_number`, `business_description` (falls back to the business name), owner, `income_statement`, `balance_sheet.asset_info.inventory`, vehicles, `home_business`, and QBI fields.
2. Move the logic that lives in today's Sch C bindings and PC resolvers (`pcBusinessActivity`, `pcBusinessAddressSameAsHome`, `pcOwnerFlag`, 2106/8829 attachment in `normalizePcProfile`) into the converter as April values.
3. Run `preview-diff.mjs` on every PC return with a Sch C: new path vs. baseline. Each difference is either a converter bug or a baseline bug, noted in the PR.
4. Do one live fill and run `compare-pc-federal` on it.

### 4. All other forms
Same steps as phase 3, one module per form, roughly in this order:
1. Client / household / dependents
2. W-2
3. 1099-INT, -DIV, -B, -R, -G, -MISC/NEC
4. 1098-T / education
5. Schedule A
6. Credits: energy (5695), child care (2441), premium tax credit (8962/1095-A)
7. K-1s
8. Estimates / extensions
9. State

Each form is done when its preview diff is explained and its April-gap changes pass the April baseline.

### 5. Switch-over
1. `pc-fill.mjs` default path: read the extracted PC profile, run `convert()`, write `runs/<id>/april-payload.json` (git-ignored), then call the engine with no `setFieldsOverlay` and no loader.
2. **Anonymization check:** a test confirms every identity path in the converted profile (names, SSNs, addresses, employer/payer names and IDs, provider names) comes from a value the extractor anonymized. Whenever the converter starts writing a new identity path, the test's list gets that path.
3. Keep `--legacy` until every form's preview diff is explained; removing it is a separate decision.
4. Update `CLAUDE.md`. Its ProConnect section describes bindings, `pc*` keys and fixing missing values in `scrape/pc-map.json` plus the normalizer. Replace that with the converter rules: input from `_keyed` / `pc_items`, gaps fixed in the extractor or dictionary, April gaps recorded in `april-gaps.json`, and anonymization only in the extractor.
5. Run live fills on every PC return with dumps and compare against the phase 0 results.

## Validation summary
- **Converter unit tests:** small hand-made PC profiles in, expected April paths out, per form (no client data).
- **Preview diff:** new path vs. phase 0 baseline for every PC return, no browser needed.
- **April regression:** 38 April previews identical before and after every `ftusa_automation` change.
- **Acceptance:** live fill plus `compare-pc-federal` / `compare-pc-state` against PC's own return totals.

## Risks
- **April semantics:** some April paths mean more than their names (gate flags, `improvement_type` codes, owner ids). A value in the right path but the wrong form fills the wrong screen. The preview diff catches most of this.
- **Unconfirmed PC option text:** keyword matching (e.g. 5695 improvement types) becomes converter code with tests, but still needs one real return to confirm.
- **April-gap paths could collide** with future April schema paths. Mitigation: check `april-gaps.json` against `april-diy-filer-profile-fields-2025.json` on every schema update.
- **Privacy:** raw dumps are only un-anonymized between capture and extraction (or longer with `--keep-dump`). Converted profiles hold the same anonymized data as the PC profile and stay under git-ignored `runs/`.
- **Anonymizer coverage:** `anonymizeExtract` covers the identity fields the extractor places today. New identity data the converter needs, such as care-provider names for the XML-backed resolvers, must be anonymized in the extractor first. The phase 5 test catches any that aren't.
- **Two anonymizers:** `anonymizeExtract` follows `lib/anonymize.js` by hand. If April's policy changes, the extractor must be updated to match.
- **Edits in `ftusa_automation`:** phase 2 changes a shared repo (`fields.json` additions, resolver profile-first reads). Each change is gated on the April baseline, but needs the same review as any April mapping change.
