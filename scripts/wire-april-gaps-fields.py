#!/usr/bin/env python3
"""In-place add april paths to fields.json for unique FTUSA ids that have no april/derived/constant."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TARGETS = [Path(os.environ.get("FTUSA_DIR", ROOT.parent / "ftusa_automation")) / "mapping" / "fields.json"]


def field_objects(mapping: dict):
    for title, variants in mapping.items():
        if title.startswith("_") or not isinstance(variants, list):
            continue
        for variant in variants:
            if not isinstance(variant, dict):
                continue
            for field in variant.get("fields") or []:
                yield title, field


def safe_ids(mapping: dict) -> dict[str, list]:
    by_id: dict[str, list] = {}
    for title, field in field_objects(mapping):
        ftusa = field.get("ftusa") or {}
        fid = ftusa.get("id")
        if not fid:
            continue
        by_id.setdefault(fid, []).append((title, field))
    return by_id


def insert_april(text: str, ftusa_id: str, april: str) -> tuple[str, bool]:
    needle = f'"id": "{ftusa_id}"'
    starts = [m.start() for m in re.finditer(re.escape(needle), text)]
    if len(starts) != 1:
        return text, False
    pos = starts[0]
    open_brace = text.rfind("{", 0, pos)
    if open_brace < 0:
        return text, False
    depth = 0
    end = None
    for i, ch in enumerate(text[open_brace:], open_brace):
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                end = i
                break
    if end is None:
        return text, False
    block = text[open_brace : end + 1]
    if re.search(r'"april"\s*:', block) or re.search(r'"derivedFrom"\s*:', block) or re.search(r'"constant"\s*:', block):
        return text, False
    insert = f'\n          "april": {json.dumps(april)},'
    # after the opening { of the field object
    updated = text[: open_brace + 1] + insert + text[open_brace + 1 :]
    return updated, True


def main() -> None:
    gaps = json.loads((ROOT / "mapping" / "april-gaps-ftusa.json").read_text())["fields"]
    by_id: dict[str, str] = {}
    for row in gaps:
        fid = row.get("ftusaId")
        if fid and fid not in by_id:
            by_id[fid] = row["april"]

    for path in TARGETS:
        if not path.exists():
            print(f"skip missing {path}")
            continue
        mapping = json.loads(path.read_text())
        ids = safe_ids(mapping)
        text = path.read_text()
        added = 0
        skipped = 0
        for fid, april in by_id.items():
            hits = ids.get(fid) or []
            if len(hits) != 1:
                skipped += 1
                continue
            _title, field = hits[0]
            if field.get("april") or field.get("derivedFrom") or "constant" in field:
                skipped += 1
                continue
            text, ok = insert_april(text, fid, april)
            if ok:
                added += 1
            else:
                skipped += 1
        path.write_text(text)
        print(f"{path}: added {added}, skipped {skipped}")


if __name__ == "__main__":
    main()
