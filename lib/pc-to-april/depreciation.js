import { keyedByDumpId } from "./apply-rules.js";
import { money, selectCode, usDateToIso } from "./util.js";

const F4562 = {
  description: "OSIEdit48-60",
  qeDescription: "QuickEntry-cell2-input-idx-0",
  form: "OSIEdit2-103-104",
  qeForm: "QuickEntry-cell3-input-3-idx-0",
  activity: "OSIEdit18-135",
  qeActivity: "QuickEntry-cell4-input-placeholder-idx-0",
  category: "OSIEdit4-132-133",
  qeCategory: "QuickEntry-cell5-input-28-idx-0",
  date: "OSIEdit152-139",
  qeDate: "QuickEntry-cell6-input-idx-0",
  cost: "field-OSICtrlE6-221-label",
  qeCost: "field-QuickEntry-cell7-input-idx-0-label",
  section179: "field-OSICtrlE7-227-label",
  qeSection179: "field-QuickEntry-cell8-input-idx-0-label",
  method: "OSIEdit8-233",
  amortizationCode: "OSIEdit10-244-245",
  qeMethod: "QuickEntry-cell9-input-idx-0",
  life: "OSIEdit9-237",
  prior: "field-OSICtrlE12-253-label",
  prior179: "field-OSICtrlE13-271-label",
  priorSda: "field-OSICtrlE192-265-label",
  listed: "OSICheckBox59-622",
  noEvidence: "OSICheckBox60-626",
  noWrittenEvidence: "OSICheckBox61-630",
  own: "OSICheckBox125-877",
  lease: "OSICheckBox124-873",
  suv: "OSICheckBox13-644",
  offDutyUse: "OSICheckBox65-725",
  noOtherVehicle: "OSICheckBox66-729",
  fivePercentOwner: "OSICheckBox67-733",
  policyAll: "OSICheckBox69-750",
  policyExceptCommuting: "OSICheckBox70-754",
  treatAsPersonal: "OSICheckBox71-758",
  moreThanFive: "OSICheckBox72-762",
  demonstration: "OSICheckBox73-766",
  totalMiles: "field-OSIText85-661-687-688",
  businessMiles: "field-OSIText211-659-689-690",
  commutingMiles: "field-OSIText64-669-691-692",
  forceMethod: "OSIEdit214-677",
  parking: "field-OSIText174-797-837-838",
  gas: "field-OSIText197-781-839-840",
  repairs: "field-OSIText196-783-841-842",
  tires: "field-OSIText194-785-843-844",
  insurance: "field-OSIText193-787-845-846",
  misc: "field-OSIText189-789-847-848",
  license: "field-OSIText188-791-849-850",
  propertyTax: "field-OSIText155-779-851-852",
  loanInterest: "field-OSIText187-793-853-854",
  leasePayments: "field-OSIText202-775-855-856",
  businessPct: "field-OSIText23-917-1091-1092",
  dateSold: "OSIEdit257-1424",
  salesPrice: "field-OSIText120-1452-1460-1461",
};

const POLICY_FLAGS = [
  ["is_maintains_written_policy_all_vehicles", "policyAll"],
  ["is_maintains_written_policy_prohibits_personal_use", "policyExceptCommuting"],
  ["is_treats_all_use_by_employees_as_personal_use", "treatAsPersonal"],
  ["is_more_than_five_vehicles", "moreThanFive"],
  ["is_meets_demonstration_requirements", "demonstration"],
];

const LIVES = new Set(["3", "4", "5", "6", "7", "9", "10", "12", "15", "20", "25", "27.5", "30", "39", "40"]);

