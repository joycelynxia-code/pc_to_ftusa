#!/usr/bin/env python3
"""Seed high-confidence state PC→April matches, then map leftover PC fields
to existing FTUSA state screens when labels match exactly and April has no path."""

from __future__ import annotations

import json
import os
import re
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FIELDS_PATH = Path(os.environ.get("FTUSA_DIR", ROOT.parent / "ftusa_automation")) / "mapping" / "fields.json"
STATE_NAMES = {
    "Alabama": "al", "Alaska": "ak", "Arizona": "az", "Arkansas": "ar", "California": "ca",
    "Colorado": "co", "Connecticut": "ct", "Delaware": "de", "Florida": "fl", "Georgia": "ga",
    "Hawaii": "hi", "Idaho": "id", "Illinois": "il", "Indiana": "in", "Iowa": "ia",
    "Kansas": "ks", "Kentucky": "ky", "Louisiana": "la", "Maine": "me", "Maryland": "md",
    "Massachusetts": "ma", "Michigan": "mi", "Minnesota": "mn", "Mississippi": "ms",
    "Missouri": "mo", "Montana": "mt", "Nebraska": "ne", "Nevada": "nv",
    "New Hampshire": "nh", "New Jersey": "nj", "New Mexico": "nm", "New York": "ny",
    "North Carolina": "nc", "North Dakota": "nd", "Ohio": "oh", "Oklahoma": "ok",
    "Oregon": "or", "Pennsylvania": "pa", "Rhode Island": "ri", "South Carolina": "sc",
    "South Dakota": "sd", "Tennessee": "tn", "Texas": "tx", "Utah": "ut", "Vermont": "vt",
    "Virginia": "va", "Washington": "wa", "West Virginia": "wv", "Wisconsin": "wi",
    "Wyoming": "wy", "District of Columbia": "dc", "DC": "dc",
}
GENERIC = re.compile(
    r"^(amount|city|state|zip|zip code|name|address|street address|apartment number|"
    r"apt number|date|date of death|yes|no|county|code|telephone|phone|email)$"
)
STATE_TITLE = re.compile(r"^(" + "|".join(re.escape(n) for n in sorted(STATE_NAMES, key=len, reverse=True)) + r")\b", re.I)


def load(p: Path):
    return json.loads(p.read_text())


def norm_label(s: str) -> str:
    s = re.sub(r"\(click on[^)]*\)?|\[(?:override|adjust)\]", " ", str(s or ""), flags=re.I)
    s = s.lower().replace("'", "").replace("’", "")
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def slug(s: str, max_len: int = 40) -> str:
    out = re.sub(r"[^a-z0-9]+", "_", norm_label(s)).strip("_")
    return out[:max_len].rstrip("_") or "field"


def rule_from_path(path: str, form: str, dump_id: str) -> dict:
    p = path.removeprefix("profile.")
    if "[*]." in p:
        list_part, rest = p.split("[*].", 1)
        return {"concept": p, "april": rest, "form": form, "dumpId": dump_id, "aprilList": list_part}
    return {"concept": p, "april": p, "form": form, "dumpId": dump_id}


def title_state(title: str) -> str | None:
    m = STATE_TITLE.match(title or "")
    return STATE_NAMES[m.group(1)] if m else None


def seed_april_matches(now: str) -> dict:
    matches = load(ROOT / "mapping" / "pc-april-matches.json")
    rules_doc = load(ROOT / "mapping" / "pc-to-april.json")
    existing = {(r.get("form"), r.get("dumpId"), r.get("april")) for r in rules_doc["rules"]}
    added = 0
    skipped_lists = 0
    for path, row in matches.get("matches", {}).items():
        if row.get("confidence") != "high":
            continue
        if ".state_" not in path:
            continue
        if "[*]" in path:
            skipped_lists += 1
            continue
        rule = rule_from_path(path, row["form"], row["dumpId"])
        key = (rule["form"], rule["dumpId"], rule["april"])
        if key in existing:
            continue
        rules_doc["rules"].append(rule)
        existing.add(key)
        added += 1
    rules_doc["ruleCount"] = len(rules_doc["rules"])
    rules_doc["generatedAt"] = now
    (ROOT / "mapping" / "pc-to-april.json").write_text(json.dumps(rules_doc, indent=2) + "\n")
    return {"aprilRulesAdded": added, "listMatchesSkipped": skipped_lists, "ruleCount": rules_doc["ruleCount"]}


