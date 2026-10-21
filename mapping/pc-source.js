// ProConnect source mode. Bindings live in mapping/bindings.json, keyed by
// FTUSA concept — not as `pc*` columns on every fields.json row. At load we
// look up each field's concept and copy that source column onto the field,
// then the existing april/items swap runs so the engine is unchanged.
//
// A third source adds a column to bindings.json and a one-line picker here.

import { readFileSync } from "node:fs";
import { fieldConcept, inferRepeat, repeatFromItems, seedScreenRepeats } from "../ftusa/concept.js";
import { isPcKeyBoolTransform, isPcKeyTransform } from "../ftusa/resolvers.js";

function loadBindings() {
  return JSON.parse(readFileSync(new URL("./bindings.json", import.meta.url)));
}

export function isPcPayload(data) {
  return data?.source === "proconnect" || data?.profile?._source === "proconnect";
}

const NO_ITEMS = { source: "profile", path: "__pc_unmapped__" };

function bindField(field) {
  const hasPc = "pc" in field || "pcDerivedFrom" in field || "pcConstant" in field;
  if (!hasPc) {
    if (field.april !== undefined) {
      delete field.april;
      delete field.transform;
      field._pcUnmapped = true;
      if (field.derivedFrom) delete field.derivedFrom;
    }
    delete field.fallbackDerivedFrom;
    delete field.itemAprilFallback;
    return;
  }
  const priorTransform =
    typeof field.transform === "string" && field.transform !== "isoDateToUsDate" ? field.transform : null;
  delete field.april;
  delete field.derivedFrom;
  delete field.constant;
  delete field.transform;
  delete field.fallbackDerivedFrom;
  delete field.itemAprilFallback;
  delete field._needsMapping;
  if ("pc" in field) field.april = field.pc;
  if ("pcDerivedFrom" in field) field.derivedFrom = field.pcDerivedFrom;
  if ("pcConstant" in field) field.constant = field.pcConstant;
  if (field.pcTransform) field.transform = field.pcTransform;
  else if (priorTransform && !field.pcDerivedFrom) field.transform = priorTransform;
  if (field.pcEnumMap) field.enumMap = field.pcEnumMap;
}

function bindSubRepeats(subRepeats) {
  for (const [name, repeat] of Object.entries(subRepeats)) {
    if (repeat.pcArrayPath) {
      repeat.aprilArrayPath = repeat.pcArrayPath;
      delete repeat.derivedRows;
    } else if (repeat.pcDerivedRows) {
      repeat.derivedRows = repeat.pcDerivedRows;
    } else if (repeat.aprilArrayPath) {
      // PC Sch C other_expenses uses the same relative path as April.
      continue;
    } else {
      delete subRepeats[name];
    }
  }
}

function applyConceptBinding(field, concept, bindings) {
  const spec = concept ? bindings[concept] : null;
  if (!spec || typeof spec !== "object") return;
  if (field.pc == null && spec.pc != null) field.pc = spec.pc;
  // A concept can back both a value (dist_code select) and a Yes/No gate; gates take pcBoolDerivedFrom.
  const isBoolField = /^(radio-bool|checkbox)/.test(field.ftusa?.kind ?? "");
  if (field.pcDerivedFrom == null && isBoolField && spec.pcBoolDerivedFrom) field.pcDerivedFrom = spec.pcBoolDerivedFrom;
  if (field.pcDerivedFrom == null && spec.pcDerivedFrom) field.pcDerivedFrom = spec.pcDerivedFrom;
  if (field.pcTransform == null && spec.pcTransform) field.pcTransform = spec.pcTransform;
  if (field.pcEnumMap == null && spec.pcEnumMap) field.pcEnumMap = spec.pcEnumMap;
  if (field.pcConstant == null && spec.pcConstant != null) field.pcConstant = spec.pcConstant;
  // The PC answer never reveals what April's waitFor watches for (QBI keep = Yes hides #entered_qbi).
  if (spec.pcSkipWaitFor) {
    delete field.waitFor;
    delete field.waitForOnFalse;
    delete field.waitForTimeout;
  }
  // Dictionary-keyed fallback, only when nothing hand-written binds this concept.
  const keys = spec.pcKeys ?? (spec.pcKey ? [spec.pcKey] : null);
  if (keys && field.pc == null && !field.pcDerivedFrom && field.pcConstant == null && isPcKeyTransform(spec.pcKeyTransform)) {
    // One concept can cover a Yes/No gate and the amount/select it reveals; only gates get bool transforms.
    const boolField = /^(radio-bool|checkbox)/.test(field.ftusa?.kind ?? "");
    const transform = isPcKeyBoolTransform(spec.pcKeyTransform) && !boolField ? undefined : spec.pcKeyTransform;
    field.pcDerivedFrom = {
      fn: "pcKeyed",
      args: { keys, ...(transform ? { transform } : {}), ...(field.enumMap ? { enumKey: true } : {}) },
    };
  }
}

