#!/usr/bin/env python3
"""Merge high matches into pc-to-april.json and invent April-style gap paths
for unmatched PC dictionary fields on converter forms."""

from __future__ import annotations

import json
import re
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONVERTER_FORMS = {
    "client",
    "dependents",
    "w2",
    "f1099int",
    "f1099div",
    "f1099r",
    "f1099g",
    "sch_c",
    "f1098t",
    "sch_a",
    "credits",
    "f2441_providers",
    "f2441_dependents",
    "f1095a",
    "k1_s_corp",
    "k1_partnership",
    "f2210",
    "estimates_2025",
    "f2106",
    "f8829",
}
PARENT = {
    "client": "primary",
    "dependents": "related_parties[*]",
    "w2": "form_staging_data.jobs[*].w2_info",
    "f1099int": "form_staging_data.interest_income.f1099int_forms[*]",
    "f1099div": "form_staging_data.dividend_income.f1099div_forms[*]",
    "f1099r": "form_staging_data.retirement.f1099r_forms[*]",
    "f1099g": "primary.government_payments.f1099g_forms[*]",
    "sch_c": "form_staging_data.schedule_c_businesses[*]",
    "f1098t": "form_staging_data.educational_expenses[*]",
    "sch_a": "primary.itemized_deductions",
    "credits": "primary.other_deductions_and_credits.energy_credit",
    "f2441_providers": "primary.cdcc_child_dependent_care_credit.caregivers[*]",
    "f2441_dependents": "primary.cdcc_child_dependent_care_credit",
    "f1095a": "primary.ptc_premium_tax_credit.f1095a_forms[*]",
    "k1_s_corp": "form_staging_data.k1_related.k1_forms[*]",
    "k1_partnership": "form_staging_data.k1_related.k1_forms[*]",
    "f2210": "primary.underpayment_of_estimated_tax",
    "estimates_2025": "primary.estimated_tax_payments",
    "f2106": "form_staging_data.schedule_c_businesses[*].depreciation.vehicles_standard_mileage[*]",
    "f8829": "form_staging_data.schedule_c_businesses[*].home_business",
}
REPEAT = {
    "w2": ("w2", "form_staging_data.jobs"),
    "f1099int": ("f1099int", "form_staging_data.interest_income.f1099int_forms"),
    "f1099div": ("f1099div", "form_staging_data.dividend_income.f1099div_forms"),
    "f1099r": ("f1099r", "form_staging_data.retirement.f1099r_forms"),
    "f1099g": ("f1099g", "primary.government_payments.f1099g_forms"),
    "sch_c": ("schedule_c", "form_staging_data.schedule_c_businesses"),
    "f1098t": ("education", "form_staging_data.educational_expenses"),
    "f2441_providers": ("childcare", "primary.cdcc_child_dependent_care_credit.caregivers"),
    "f1095a": ("ptc", "primary.ptc_premium_tax_credit.f1095a_forms"),
    "k1_s_corp": ("k1_s_corp", "form_staging_data.k1_related.k1_forms"),
    "k1_partnership": ("k1_partnership", "form_staging_data.k1_related.k1_forms"),
    "dependents": ("dependent", "related_parties"),
}


def load(p: Path):
    return json.loads(p.read_text())


def strip_form_prefix(key: str, form: str) -> str:
    for prefix in (f"{form}.",):
        if key.startswith(prefix):
            return key[len(prefix) :]
    return key


def rule_from_path(path: str, form: str, dump_id: str) -> dict:
    p = path.removeprefix("profile.")
    if "[*]." in p:
        list_part, rest = p.split("[*].", 1)
        out = {"april": rest, "form": form, "dumpId": dump_id, "aprilList": list_part}
        if form in REPEAT:
            out["repeat"] = REPEAT[form][0]
        return out
    return {"april": p, "form": form, "dumpId": dump_id}