def match_ftusa_gaps(now: str) -> dict:
    pc = load(ROOT / "mapping" / "pc-federal-dictionary.json")
    april = load(ROOT / "april-diy-filer-profile-fields-2025.json")
    matches = load(ROOT / "mapping" / "pc-april-matches.json")
    rules_doc = load(ROOT / "mapping" / "pc-to-april.json")
    gaps_doc = load(ROOT / "mapping" / "april-gaps.json")
    unc = load(ROOT / "ftusa" / "unconfirmed.json")
    fields = load(FIELDS_PATH)

    april_paths = {p for f in april.get("fields", []) for p in (f.get("writes_to_profile") or [])}
    matched_dump = {(v["form"], v["dumpId"]) for v in matches.get("matches", {}).values()}
    existing_rules = {(r.get("form"), r.get("dumpId"), r.get("april")) for r in rules_doc["rules"]}
    existing_gaps = {g["april"] for g in gaps_doc.get("gaps", [])}

    screens = {t for t in fields if not t.startswith("_") and isinstance(fields[t], list)}
    by_state: dict[str, list] = {}
    for row in pc["fields"]:
        if row.get("unlabeled") or not row.get("label"):
            continue
        form = row.get("form") or ""
        st = "ma" if form == "ma_hc" else (form[:2] if re.match(r"^[a-z]{2}_", form) else None)
        if not st:
            continue
        by_state.setdefault(st, []).append(row)

    used_pc = set(matched_dump)
    added_gaps = 0
    added_rules = 0
    wireable = []

    for u in unc:
        title = u.get("title") or ""
        st = title_state(title)
        if not st or title not in screens:
            continue
        label = re.sub(r"\s*Learn More.*$", "", u.get("label") or "", flags=re.I).strip()
        n = norm_label(label)
        if not n or len(n) < 12 or GENERIC.match(n):
            continue
        rows = [r for r in by_state.get(st, []) if norm_label(r.get("label")) == n]
        if len(rows) != 1:
            continue
        row = rows[0]
        if (row["form"], row["dumpId"]) in used_pc:
            continue
        gap_april = f"primary.other_state_adjustments_or_info.state_{st}.{slug(row['label'])}"
        if f"profile.{gap_april}" in april_paths:
            continue
        used_pc.add((row["form"], row["dumpId"]))
        gap = {
            "april": gap_april,
            "form": row["form"],
            "dumpId": row["dumpId"],
            "pc": row["key"],
            "note": "PC-only state field; April-style path so convert/fill can carry it.",
            "ftusaId": u.get("id"),
            "ftusaScreen": title,
        }
        if gap_april not in existing_gaps:
            gaps_doc["gaps"].append(gap)
            existing_gaps.add(gap_april)
            added_gaps += 1
        rule = {"concept": f"gap.{row['form']}.{slug(row['label'])}", "april": gap_april, "form": row["form"], "dumpId": row["dumpId"]}
        key = (rule["form"], rule["dumpId"], rule["april"])
        if key not in existing_rules:
            rules_doc["rules"].append(rule)
            existing_rules.add(key)
            added_rules += 1
        if u.get("id"):
            wireable.append(gap)

    rules_doc["ruleCount"] = len(rules_doc["rules"])
    rules_doc["generatedAt"] = now
    gaps_doc["_meta"] = {**(gaps_doc.get("_meta") or {}), "generatedAt": now, "count": len(gaps_doc["gaps"])}
    (ROOT / "mapping" / "pc-to-april.json").write_text(json.dumps(rules_doc, indent=2) + "\n")
    (ROOT / "mapping" / "april-gaps.json").write_text(json.dumps(gaps_doc, indent=2) + "\n")
    wire_path = ROOT / "mapping" / "april-gaps-ftusa.json"
    prev = load(wire_path) if wire_path.exists() else {"fields": []}
    seen = {(f.get("ftusaId"), f.get("april")) for f in prev.get("fields", [])}
    for g in wireable:
        key = (g.get("ftusaId"), g.get("april"))
        if key not in seen:
            prev.setdefault("fields", []).append(g)
            seen.add(key)
    prev["count"] = len(prev.get("fields", []))
    prev["_comment"] = (
        "Gap paths that already have an FTUSA id/screen from pc-ftusa-matches. Apply as in-place fields.json april paths."
    )
    wire_path.write_text(json.dumps(prev, indent=2) + "\n")
    return {
        "ftusaGapsAdded": added_gaps,
        "ftusaRulesAdded": added_rules,
        "wireable": len(wireable),
        "sample": [
            {"pc": g["pc"], "april": g["april"], "ftusaId": g.get("ftusaId"), "screen": g.get("ftusaScreen")}
            for g in wireable[:8]
        ],
    }


def main() -> None:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    out = {"april": seed_april_matches(now), "ftusa": match_ftusa_gaps(now)}
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