function isRepeatList(variant) {
  return Boolean(
    variant.kind === "list" ||
    variant.incomeHub ||
    variant.loop ||
    variant.pcLoop ||
    (variant.items && variant.items.source !== "item" && !variant.items.fn)
  );
}

function applyRepeat(title, variant, screenRepeat, bindings) {
  const repeat =
    inferRepeat(title, variant, null, null, screenRepeat) ||
    repeatFromItems(variant.items) ||
    repeatFromItems(variant.itemScope);
  const spec = repeat ? bindings._repeats?.[repeat] : null;
  if (!spec) return;
  // Title regexes also match the entry form ("Retirement Income") not just
  // the hub ("Your Retirement Income"). Only hubs/lists should get items.
  if (spec.pcItems && !variant.pcItems && isRepeatList(variant) && !variant.items?.fn) {
    variant.pcItems = spec.pcItems;
  }
  // Only owner-named (fn) add buttons need the PC owner; single-filer lists keep their fixed button.
  if (spec.pcLoop && !variant.pcLoop && isRepeatList(variant) && (!variant.loop || variant.loop.addButton?.fn)) {
    variant.pcLoop = spec.pcLoop;
  }
  if (spec.itemScope && variant.itemScope) {
    variant.itemScope = { ...variant.itemScope, ...spec.itemScope };
  }
  // pcArrayPath / pcDerivedRows for a screen's sub-lists live here, never in fields.json.
  for (const [name, sub] of Object.entries(spec.subRepeats ?? {})) {
    const target = variant.subRepeats?.[name];
    if (!target) continue;
    Object.assign(target, sub);
    // Derived rows built from an April-shaped PC item keep their row-relative paths (code / amt).
    if (sub.pcDerivedRows) {
      for (const field of target.fields ?? []) {
        if (field.april != null && field.pc == null) field.pc = field.april;
        if (field.transform && field.pcTransform == null) field.pcTransform = field.transform;
      }
    }
  }
  // Chooser screens (W-2) start item 0 themselves; without PC items the list loop re-adds it.
  const starts = variant.startsRepeat;
  if (starts?.items && spec.pcItems && !starts.pcItems) starts.pcItems = spec.pcItems;
  if (starts?.loop?.addButton?.fn && spec.pcLoop && !starts.pcLoop) starts.pcLoop = spec.pcLoop;
}

function bindVariant(title, variant, screenRepeat, bindings) {
  applyRepeat(title, variant, screenRepeat, bindings);
  for (const field of variant.fields ?? []) {
    if (!field?.ftusa) continue;
    applyConceptBinding(field, fieldConcept(title, variant, field, screenRepeat), bindings);
  }
  for (const repeat of Object.values(variant.subRepeats ?? {})) {
    for (const field of repeat.fields ?? []) {
      if (!field?.ftusa) continue;
      applyConceptBinding(field, fieldConcept(title, variant, field, screenRepeat), bindings);
    }
  }
  bindNode(variant, title);
}

function bindNode(node, title) {
  if (Array.isArray(node)) {
    node.forEach((child) => bindNode(child, title));
    return;
  }
  if (!node || typeof node !== "object") return;

  if (node.ftusa) bindField(node);
  if (node.subRepeats) bindSubRepeats(node.subRepeats);
  if (node.items && typeof node.items === "object" && "source" in node.items) {
    // Keep computed wrappers and visit unwraps ({source:"item", path:"items"}).
    // Only April profile arrays are swapped to the PC column.
    if (!node.items.fn && node.items.source !== "computed" && node.items.source !== "item") {
      node.items = node.pcItems ?? NO_ITEMS;
    }
  } else if (node.pcItems) {
    node.items = node.pcItems;
  }
  if (node.pcCondition !== undefined) node.condition = node.pcCondition;
  if (node.pcLoop) node.loop = { ...node.loop, ...node.pcLoop };
  if (node.pcNavButton) node.navButton = node.pcNavButton;

  for (const [key, child] of Object.entries(node)) {
    if (key === "items" || key.startsWith("pc")) continue;
    bindNode(child, title);
  }
}

export function bindPcSource(rawMapping) {
  const bindings = loadBindings();
  const copy = structuredClone(rawMapping);
  const screenRepeat = seedScreenRepeats(copy);
  for (const [title, variants] of Object.entries(copy)) {
    if (!Array.isArray(variants) || title.startsWith("_")) continue;
    for (const variant of variants) bindVariant(title, variant, screenRepeat, bindings);
  }
  return copy;
}

