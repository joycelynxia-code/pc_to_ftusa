# pc_to_ftusa

ProConnect → FreeTaxUSA automation. Scrapes a client's return from ProConnect, turns it into an
anonymized payload keyed by IRS form/line, fills that return into FreeTaxUSA using
`../ftusa_automation`'s engine, and compares FreeTaxUSA's result with ProConnect's own federal summary.

## How it works

```
ProConnect (Firefox "Nightly")          FreeTaxUSA (CDP Chrome)
        │                                        ▲
 1 scrape ─► dump JSON ─► 2 extract ─► runs/<aprilId>/payload.json ─► 3 fill ─► 4 compare + audit
        │      (all screens + Check return)          (anonymized)        (stops before checkout)
```

1. **Scrape** (`scrape/proconnect-dump.js`) opens **Input return** and clicks through every left-nav
   item (expanding collapsed groups), switching Quick Entry grids to Details and dumping every chunk-bar
   section × entry tab. Then it opens **Check return** and dumps only the items under **Tax summary**
   (Federal Income Tax Summary and each state). It asks for the client's **April ID** so everything downstream is named by it.
   Read-only: it only navigates.
2. **Extract** (`lib/extract-pc-dump.js`) turns the dump into `runs/<aprilId>/payload.json`:
   forms as plain lists (`w2`, `f1099int`, `f1099div`, `f1099b`, `f1099r`, `sch_c`, …), every input also
   under its dictionary key (`_keyed`), PII anonymized. It also writes `pc-federal-summary.csv` and
   one `pc-state-summary-<ST>.csv` per state from the Check return capture.
3. **Fill** (`scripts/pc-fill.mjs`) runs ftusa_automation's engine with this repo's PC overlay:
   `mapping/bindings.json` (FTUSA concept → PC source) is applied to FTUSA's `fields.json` by
   `mapping/pc-source.js`, and `ftusa/resolvers.js` supplies the PC-aware resolvers. It can create a
   new FTUSA account (`joxia_pcN`) or fill the tab already open, and **stops at "Ultimate peace of
   mind" / "Only a few things to finish up" — it never pays or e-files.**
4. **Compare** (`scripts/compare-pc-federal.mjs`, `scripts/compare-pc-state.mjs`) lines FTUSA's
   Federal Tax Summary and each State Summary up against ProConnect's and writes `federal-compare.csv`
   and `state-compare-<ST>.csv`; `scripts/pc-audit.mjs` records one row per client in `audit-pc.csv`.
   All run automatically at the end of a fill.

## Per-client steps

```
npm run scrape                                          # 1. open the return in Nightly, Enter, type the April ID
cp scrape/output/proconnect_dump_<ts>.json dumps/<aprilId>.json
npm run extract -- dumps/<aprilId>.json --keep-dump     # 2. -> runs/<aprilId>/payload.json (+ pc-federal-summary.csv)
npm run fill -- <aprilId> --signup                      # 3. new FTUSA account; solve the hCaptcha in Chrome
                                                        # 4. compare + audit-pc.csv run at the end of the fill
```

Check the extract summary before filling: forms the extract doesn't handle yet only show up in
`keyedItems` (not as a top-level list), and screens under collapsed nav groups can be missing from
the dump — re-dump them in manual mode.

## Commands