function key(s) {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

// Text after "N = " in a PC select value; bare codes have none.
function selectText(v) {
  const s = String(v ?? "");
  const m = s.match(/^\s*[A-Z0-9]+\s*=\s*(.*)$/i);
  return (m ? m[1] : /[a-z]/i.test(s) ? s : "").trim();
}

function isoDate(v) {
  const iso = usDateToIso(v);
  return /^\d{4}-\d{2}-\d{2}$/.test(String(iso ?? "")) ? iso : undefined;
}

function amt(v) {
  const n = money(v);
  return n == null || n === -1 ? undefined : n;
}

function positive(...vals) {
  return vals.some((v) => (money(v) ?? 0) > 0);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function defined(obj) {
  for (const k of Object.keys(obj)) {
    if (obj[k] === undefined) delete obj[k];
    else if (obj[k] && typeof obj[k] === "object" && !Array.isArray(obj[k])) {
      defined(obj[k]);
      if (!Object.keys(obj[k]).length) delete obj[k];
    }
  }
  return obj;
}

function formKind(v) {
  const text = selectText(v);
  if (/schedule\s*e|rental/i.test(text)) return "E";
  if (/schedule\s*c\b/i.test(text)) return "C";
  if (text) return null;
  // PC 4562 Form list: 2 = Schedule C, 3 = Schedule E (rental).
  const code = String(selectCode(v) ?? "").trim();
  return code === "3" ? "E" : code === "2" ? "C" : null;
}

function pickTarget(list, activity, namesOf) {
  if (!list.length) return null;
  const want = key(activity);
  if (want) {
    const exact = list.find((x) => namesOf(x).some((n) => key(n) === want));
    if (exact) return exact;
    if (/^\d+$/.test(want) && Number(want) >= 1 && Number(want) <= list.length) return list[Number(want) - 1];
    const partial = list.filter((x) => namesOf(x).some((n) => {
      const k = key(n);
      return k && (` ${k} `.includes(` ${want} `) || ` ${want} `.includes(` ${k} `));
    }));
    if (partial.length === 1) return partial[0];
  }
  return list.length === 1 ? list[0] : null;
}

const bizNames = (b) => [b.business_activity, b.business_description?.business_activity, b.name].filter(Boolean);
const rentalNames = (r) => [r.rental_name, r.address?.address_line_1].filter(Boolean);

function lifeValue(n) {
  const s = n == null ? "" : String(Number(n));
  return LIVES.has(s) ? `VALUE_${s.replace(".", "_")}` : undefined;
}

// PC method list text, e.g. "57 = MACRS 7-year % Office Furniture", "85 = MACRS 27.5-year SL Residential Rental".
function methodInfo(methodRaw, lifeRaw) {
  const s = selectText(methodRaw) || String(methodRaw ?? "");
  if (String(selectCode(methodRaw) ?? "").trim() === "99" || /land|no depreciation/i.test(s)) return null;
  const textLife = s.match(/(\d+(?:\.\d+)?)\s*-?\s*y(?:ea)?r/i)?.[1];
  const depreciable_life = lifeValue(money(lifeRaw)) ?? lifeValue(textLife);
  const years = Number(depreciable_life?.replace("VALUE_", "").replace("_", "."));
  let depreciation_method;
  if (/\bADS\b|alternative/i.test(s)) depreciation_method = "ADS";
  else if (/\bSL\b|straight/i.test(s)) depreciation_method = "SL";
  else if (/150/.test(s)) depreciation_method = "DB150";
  else if (/200/.test(s)) depreciation_method = "DB200";
  else if (/MACRS/i.test(s) && /%/.test(s) && years) depreciation_method = years >= 15 && years <= 20 ? "DB150" : years <= 10 ? "DB200" : undefined;
  let convention;
  if (/mid-?quarter|\bMQ\b/i.test(s)) convention = "MQ";
  else if (/mid-?month|\bMM\b|residential|real property|building/i.test(s) || years >= 27.5) convention = "MM";
  else if (/MACRS/i.test(s)) convention = "HY";
  return { depreciation_method, depreciable_life, convention };
}

// PC leaves business percentage blank for 100% business use.
function businessUsePct(raw, { miles } = {}) {
  const n = money(raw);
  if (n != null && n > 0) {
    if (n <= 1) return round2(n * 100);
    if (n <= 100) return n;
  }
  if (miles?.total > 0 && miles.business != null) return round2((miles.business / miles.total) * 100);
  return 100;
}

function isVehicle(v) {
  const cat = selectText(v(F4562.category) ?? v(F4562.qeCategory));
  if (/auto|vehicle|\bcar\b|truck|\bvan\b/i.test(cat) || /\bauto|vehicle|truck/i.test(selectText(v(F4562.method)))) return true;
  if (cat) return false;
  return positive(
    v(F4562.totalMiles), v(F4562.businessMiles), v(F4562.gas), v(F4562.repairs), v(F4562.tires),
    v(F4562.insurance), v(F4562.license), v(F4562.propertyTax), v(F4562.loanInterest), v(F4562.leasePayments),
  ) || [F4562.own, F4562.lease, F4562.suv].some((id) => v(id) === true);
}

function readRow(pc, i, { schE }) {
  const v = (id) => keyedByDumpId(pc, "f4562", id, i);
  const captured = Object.keys(pc.pc_items?.f4562?.[i]?._keyed ?? {}).length > 0;
  const method = methodInfo(v(F4562.method) ?? v(F4562.qeMethod), v(F4562.life));
  if (method === null) return null;
  const description = v(F4562.description) ?? v(F4562.qeDescription);
  const cost = amt(v(F4562.cost)) ?? amt(v(F4562.qeCost));
  const vehicle = isVehicle(v);
  const totalMiles = money(v(F4562.totalMiles));
  const businessMiles = money(v(F4562.businessMiles));
  const commutingMiles = money(v(F4562.commutingMiles));
  const priorParts = [v(F4562.prior), v(F4562.prior179), v(F4562.priorSda)].map(amt).filter((n) => n != null);
  const salesPrice = money(v(F4562.salesPrice));
  const base = {
    description: description != null ? String(description) : undefined,
    date_placed_in_service: isoDate(v(F4562.qeDate)) ?? isoDate(v(F4562.date)),
    cost_of_asset_amt: cost,
    elected_section_179_amt: amt(v(F4562.section179)) ?? amt(v(F4562.qeSection179)),
    accumulated_depreciation_amt: priorParts.length ? round2(priorParts.reduce((a, b) => a + b, 0)) : undefined,
    ...method,
    // PC's own wording (category / method / amortization code section), so FTUSA can pick the asset
    // category and type by keyword (Buildings + "Residential Rental" → Real Estate / Residential rental).
    asset_category_description: selectText(v(F4562.category) ?? v(F4562.qeCategory)) || undefined,
    depreciation_method_description: selectText(v(F4562.method) ?? v(F4562.qeMethod)) || undefined,
    amortization_code_section: selectText(v(F4562.amortizationCode)) || undefined,
    date_of_disposition: isoDate(v(F4562.dateSold)),
    // Sch E assets: PC "-1 = none" sales price means 0.
    sales_price_amt: salesPrice === -1 ? (schE && !vehicle ? 0 : undefined) : salesPrice,
  };
  if (!vehicle) {
    if (base.cost_of_asset_amt == null && !base.description) return null;
    return {
      vehicle: false,
      captured,
      v,
      data: defined({
        ...base,
        business_use_percent: businessUsePct(v(F4562.businessPct)),
        is_listed_property: captured ? v(F4562.listed) === true : undefined,
      }),
    };
  }
  const force = String(selectCode(v(F4562.forceMethod)) ?? "").trim();
  const actualExpenses = [F4562.gas, F4562.repairs, F4562.tires, F4562.insurance, F4562.misc, F4562.license, F4562.leasePayments]
    .map((id) => amt(v(id)))
    .filter((n) => n != null);
  const otherActual = actualExpenses.length ? round2(actualExpenses.reduce((a, b) => a + b, 0)) : undefined;
  const standard = force === "2" || (force !== "1" && cost == null && otherActual == null && (totalMiles ?? 0) > 0);
  const businessUse = {
    parking_tolls_and_fees_amount: amt(v(F4562.parking)),
    ...(captured
      ? {
          is_business_vehicle_available_for_personal_use: v(F4562.offDutyUse) === true,
          is_another_vehicle_available_for_personal_use: v(F4562.noOtherVehicle) !== true,
          is_five_percent_owner_or_related_person: v(F4562.fivePercentOwner) === true,
          is_evidence_to_support_mileage_deduction_exists: v(F4562.noEvidence) !== true,
          is_written_evidence_mileage_deduction: v(F4562.noEvidence) !== true && v(F4562.noWrittenEvidence) !== true,
        }
      : {}),
  };
  if (standard) {
    return {
      vehicle: "standard",
      captured,
      v,
      data: defined({
        description: base.description,
        vehicle_info: { make: base.description },
        date_placed_in_service: base.date_placed_in_service,
        total_mileage: totalMiles,
        business_mileage: businessMiles,
        business_use: {
          mileage_allocation_business: businessMiles,
          mileage_allocation_commuting: commutingMiles,
          mileage_allocation_other: totalMiles != null && businessMiles != null
            ? Math.max(0, totalMiles - businessMiles - (commutingMiles ?? 0))
            : undefined,
          ...businessUse,
        },
      }),
    };
  }
  return {
    vehicle: "actual",
    captured,
    v,
    data: defined({
      ...base,
      vehicle_info: { make: base.description },
      business_use_percent: businessUsePct(v(F4562.businessPct), { miles: { total: totalMiles, business: businessMiles } }),
      auto_loan_interest_paid_amt: amt(v(F4562.loanInterest)),
      personal_property_taxes_paid_amt: amt(v(F4562.propertyTax)),
      other_actual_expenses_amt: otherActual,
      business_use: businessUse,
    }),
  };
}

function sameVehicle(a, b) {
  const da = isoDate(a.date_placed_in_service) ?? a.date_placed_in_service;
  const db = isoDate(b.date_placed_in_service) ?? b.date_placed_in_service;
  const na = key(a.description ?? a.vehicle_info?.make);
  const nb = key(b.description ?? b.vehicle_info?.make);
  if (na && nb) return na === nb && (!da || !db || da === db);
  return Boolean(da && db && da === db);
}

function fillMissing(target, src) {
  for (const [k, val] of Object.entries(src)) {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      target[k] ??= {};
      if (typeof target[k] === "object") fillMissing(target[k], val);
    } else if (target[k] == null || target[k] === "") {
      target[k] = val;
    }
  }
}

function listAt(obj, name) {
  if (!Array.isArray(obj[name])) obj[name] = [];
  return obj[name];
}

function attachVehicle(dep, row) {
  listAt(dep, "vehicles_standard_mileage");
  const existing = dep.vehicles_standard_mileage.find((x) => sameVehicle(x, row.data));
  if (existing) {
    // Form 2106 already built this vehicle as standard mileage; keep that method, add 4562 details.
    const { business_use, date_placed_in_service, description } = row.data;
    fillMissing(existing, defined({ business_use, date_placed_in_service, description }));
    return;
  }
  const list = row.vehicle === "standard" ? "vehicles_standard_mileage" : "vehicles_actual_expenses";
  listAt(dep, list);
  if (dep[list].some((x) => sameVehicle(x, row.data) && x.cost_of_asset_amt === row.data.cost_of_asset_amt)) return;
  dep[list].push(row.data);
}

function applyPolicyFlags(dep, rows) {
  const captured = rows.filter((r) => r.vehicle && r.captured);
  if (!captured.length) return;
  for (const [flag, id] of POLICY_FLAGS) {
    dep[flag] = Boolean(dep[flag]) || captured.some((r) => r.v(F4562[id]) === true);
  }
}

function vehicleCount(biz) {
  return (biz.depreciation?.vehicles_standard_mileage?.length ?? 0) + (biz.depreciation?.vehicles_actual_expenses?.length ?? 0);
}

// sch_c.js folds car_and_truck_amount into Other Expenses when a business had no vehicles; once 4562
// vehicles carry the expenses, keep it out so FTUSA doesn't count it twice.
function unfoldCarAndTruck(biz) {
  const exp = biz.income_statement?.expenses;
  if (!exp?.car_and_truck_amount || !Array.isArray(exp._other_expenses_detail)) return;
  const total = round2(exp._other_expenses_detail.reduce((sum, r) => sum + (Number(r.amount) || 0), 0));
  exp.other_expenses = total ? [{ description: "Miscellaneous", amount: total }] : [];
  if (total > 0) biz.is_other_business_expenses = true;
  else delete biz.is_other_business_expenses;
}

function hasVehicleExpenseData(row) {
  const d = row.data;
  return d.other_actual_expenses_amt != null || d.auto_loan_interest_paid_amt != null || d.personal_property_taxes_paid_amt != null
    || d.business_use?.parking_tolls_and_fees_amount != null || d.business_use?.mileage_allocation_business != null;
}

function sameAsset(a, b) {
  return key(a.description) === key(b.description) && (a.cost_of_asset_amt ?? null) === (b.cost_of_asset_amt ?? null);
}

// Sch E assets that sch_e.js already built from the same 4562 row.
function findSchEAsset(rentals, data) {
  for (const item of rentals) {
    const idx = (item.depreciation?.assets ?? []).findIndex((a) => sameAsset(a, data));
    if (idx >= 0) return { item, idx };
  }
  return null;
}

export function convertDepreciation(pc, april) {
  const rows = pc.pc_items?.f4562 ?? [];
  if (!rows.length) return april;
  const fsd = april.form_staging_data ?? {};
  const businesses = fsd.schedule_c_businesses ?? [];
  const rentals = fsd.schedule_e_items ?? [];
  const byTarget = new Map();
  const removedSchE = new Set();

  rows.forEach((_, i) => {
    const v = (id) => keyedByDumpId(pc, "f4562", id, i);
    const kind = formKind(v(F4562.form) ?? v(F4562.qeForm));
    if (!kind) return;
    const activity = v(F4562.activity) ?? v(F4562.qeActivity);
    const row = readRow(pc, i, { schE: kind === "E" });
    if (!row) return;

    if (kind === "C") {
      const biz = pickTarget(businesses, activity, bizNames);
      if (!biz) return;
      const hadVehicles = vehicleCount(biz) > 0;
      biz.depreciation ??= {};
      if (row.vehicle) {
        attachVehicle(biz.depreciation, row);
        biz.is_business_vehicles = true;
        if (!hadVehicles && hasVehicleExpenseData(row)) unfoldCarAndTruck(biz);
      } else {
        listAt(biz.depreciation, "assets");
        if (!biz.depreciation.assets.some((a) => sameAsset(a, row.data))) biz.depreciation.assets.push(row.data);
        biz.is_business_depreciable_assets = true;
      }
      if (!byTarget.has(biz)) byTarget.set(biz, []);
      byTarget.get(biz).push(row);
      return;
    }

    const prior = findSchEAsset(rentals, row.data);
    // Rentals with no activity link: a building asset is often described by the property's own name.
    const item = prior?.item
      ?? pickTarget(rentals, activity, rentalNames)
      ?? (key(activity) ? null : rentals.find((r) => rentalNames(r).some((n) => key(n) && key(n) === key(row.data.description))));
    if (!item) return;
    item.depreciation ??= {};
    if (row.vehicle) {
      if (prior) {
        item.depreciation.assets.splice(prior.idx, 1);
        removedSchE.add(item);
      }
      attachVehicle(item.depreciation, row);
      item.is_rental_vehicles = true;
    } else if (prior) {
      Object.assign(prior.item.depreciation.assets[prior.idx], row.data);
    } else {
      listAt(item.depreciation, "assets").push(row.data);
      item.is_business_depreciable_assets = true;
    }
    if (!byTarget.has(item)) byTarget.set(item, []);
    byTarget.get(item).push(row);
  });

  // An emptied assets array still opens FTUSA's rental Depreciable Assets (it checks != null).
  for (const item of removedSchE) {
    if (item.depreciation.assets?.length) continue;
    delete item.depreciation.assets;
    delete item.is_business_depreciable_assets;
  }
  for (const [target, targetRows] of byTarget) applyPolicyFlags(target.depreciation, targetRows);
  return april;
}