function activityKey(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function findSchC(profile, activity) {
  const want = activityKey(activity);
  if (!want) return null;
  return (profile.sch_c ?? []).find((b) => activityKey(b.business_activity) === want) ?? null;
}

// 2106 entry labels name the business with a suffix ("Favor Driver" -> Favor); the
// longest activity that starts the label wins so "Uber" can't claim "Uber Eats Driver".
function findSchCByLabel(profile, label) {
  const want = activityKey(label);
  if (!want) return null;
  const hits = (profile.sch_c ?? []).filter((b) => {
    const k = activityKey(b.business_activity);
    return k && (want === k || want.startsWith(`${k} `));
  });
  return hits.sort((a, b) => activityKey(b.business_activity).length - activityKey(a.business_activity).length)[0] ?? null;
}

// Attach 2106 / 8829 / Sch C-linked 1099-MISC onto the matching business so
// existing list/hub derives (vehicles, home office) see them. Does not
// rewrite PC fields into April paths.
export function normalizePcProfile(profile) {
  if (!profile || profile._source !== "proconnect") return profile;
  const out = profile;
  // April screen conditions read household.filing_status.federal.
  if (out.client?.filing_status) {
    out.household ??= {};
    out.household.filing_status ??= {};
    out.household.filing_status.federal ??= out.client.filing_status;
  }
  // Payloads saved after an earlier normalize already hold these rows; re-pushing
  // (or keeping the copies) makes FTUSA add the same vehicle once per run.
  const vehicleKey = (v) => JSON.stringify([v.description, v.date_placed_in_service, v.total_mileage, v.business_mileage, v.owner]);
  (out.sch_c ?? []).forEach((biz, i) => {
    // The engine's Your Business hub tracks completed categories per item._id; without one
    // every business shares a key and later ones skip Vehicle Expenses etc.
    biz._id ??= `pc-sch_c-${i}`;
    biz.owner ??= biz._keyed?.["sch_c.business_information.general_information.spouse"] === true ? "spouse" : "taxpayer";
  });
  for (const biz of out.sch_c ?? []) {
    const list = biz.depreciation?.vehicles_standard_mileage;
    if (Array.isArray(list)) biz.depreciation.vehicles_standard_mileage = list.filter((v, i) => list.findIndex((w) => vehicleKey(w) === vehicleKey(v)) === i);
  }
  (out.form_2106 ?? []).forEach((row, i) => {
    const biz = findSchC(out, row.activity) ?? findSchCByLabel(out, row.entry_label ?? row.occupation);
    if (!biz) return;
    biz.depreciation ??= {};
    biz.depreciation.vehicles_standard_mileage ??= [];
    const vehicle = {
      description: row.vehicle,
      date_placed_in_service: row.date_placed_in_service,
      total_mileage: row.total_mileage,
      business_mileage: row.business_mileage,
      owner: row.owner,
    };
    // pcKeyed reads ctx.item._keyed; the 2106 entry's values belong to this vehicle.
    const keyed = out.pc_items?.f2106?.[i]?._keyed;
    if (keyed) vehicle._keyed = keyed;
    if (!biz.depreciation.vehicles_standard_mileage.some((v) => vehicleKey(v) === vehicleKey(vehicle))) {
      biz.depreciation.vehicles_standard_mileage.push(vehicle);
    }
  });
  // PC expense lines with no FTUSA Business Expenses box go to FTUSA as one "Miscellaneous"
  // other expense. Car and truck only counts when no vehicle carries it on FTUSA's vehicle screens.
  for (const biz of out.sch_c ?? []) {
    const exp = biz.income_statement?.expenses;
    if (!exp) continue;
    exp._other_expenses_detail ??= exp.other_expenses ?? [];
    const hasVehicles = (biz.depreciation?.vehicles_standard_mileage?.length ?? 0) + (biz.depreciation?.vehicles_actual_expenses?.length ?? 0) > 0;
    const parts = [...exp._other_expenses_detail, ...(hasVehicles || !exp.car_and_truck_amount ? [] : [{ amount: exp.car_and_truck_amount }])];
    const total = Math.round(parts.reduce((sum, row) => sum + (Number(row.amount) || 0), 0) * 100) / 100;
    exp.other_expenses = total ? [{ description: "Miscellaneous", amount: total }] : [];
  }
  if (out.form_8829?.activity) {
    const biz = findSchC(out, out.form_8829.activity);
    if (biz) {
      biz.home_business = { is_home_business: true, ...out.form_8829 };
    }
  }
  for (const biz of out.sch_c ?? []) {
    if (Array.isArray(biz.f1099misc_forms)) biz.f1099misc_forms = uniqueMiscForms(biz.f1099misc_forms);
  }
  for (const misc of out.f1099misc ?? []) {
    const biz = findSchC(out, misc.schedule_c);
    if (!biz) continue;
    misc.owner ??= biz.owner;
    biz.f1099misc_forms ??= [];
    const key = miscFormKey(misc);
    if (!biz.f1099misc_forms.some((row) => miscFormKey(row) === key)) biz.f1099misc_forms.push(misc);
  }
  return out;
}

function miscFormKey(row) {
  return [row?.payer, row?.payer_ein, row?.box3_other_income, row?.schedule_c].join("|");
}

function uniqueMiscForms(arr) {
  const seen = new Set();
  return arr.filter((row) => {
    const key = miscFormKey(row);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