| Command | What it does |
|---|---|
| `npm run scrape` | Full scrape of the return open in Nightly → `scrape/output/proconnect_dump_<ts>.json`. Asks for the April ID (`-- --april-id <id>` to pass it). Captures Check return at the end. `q` or Ctrl-C twice leaves Nightly logged in; run `npm run scrape` again to attach (no new login). Close the Nightly window when done. |
| `npm run scrape-manual` | You navigate; **Enter** dumps the screen showing, **w** walks its Details sections/tabs, **c** opens Check return and dumps every item under **Tax summary** (federal + each state), **f** does the same when Check return is already showing, **q** finishes. |
| `npm run scrape-manual -- --out output/<dump>.json` | Add or replace screens in an existing dump (its April ID is the default). |
| `npm run extract -- dumps/<dump>.json --keep-dump` | Dump → `runs/<aprilId>/payload.json`. **Always pass `--keep-dump`** (without it the dump file is rewritten with anonymized values). `--april-id <id>` sets/overrides the April ID; an optional second path sets the output file. |
| `npm run fill -- <aprilId> --signup` | New FTUSA account (`joxia_pcN`, counter in `.pc-signup-state.json`), fill the whole return. Takes an April ID, a run folder or a payload path. |
| `npm run fill -- <aprilId>` | Fill into the FTUSA tab already open in the CDP Chrome, starting from the screen it shows. |
| `npm run fill -- <aprilId> --ignore-final-steps` | Same, on a return whose left nav already marks Final Steps active (a re-fill). The checkout stops still apply. |
| `npm run compare -- runs/<aprilId>` | FTUSA vs ProConnect federal summary → `federal-compare.csv` (`match` / `rounding` / `DIFF` / `no-pc-line` / `pc-only` …). |
| `npm run compare-state -- runs/<aprilId>` | FTUSA vs ProConnect state summaries → `state-compare-<ST>.csv`, one per state with both summaries. |
| `npm run dictionary` | Rebuild `mapping/pc-federal-dictionary.json` (every PC federal input, from `dumps/empty_pc_dump.json` + supplement dumps, then `--extend` dumps: newer empty-return scrapes that only add rows, so existing keys stay put). |
| `npm run match` | Propose FTUSA concept → PC dictionary key matches into `mapping/pc-ftusa-matches.json` (box/line + label wording, per `FORM_PAIRS`). Replaces only earlier matcher output; hand-written entries and ones marked `"reviewed": true` are kept. `-- --repeat k1_partnership` limits it to one repeat, `-- --dry-run` only prints the summary. Never writes `bindings.json`. |
| `npm run ftusa-dictionary` | Rebuild `ftusa/ftusa-dictionary.json` (every discovered FTUSA field, keyed by concept). |
| `npm run sync-ftusa` | Copy FTUSA's `fields.json` etc. from `../ftusa_automation` (`FTUSA_DIR` to override), then rebuild the FTUSA dictionary. |
| `npm run normalize` | Older dump → payload path (`scrape/normalize-proconnect.js` + `pc-map.json`); `extract` is the current one. |
| `npm run record-clicks` | Record ProConnect navigation clicks for the scraper. |

Preview how a payload resolves against FTUSA screens, without a browser:

```
node --input-type=module -e 'import { writeResolvedPreview } from "./ftusa/resolve-payload.js"; await writeResolvedPreview("runs/<aprilId>/payload.json")'
```

## Run folder (`runs/<aprilId>/`)

| File | From |
|---|---|
| `payload.json` | extract — anonymized payload; `aprilId` and ProConnect `engagementId` |
| `pc-dictionary.json` | extract — this client's inputs by dictionary key |
| `pc-federal-summary.csv` | extract — ProConnect's federal summary (`section,title,amount`) |
| `pc-state-summary-<ST>.csv` | extract — ProConnect's summary for each state |
| `account.json` | fill — the FTUSA account used |
| `federal-tax-summary.csv` / `.pdf` | fill — FTUSA's Federal Tax Summary and return PDF |
| `state-tax-summary-<ST>.csv` / `.png` | fill — FTUSA's State Summary per state (`state-tax-summary.csv` = the first state, for ftusa_automation's April compare) |
| `federal-compare.csv` | compare — FTUSA vs ProConnect, line by line |
| `state-compare-<ST>.csv` | compare — FTUSA vs ProConnect per state |

`audit-pc.csv` (repo root, one row per April ID): ProConnect vs FTUSA refund (+) / owed (−) for
federal and for all states summed, the variances, the compare counts per return, and the FTUSA login. PC fills don't write ftusa_automation's `audit.csv`.

## When shared mappings change

