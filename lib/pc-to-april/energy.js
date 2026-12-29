import { getByPath, money, setByPath } from "./util.js";

// April DIY / IRS 5695 Part I — profile.primary.other_deductions_and_credits.energy_credit.*
const PART_I = [
  { pc: "solar_electric_property_costs", april: "solar_electric_amt" },
  { pc: "solar_water_heating_property_costs", april: "solar_waterheater_amt" },
  { pc: "small_wind_property_costs", april: "small_wind_amt" },
  { pc: "qualified_geothermal_heat_pump_property_costs", april: "geothermal_heatpump_amt" },
  { pc: "qualified_battery_storage_technology_costs_3", april: "qualifying_battery_storage_amt", flag: "is_qualifying_battery_storage" },
  { pc: "fuel_cell_property_costs", april: "fuel_cell.qualifying_fuel_cell_amt", flag: "fuel_cell.is_qualifying_fuel_cell" },
];

function keyedAmt(pc, leaf) {
  const keyed = pc._keyed ?? {};
  const keys = [
    `credits.home.eic.${leaf}__taxpayer`,
    `credits.home.eic.${leaf}__spouse`,
    `credits.home.eic.${leaf}`,
  ];
  let total = 0;
  let found = false;
  for (const key of keys) {
    const amt = money(keyed[key] ?? getByPath(pc, key));
    if (amt != null) {
      total += amt;
      found = true;
    }
  }
  return found ? total : undefined;
}

export function convertEnergy(pc, april) {
  const existing = pc.primary?.other_deductions_and_credits?.energy_credit;
  if (existing && typeof existing === "object" && Object.keys(existing).length) {
    setByPath(april, "primary.other_deductions_and_credits.energy_credit", existing);
    return existing;
  }

  const credit = {};
  let clean = false;
  for (const row of PART_I) {
    const amt = keyedAmt(pc, row.pc);
    if (amt == null) continue;
    setByPath(credit, row.april, amt);
    if (row.flag) setByPath(credit, row.flag, amt !== 0);
    clean = true;
  }

  const kw = keyedAmt(pc, "kilowatt_capacity_of_fuel_cell_property_xx_xx");
  if (kw != null) setByPath(credit, "fuel_cell.kilowatt_capacity", kw);

  const carry = money(pc._keyed?.["credits.home.residential_clean.credit_carryover_to_2025__taxpayer"]);
  if (carry != null) credit.carryforward_amt = carry;

  const improvements = pc.credits?.improvements ?? pc.energy_improvements ?? [];
  if (improvements.length) {
    credit.energy_efficiency = {
      improvement: improvements.map((row) => ({
        improvement_type: row.improvement_type ?? row.type,
        qmid_number: row.qmid_number ?? row.qmid,
        most_expensive_amt: money(row.most_expensive_amt ?? row.cost),
        other_costs_amt: money(row.other_costs_amt),
      })),
    };
    credit.is_energy_efficient_credit = true;
  }
  if (clean) credit.is_clean_energy_credit = true;
  if (!Object.keys(credit).length) return null;
  setByPath(april, "primary.other_deductions_and_credits.energy_credit", credit);
  return credit;
}