def main() -> None:
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")
    pc = load(ROOT / "mapping" / "pc-federal-dictionary.json")
    april = load(ROOT / "april-diy-filer-profile-fields-2025.json")
    matches_doc = load(ROOT / "mapping" / "pc-april-matches.json")
    rules_doc = load(ROOT / "mapping" / "pc-to-april.json")
    gaps_doc = load(ROOT / "mapping" / "april-gaps.json")
    ftusa = load(ROOT / "mapping" / "pc-ftusa-matches.json")

    april_paths = set()
    for field in april.get("fields", []):
        for path in field.get("writes_to_profile") or []:
            april_paths.add(path)

    matches = matches_doc["matches"]
    for path, row in matches.items():
        if "energy_credit" in path:
            row["reviewed"] = True
            row["source"] = row.get("source") or "kb"
    matches_doc["_meta"]["reviewed"] = sum(1 for v in matches.values() if v.get("reviewed"))
    matches_doc["_meta"]["generatedAt"] = now

    matched_keys = {v["pcKey"] for v in matches.values() if v.get("pcKey")}
    matched_dump = {(v["form"], v["dumpId"]) for v in matches.values() if v.get("form") and v.get("dumpId")}
    existing_rules = {(r.get("form"), r.get("dumpId"), r.get("april")) for r in rules_doc["rules"]}
    existing_rule_dump = {(r.get("form"), r.get("dumpId")) for r in rules_doc["rules"]}

    new_rules = []
    for path, row in matches.items():
        # Fields of nested list items (vehicles, state rows) are built by the form modules.
        if path.count("[*]") > 1:
            continue
        rule = rule_from_path(path, row["form"], row["dumpId"])
        key = (rule["form"], rule["dumpId"], rule["april"])
        if key in existing_rules:
            continue
        rule["concept"] = path.removeprefix("profile.")
        new_rules.append(rule)
        existing_rules.add(key)

    existing_gap_april = {g["april"] for g in gaps_doc.get("gaps", [])}
    gaps = list(gaps_doc.get("gaps", []))
    ftusa_by_key = {}
    for concept, spec in ftusa.get("matches", {}).items():
        for k in spec.get("pcKeys") or ([spec["pcKey"]] if spec.get("pcKey") else []):
            ftusa_by_key[k] = spec

    per_form = defaultdict(int)
    for row in pc["fields"]:
        form = row.get("form")
        if form not in CONVERTER_FORMS or row.get("unlabeled"):
            continue
        key = row.get("key")
        dump_id = row.get("dumpId")
        if not key or not dump_id:
            continue
        if key in matched_keys or (form, dump_id) in matched_dump:
            continue
        rel = strip_form_prefix(key, form)
        parent = PARENT[form]
        april_rel = f"{parent}.{rel}"
        april_full = f"profile.{april_rel}"
        if april_full in april_paths:
            continue
        gap_april = april_rel
        spec = ftusa_by_key.get(key)
        gap = {
            "april": gap_april,
            "form": form,
            "dumpId": dump_id,
            "pc": key,
            "note": "PC-only field; April-style path so convert/fill can carry it.",
        }
        if spec:
            if spec.get("ftusaId"):
                gap["ftusaId"] = spec["ftusaId"]
            if spec.get("ftusaScreen"):
                gap["ftusaScreen"] = spec["ftusaScreen"]
        if gap_april not in existing_gap_april:
            gaps.append(gap)
            existing_gap_april.add(gap_april)
            per_form[form] += 1
        rule = {"concept": f"gap.{form}.{rel}", "april": gap_april, "form": form, "dumpId": dump_id}
        if form in REPEAT and "[*]" in parent:
            list_path = REPEAT[form][1]
            rel_from_item = april_rel.split("[*].", 1)[-1]
            rule.update({"repeat": REPEAT[form][0], "aprilList": list_path, "april": rel_from_item})
        key3 = (rule["form"], rule["dumpId"], rule["april"])
        if key3 not in existing_rules:
            new_rules.append(rule)
            existing_rules.add(key3)

    rules_doc["rules"].extend(new_rules)
    rules_doc["ruleCount"] = len(rules_doc["rules"])
    rules_doc["generatedAt"] = now

    gaps_doc["gaps"] = gaps
    gaps_doc["_meta"] = {
        "generatedAt": now,
        "count": len(gaps),
        "addedThisPass": dict(per_form),
    }

    (ROOT / "mapping" / "pc-april-matches.json").write_text(json.dumps(matches_doc, indent=2) + "\n")
    (ROOT / "mapping" / "pc-to-april.json").write_text(json.dumps(rules_doc, indent=2) + "\n")
    (ROOT / "mapping" / "april-gaps.json").write_text(json.dumps(gaps_doc, indent=2) + "\n")

    wireable = [g for g in gaps if g.get("ftusaId") and g.get("ftusaScreen")]
    (ROOT / "mapping" / "april-gaps-ftusa.json").write_text(
        json.dumps(
            {
                "_comment": "Gap paths that already have an FTUSA id/screen from pc-ftusa-matches. Apply as in-place fields.json april paths.",
                "count": len(wireable),
                "fields": wireable,
            },
            indent=2,
        )
        + "\n"
    )
    print(
        json.dumps(
            {
                "highMatches": len(matches),
                "newRules": len(new_rules),
                "ruleCount": rules_doc["ruleCount"],
                "gaps": len(gaps),
                "gapsAdded": dict(per_form),
                "wireableFtusa": len(wireable),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