| Change | Run |
|---|---|
| FTUSA `fields.json` edited in `../ftusa_automation` | `npm run sync-ftusa`, then `npm run dictionary` |
| Dictionary builder or empty/supplement dumps changed | `npm run dictionary`, re-extract affected payloads, check `bindings.json` keys that changed |
| `bindings.json` / `ftusa/resolvers.js` / `mapping/pc-source.js` edited | nothing to rebuild — the next fill loads them |

New FTUSA screens and fields go in `../ftusa_automation/mapping/fields.json` (April side included),
then sync. PC sources go in `mapping/bindings.json`, never as `pc*` keys in `fields.json`.

## Layout

| Path | What |
|---|---|
| `scrape/` | ProConnect scraper (`proconnect-dump.js`), click recorder, `normalize-proconnect.js` + `pc-map.json`. Keeps its Firefox profile and login in `scrape/`. |
| `dumps/` | Dumps used to build the dictionary and payloads (`empty_pc_dump.json` = every input on an empty return; client dumps named by April ID). |
| `lib/extract-pc-dump.js` | Dump → payload (`runs/<aprilId>/`), `_keyed` / `pc_items`, `pc-federal-summary.csv`. |
| `lib/pc-federal-summary.js` | Parses the Check return capture into summary rows. |
| `lib/anonymize.js` | Anonymizer with the ProConnect payload branch. |
| `mapping/build-pc-dictionary.js` | Builds `mapping/pc-federal-dictionary.json`: one row per (form, DOM id) with a stable `key`, plus `line` (IRS box/line/column, e.g. `5a`, `b`) when the label starts with one. |
| `mapping/pc-ftusa-matches.json` | Proposed FTUSA concept → PC key matches (high / medium) awaiting review; `source: "matcher"` entries come from `mapping/match-pc-ftusa.js`, `unmatched` lists what it couldn't place, with candidates. |
| `mapping/bindings.json` | FTUSA concept → PC source: `pc` (payload path), `pcDerivedFrom`, `pcConstant`, `pcKey`/`pcKeys` (dictionary key), `_repeats` (list items / loops / item scope, and `subRepeats.<name>.pcArrayPath` / `pcDerivedRows` for a screen's sub-lists). |
| `mapping/pc-source.js` | Applies `bindings.json` to FTUSA's `fields.json` and normalizes the PC profile (`normalizePcProfile`). |
| `mapping/build-ftusa-dictionary.js` | Builds `ftusa/ftusa-dictionary.json`. |
| `ftusa/` | Snapshot of the FTUSA side (`fields.json`, `unconfirmed.json`, `ignored-fields.json`, `concept.js`, `util.js`) plus the PC-aware `resolvers.js` / `engine-support.js` / `resolve-payload.js`. |
| `scripts/pc-fill.mjs`, `pc-fill-loader.mjs` | The FTUSA fill; the loader points the engine's resolvers at `ftusa/`. |
| `scripts/compare-pc-federal.mjs`, `compare-pc-state.mjs`, `pc-audit.mjs` | FTUSA vs ProConnect federal / state compares and `audit-pc.csv`. |
| `scripts/sync-ftusa.js` | Copies the FTUSA snapshot from `../ftusa_automation`. |

## FTUSA snapshot

`npm run sync-ftusa` copies `fields.json`, `unconfirmed.json`, `ignored-fields.json`,
`concept.js`, `util.js`, `nd-school-districts.json` and the April profile fields file, then rebuilds
`ftusa-dictionary.json` here. It does not touch `ftusa/resolvers.js`, `engine-support.js` or
`resolve-payload.js`: those carry the ProConnect resolvers (`pcOwnerFlag`, `pcKeyed`,
`pcDistributionCodeRule`, …) and `_source === "proconnect"` branches the fill and preview need.

## Privacy

`dumps/`, `runs/`, `scrape/output/`, `mapping/pc-dictionary.json`, `audit-pc.csv`,
`.pc-signup-state.json`, `scrape/.pc-session.json` and `scrape/.pc-firefox-profile/` are git-ignored:
they hold client PII, FTUSA logins or live ProConnect login tokens.
