import { keyedByDumpId } from "./apply-rules.js";
import { clone, digitsOnly, filled, issuerAddress, money, newId, setByPath } from "./util.js";

// State & Local chunk, NY MCTD business allocation: Gross income (MCTD column), else MCTD income from books.
const MCTD_ZONES = {
  zone1: { gross: "field-OSICtrlE348-1964-label", books: "field-OSICtrlE350-1970-label" },
  zone2: { gross: "field-OSICtrlE303-1856-label", books: "field-OSICtrlE22-1862-label" },
};

const OTHER_EXP_DUMP = [
  { dumpId: "field-OSICtrlE125-712-label", description: "Dues and subscriptions" },
  { dumpId: "field-OSICtrlE128-730-label", description: "Miscellaneous" },
  { dumpId: "field-OSICtrlE66-769-label", description: "Other expenses" },
];

function activityKey(s) {
  return String(s ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function isSpouseBiz(b) {
  return b.owner === "spouse" || b._keyed?.["sch_c.business_information.general_information.spouse"] === true;
}

function findBiz(list, activity, owner) {
  const want = activityKey(activity);
  if (!want) return null;
  const hits = list.filter((b) => activityKey(b.business_activity) === want);
  if (!hits.length) return null;
  if (owner === "spouse" || owner === "SPOUSE") return hits.find(isSpouseBiz) ?? hits[0];
  if (owner === "taxpayer" || owner === "primary") return hits.find((b) => !isSpouseBiz(b)) ?? hits[0];
  return hits[0];
}

function schCHasAmounts(row) {
  const income = row.income_statement?.income ?? {};
  if (hasAmt(income.total_gross_receipts_amount, income.other_income_info?.amount)) return true;
  const exp = row.income_statement?.expenses;
  if (Array.isArray(exp?.other_expenses) && exp.other_expenses.some((r) => hasAmt(r.amount))) return true;
  if (exp && Object.values(exp).some((v) => hasAmt(v))) return true;
  return Object.entries(row._keyed ?? {}).some(([k, v]) => /income_statement|gross_receipts|expenses/.test(k) && filled(v));
}

// Hand-built sch_c[] can include empty extra tabs; pc_items is the valued dump.
function schCRows(pc) {
  const items = pc.pc_items?.sch_c ?? [];
  const extracted = pc.sch_c ?? [];
  const src = extracted.length ? extracted : items;
  const rows = src.map((row, i) => ({ ...row, _keyed: row._keyed ?? items[i]?._keyed }));
  const kept = rows.filter(schCHasAmounts);
  return kept.length ? kept : rows;
}

function findBizByLabel(list, label) {
  const want = activityKey(label);
  if (!want) return null;
  const hits = list.filter((b) => {
    const k = activityKey(b.business_activity);
    return k && (want === k || want.startsWith(`${k} `));
  });
  return hits.sort((a, b) => activityKey(b.business_activity).length - activityKey(a.business_activity).length)[0] ?? null;
}

function expenseGates(exp = {}) {
  return {
    is_marketing_and_sales_exp: hasAmt(exp.advertising_amount, exp.commissions_and_fees_amount),
    is_employees_contractors_exp: hasAmt(exp.contract_labor_amount, exp.employee_benefit_program_amount, exp.wages_amount),
    is_operational_exp: hasAmt(exp.insurance_amount, exp.office_expenses_amount, exp.supplies_expense_amount, exp.utilities_amount, exp.travel_amount, exp.meals?.other_meals_expense_amount),
    is_professional_or_office_exp: hasAmt(exp.legal_and_professional_service_amount),
    is_property_equipment_exp: hasAmt(exp.repairs_and_maintenance_amount, exp.rental?.machinery_and_equipment_rent_amount, exp.rental?.other_business_property_rent_amount, exp.interest?.mortgage_interest_paid_banks_amount, exp.interest?.other_interest_expense_amount, exp.taxes_licenses_amount),
  };
}

function hasAmt(...vals) {
  return vals.some((v) => money(v) != null && Number(v) !== 0);
}

function vehicleKey(v) {
  return JSON.stringify([v.description, v.date_placed_in_service, v.total_mileage, v.business_mileage, v.owner]);
}

function attach2106(pc, businesses) {
  (pc.form_2106 ?? []).forEach((row, i) => {
    const biz = findBiz(businesses, row.activity, row.owner) ?? findBizByLabel(businesses, row.entry_label ?? row.occupation);
    if (!biz) return;
    biz.depreciation ??= {};
    biz.depreciation.vehicles_standard_mileage ??= [];
    const vehicle = {
      description: row.vehicle,
      date_placed_in_service: row.date_placed_in_service,
      total_mileage: row.total_mileage,
      business_mileage: row.business_mileage,
      owner: row.owner,
      vehicle_info: { make: row.vehicle },
      business_use: {
        mileage_allocation_business: row.business_mileage,
        mileage_allocation_other: row.total_mileage != null && row.business_mileage != null ? Number(row.total_mileage) - Number(row.business_mileage) : undefined,
      },
    };
    const keyed = pc.pc_items?.f2106?.[i]?._keyed;
    if (keyed) vehicle._keyed = keyed;
    const v = (dumpId) => keyedByDumpId(pc, "f2106", dumpId, i);
    const parking = money(v("field-OSICtrlE39-318-label"));
    if (parking != null) vehicle.business_use.parking_tolls_and_fees_amount = parking;
    // Unchecked boxes are absent from a valued dump, so only answer when this 2106 entry was captured.
    if (keyed && Object.keys(keyed).length) {
      vehicle.business_use.is_business_vehicle_available_for_personal_use = v("OSICheckBox5-768") === true;
      vehicle.business_use.is_another_vehicle_available_for_personal_use = v("OSICheckBox6-772") !== true;
    }
    if (!biz.depreciation.vehicles_standard_mileage.some((v) => vehicleKey(v) === vehicleKey(vehicle))) {
      biz.depreciation.vehicles_standard_mileage.push(vehicle);
    }
    biz.is_business_vehicles = true;
  });
}

function attach8829(pc, businesses) {
  const form = pc.form_8829;
  if (!form?.activity) return;
  const biz = findBiz(businesses, form.activity);
  if (!biz) return;
  biz.home_business = {
    is_home_business: true,
    square_footage_used_for_business: form.business_use_area_sqft,
    square_footage_of_home: form.total_area_sqft,
    is_work_and_home_same_address: true,
    ...form,
  };
}

function mergeKeyedOtherExpenses(pc, biz, i) {
  biz.income_statement ??= {};
  biz.income_statement.expenses ??= {};
  const exp = biz.income_statement.expenses;
  const rows = Array.isArray(exp.other_expenses) ? [...exp.other_expenses] : [];
  for (const { dumpId, description } of OTHER_EXP_DUMP) {
    const amount = money(keyedByDumpId(pc, "sch_c", dumpId, i));
    if (amount == null || amount === 0) continue;
    if (rows.some((r) => String(r.description ?? "").toLowerCase() === description.toLowerCase())) continue;
    rows.push({ description, amount });
  }
  if (rows.length) exp.other_expenses = rows;
}

function collapseOtherExpenses(biz) {
  const exp = biz.income_statement?.expenses;
  if (!exp) return;
  exp._other_expenses_detail ??= exp.other_expenses ?? [];
  const hasVehicles = (biz.depreciation?.vehicles_standard_mileage?.length ?? 0) + (biz.depreciation?.vehicles_actual_expenses?.length ?? 0) > 0;
  const parts = [...(Array.isArray(exp._other_expenses_detail) ? exp._other_expenses_detail : []), ...(hasVehicles || !exp.car_and_truck_amount ? [] : [{ amount: exp.car_and_truck_amount }])];
  const total = Math.round(parts.reduce((sum, row) => sum + (Number(row.amount) || 0), 0) * 100) / 100;
  exp.other_expenses = total ? [{ description: "Miscellaneous", amount: total }] : [];
  biz.is_other_business_expenses = total > 0;
}

function attachMisc(linked, businesses) {
  const leftover = [];
  for (const form of linked ?? []) {
    const biz = findBiz(businesses, form.schedule_c, form._pcOwner);
    if (!biz) {
      leftover.push(form);
      continue;
    }
    const key = form.input_form_type === "FORM_1099NEC" ? "f1099nec_forms" : "f1099misc_forms";
    biz[key] ??= [];
    if (!biz[key].some((r) => r._id === form._id)) biz[key].push(form);
    biz.income_statement ??= {};
    biz.income_statement.income ??= {};
    biz.income_statement.income.is_1099miscnec_withholding = true;
  }
  return leftover;
}

function isSstbItem(pc, item, form, dumpId, i) {
  return item.qual_bus_inc_deduction?.qualified_business?.specified_service_trade_or_business_sstb === true
    || keyedByDumpId(pc, form, dumpId, i) === true
    || item._keyed?.[`${form}.qual_bus_inc_deduction.qualified_business.specified_service_trade_or_business_sstb`] === true;
}

function qbiWagesAmt(pc, item, form, dumpId, i) {
  return money(item.qual_bus_inc_deduction?.qualified_business?.w_2_wages_allocable_to_qualified_business_income)
    ?? money(keyedByDumpId(pc, form, dumpId, i))
    ?? money(item._keyed?.[`${form}.qual_bus_inc_deduction.qualified_business.w_2_wages_allocable_to_qualified_business_income`])
    ?? money(item._keyed?.[`${form}.qual_bus_inc_deduction.qualified_business.w_2_wages`]);
}

function qbiUbiaAmt(pc, item, form, dumpId, i) {
  return money(item.qual_bus_inc_deduction?.qualified_business?.unadjusted_basis_immediately_after_acquisition)
    ?? money(keyedByDumpId(pc, form, dumpId, i))
    ?? money(item._keyed?.[`${form}.qual_bus_inc_deduction.qualified_business.unadjusted_basis_immediately_after_acquisition`]);
}

function qbiOverrideAmt(pc, item, form, dumpId, i) {
  return money(item.qual_bus_inc_deduction?.qualified_business?.qualified_business_income_qbi_loss)
    ?? money(keyedByDumpId(pc, form, dumpId, i))
    ?? money(item._keyed?.[`${form}.qual_bus_inc_deduction.qualified_business.qualified_business_income_qbi_loss`]);
}

function applyItemQbiGates(pc, item, i, { form, sstbDumpId, wagesDumpId, ubiaDumpId, overrideDumpId, copyStatutoryWages = false }) {
  const override = qbiOverrideAmt(pc, item, form, overrideDumpId, i);
  item.is_qbi_keep = override == null;
  const patch = {};
  if (override != null) patch.qbi_income_amount = override;
  if (isSstbItem(pc, item, form, sstbDumpId, i)) patch.qbi_category = "SSTB";
  const wages = qbiWagesAmt(pc, item, form, wagesDumpId, i);
  const ubia = qbiUbiaAmt(pc, item, form, ubiaDumpId, i);
  if (wages != null) patch.qbi_wages = wages;
  if (ubia != null) patch.qbi_ubia = ubia;
  if (Object.keys(patch).length) {
    item.qualified_business_income_deduction_info = {
      ...(item.qualified_business_income_deduction_info ?? {}),
      ...patch,
    };
  }
  if (copyStatutoryWages && wages != null) {
    item.income_statement ??= {};
    item.income_statement.income ??= {};
    item.income_statement.income.total_statutory_wages_amt = wages;
  }
}

function qbiFromKeyed(pc, biz, i) {
  const keyed = biz._keyed ?? {};
  const ubia = qbiUbiaAmt(pc, biz, "sch_c", "field-OSIText91-2479-2518-2519", i);
  const wages = qbiWagesAmt(pc, biz, "sch_c", "field-OSIText206-2477-2516-2517", i);
  const income = keyed["sch_c.qual_bus_inc_deduction.qualified_business.qualified_business_income"];
  const sstb = isSstbItem(pc, biz, "sch_c", "OSICheckBox9-2485", i);
  if (income == null && ubia == null && wages == null && !sstb) return;
  biz.qualified_business_income_deduction_info = {
    qbi_category: sstb ? "SSTB" : "QBI",
    qbi_income_amount: money(income) ?? biz.income_statement?.income?.total_gross_receipts_amount,
    qbi_ubia: ubia,
    qbi_wages: wages,
  };
}

function pcBusinessAddress(row) {
  const keyed = row._keyed ?? {};
  return issuerAddress({
    street: keyed["sch_c.business_information.business_address_if.street_address"] ?? row.address?.street ?? row.address?.address_line_1 ?? row.business_address?.street,
    city: keyed["sch_c.business_information.business_address_if.city"] ?? row.address?.city ?? row.business_address?.city,
    state: keyed["sch_c.business_information.business_address_if.state"] ?? row.address?.state ?? row.business_address?.state,
    zip: keyed["sch_c.business_information.business_address_if.zip"] ?? row.address?.zip ?? row.address?.zip_code ?? row.business_address?.zip,
  });
}

export function applyQbiGates(pc, april) {
  const ti = money(pc.federal_summary?.taxable_income)
    ?? money((pc.federal_summary?.rows ?? []).find((r) => /^taxable income$/i.test(r.title ?? ""))?.amount);
  (april.form_staging_data?.schedule_c_businesses ?? []).forEach((biz, i) => {
    applyItemQbiGates(pc, biz, i, {
      form: "sch_c",
      sstbDumpId: "OSICheckBox9-2485",
      wagesDumpId: "field-OSIText206-2477-2516-2517",
      ubiaDumpId: "field-OSIText91-2479-2518-2519",
      overrideDumpId: "field-OSIText223-2475-2514-2515",
      copyStatutoryWages: true,
    });
    if (ti != null) {
      biz.qualified_business_income_deduction_info = {
        ...(biz.qualified_business_income_deduction_info ?? {}),
        taxable_income_amt: ti,
      };
    }
  });
  (april.form_staging_data?.schedule_e_items ?? []).forEach((item, i) => {
    applyItemQbiGates(pc, item, i, {
      form: "sch_e",
      sstbDumpId: "OSICheckBox5-1877",
      wagesDumpId: "field-OSIText206-1853-1888-1889",
      ubiaDumpId: "field-OSIText92-1855-1890-1891",
      overrideDumpId: "field-OSIText223-1851-1886-1887",
    });
    if (ti != null) {
      item.qualified_business_income_deduction_info = {
        ...(item.qualified_business_income_deduction_info ?? {}),
        taxable_income_amt: ti,
      };
    }
  });
}

export function convertSchC(pc, april, ids, { linkedMisc } = {}) {
  const businesses = schCRows(pc).map((row, i) => {
    const ownerId = row.owner === "spouse" || row._keyed?.["sch_c.business_information.general_information.spouse"] === true ? ids.spouse : ids.primary;
    const income = clone(row.income_statement) ?? {};
    const biz = {
      _id: row._id ?? newId("sch_c", i),
      business_code_number: row.business_code || "999000",
      name: row.business_name,
      business_description: { business_activity: row.business_activity || row.business_name },
      business_owner_or_signer: { _id: ownerId },
      identification: row.ein ? { ein_employer_identification_number: digitsOnly(row.ein) || row.ein } : undefined,
      income_statement: income,
      _keyed: row._keyed,
      owner: row.owner === "spouse" || row._keyed?.["sch_c.business_information.general_information.spouse"] === true ? "spouse" : "taxpayer",
      business_activity: row.business_activity,
    };
    if (row.ein) biz.identification = { ein_employer_identification_number: digitsOnly(row.ein) || row.ein };
    if (filled(row.is_single_member_llc)) biz.is_single_member_llc = row.is_single_member_llc;
    // PC presumes material participation unless "Did not materially participate" is checked.
    biz.is_material_participation = keyedByDumpId(pc, "sch_c", "OSICheckBox27-329", i) !== true;
    const inv = income.inventory ?? row.inventory;
    const materials = row._keyed?.["sch_c.income_statement.cost_of_goods_sold.materials_and_supplies"];
    const hasCogs = Boolean(inv || income.cost_of_goods || hasAmt(materials, inv?.materials, inv?.purchased, inv?.start, inv?.end));
    biz.is_business_cogs = hasCogs;
    if (hasCogs) {
      biz.balance_sheet = {
        asset_info: {
          inventory: {
            balance: {
              balance_at_start: inv?.start ?? 0,
              balance_at_end: inv?.end ?? 0,
            },
            inventory_purchased_during_year: inv?.purchased ?? 0,
            cost_of_materials_supplies_amount: money(materials) ?? inv?.materials,
            cost_of_labor_amount: inv?.labor,
            other_cost_amount: inv?.other,
          },
        },
      };
    }
    const addr = pcBusinessAddress(row);
    if (addr) {
      biz.address = addr;
      biz.is_work_and_home_same_address = false;
    } else {
      biz.is_work_and_home_same_address = true;
    }
    if (money(income.income?.total_gross_receipts_amount) == null) {
      const receipts = money(keyedByDumpId(pc, "sch_c", "field-OSICtrlE363-482-label", i));
      if (receipts != null) {
        income.income ??= {};
        income.income.total_gross_receipts_amount = receipts;
      }
    }
    const otherAmt = money(
      keyedByDumpId(pc, "sch_c", "field-OSICtrlE35-459-label", i)
      ?? income.income?.other_income_info?.amount
    );
    if (otherAmt != null) {
      income.income ??= {};
      income.income.other_income_info = { ...(income.income.other_income_info ?? {}), amount: otherAmt };
      biz.is_business_other_income = true;
    }
    for (const [zone, ids] of Object.entries(MCTD_ZONES)) {
      const amt = money(keyedByDumpId(pc, "sch_c", ids.gross, i)) ?? money(keyedByDumpId(pc, "sch_c", ids.books, i));
      if (amt != null) setByPath(biz, `localities.state_ny.mctd_${zone}_income_amount`, amt);
    }
    return biz;
  });

  attach2106(pc, businesses);
  attach8829(pc, businesses);
  const unattached = attachMisc(linkedMisc, businesses);
  for (const form of unattached) {
    const key = form.input_form_type === "FORM_1099NEC" ? "f1099nec_forms" : "f1099misc_forms";
    april.form_staging_data ??= {};
    april.form_staging_data[key] ??= [];
    if (!april.form_staging_data[key].some((r) => r._id === form._id)) {
      april.form_staging_data[key].push(form);
    }
  }
  businesses.forEach((biz, i) => {
    mergeKeyedOtherExpenses(pc, biz, i);
    collapseOtherExpenses(biz);
    if (biz.income_statement?.expenses) biz.income_statement.expenses = { ...biz.income_statement.expenses, ...expenseGates(biz.income_statement.expenses) };
    qbiFromKeyed(pc, biz, i);
    if (issuerAddress(pc.client?.address) && biz.home_business?.is_work_and_home_same_address) {
      biz.address = issuerAddress(pc.client.address);
    }
  });

  april.form_staging_data ??= {};
  april.form_staging_data.schedule_c_businesses = businesses;
  return businesses;
}
