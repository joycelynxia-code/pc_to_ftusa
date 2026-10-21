## Code Comments
- Only comment non-obvious logic (why, not what)
- No comments restating what the code already says
- Limit comments to 1-2 lines maximum

## ProConnect payloads (`"source": "proconnect"`)
Made by `scrape/normalize-proconnect.js` or `lib/extract-pc-dump.js`, keyed by IRS form/line (`client.*`, `f1099r[]`, `sch_c[]`, ...). `mapping/pc-source.js` rebinds FTUSA's `ftusa/fields.json` at load: `pc` / `pcTransform` / `pcDerivedFrom` / `pcConstant` / `pcEnumMap` replace the April source, `pcItems` / `pcCondition` / `pcLoop` / `pcNavButton` the screen-level ones, `pcArrayPath` a subRepeat's. April-only fields resolve to nothing (FTUSA's default stays) and April-only lists get no items.
- Bindings go in `mapping/bindings.json`, keyed by FTUSA concept (`ftusa/ftusa-dictionary.json`). Never add `pc*` keys to `ftusa/fields.json`.
- No-source Yes/No placeholders are `"pcConstant": false` + `"_pcNeedsMapping": true`.
- If a needed value isn't in the payload at all, the fix is in `scrape/pc-map.json` (or the scraper), then re-run the normalizer — or bind the dictionary key with `pcKey`.
- Never rewrite `bindings.json` or `ftusa/fields.json` with a JSON round-trip: edit in place (`fields.json` mixes escaped and literal unicode).

## Dictionary keys (`mapping/pc-federal-dictionary.json`)
- `pcKey` / `pcKeys` + `pcKeyTransform` bind a concept to dictionary keys; `pc-source.js` only uses them when no hand-written `pc` / `pcDerivedFrom` / `pcConstant` exists, and only for transforms implemented in `ftusa/resolvers.js` (`PC_KEY_TRANSFORMS`).
- Keys are slugs and change when the builder's labeling changes. Track matches by `(form, dumpId)` and re-resolve keys after a rebuild; never by key string.
- Only high-confidence matches go into `bindings.json`; medium ones stay in `mapping/pc-ftusa-matches.json` until checked.

## Privacy
Dumps, runs, `scrape/output/` and `mapping/pc-dictionary.json` hold client PII; `scrape/.pc-session.json` and `scrape/.pc-firefox-profile/` hold live login tokens. Keep them git-ignored and never copy raw values into the dictionary or bindings.
