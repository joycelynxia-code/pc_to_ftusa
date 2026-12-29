import { convert } from "./index.js";
import { digitsOnly, getByPath, money, pcRelationship, selectCode, usDateToIso, zip5 } from "./util.js";

const BOX12 = new Set([
  ..."ABCDEFGHJKLMNPQRSTVWYZ",
  "AA", "BB", "DD", "EE", "FF", "HH",
]);
const REL = new Set([
  "AUNT", "BROTHER", "BROTHER_IN_LAW", "DAUGHTER", "DAUGHTER_IN_LAW", "EX_SPOUSE",
  "FATHER_IN_LAW", "FOSTER_CHILD", "GRANDCHILD", "GRANDPARENT", "HALF_BROTHER",
  "HALF_SISTER", "MOTHER_IN_LAW", "NEPHEW", "NIECE", "PARENT", "SISTER",
  "SISTER_IN_LAW", "SON", "SON_IN_LAW", "SPOUSE", "STEP_BROTHER", "STEP_CHILD",
  "STEP_PARENT", "STEP_SISTER", "UNCLE", "OTHER",
]);
const FILING = { MFJ: "MFJ", MFS: "MFS", HOH: "HOH", SINGLE: "SINGLE", QSS: "QW", QW: "QW" };

function prune(v) {
  if (v == null || v === "") return undefined;
  if (Array.isArray(v)) {
    const a = v.map(prune).filter((x) => x !== undefined);
    return a.length ? a : undefined;
  }
  if (typeof v === "object") {
    const o = {};
    for (const [k, val] of Object.entries(v)) {
      const p = prune(val);
      if (p !== undefined) o[k] = p;
    }
    return Object.keys(o).length ? o : undefined;
  }
  return v;
}

function num(v) {
  return money(v);
}

function ssn(v) {
  const d = digitsOnly(v);
  return d?.length === 9 ? d : undefined;
}

function phone(v) {
  const d = digitsOnly(v);
  if (!d || d.length !== 10) return undefined;
  return /^[2-9]/.test(d) ? d : undefined;
}

function ein(v) {
  const d = digitsOnly(v);
  return d?.length === 9 ? d : undefined;
}

function isoDate(v) {
  if (v == null || v === "") return undefined;
  const s = String(v).replace(/^-/, "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const us = usDateToIso(s);
  return /^\d{4}-\d{2}-\d{2}$/.test(String(us)) ? us : undefined;
}

function address(src = {}) {
  const state = selectCode(src.state);
  const line1 = src.address_line_1 ?? src.street;
  const zip = zip5(src.zip_code ?? src.zip);
  if (!line1 && !src.city && !state && !zip) return undefined;
  return {
    country: "US",
    addressLine1: line1,
    city: src.city,
    state,
    zipCode: zip,
  };
}

function ownerIsSpouse(row, ids) {
  const rec = row?.input_form_addressing_info?.recipients ?? row?.w2_info?.input_form_addressing_info?.recipients ?? [];
  return rec.some((r) => r?._id && r._id === ids.spouse);
}

function personBucket(row, ids, out) {
  return ownerIsSpouse(row, ids) ? out.spouse : out.primary;
}

function mapW2(job, i) {
  const info = job.w2_info ?? {};
  const issuer = info.input_form_addressing_info?.issuer ?? {};
  const codes = (info.box12_info ?? [])
    .map((r, j) => {
      const code = String(r?.code ?? "").toUpperCase();
      const amount = num(r?.amount);
      if (!BOX12.has(code) || amount == null) return undefined;
      return { id: `${job._id ?? `pc-w2-${i}`}-c${j}`, code, amount };
    })
    .filter(Boolean)
    .slice(0, 4);
  const otherItems = (info.box14_info ?? [])
    .map((r, j) => {
      const amount = num(r?.amount);
      if (!r?.description && amount == null) return undefined;
      return { id: `${job._id ?? `pc-w2-${i}`}-o${j}`, description: r.description, amount };
    })
    .filter(Boolean)
    .slice(0, 2);
  const states = info.state_input_form_info ?? [];
  const locals = info.locality_info ?? [];
  const n = Math.max(states.length, locals.length, states.length || locals.length ? 1 : 0);
  const stateAndLocalTaxItems = [];
  for (let j = 0; j < Math.min(n, 2); j++) {
    const st = states[j] ?? {};
    const loc = locals[j] ?? {};
    stateAndLocalTaxItems.push({
      id: `${job._id ?? `pc-w2-${i}`}-sl${j}`,
      stateAbbreviation: selectCode(st.state),
      stateEmployerIdNumber: st.issuer_state_id_number,
      stateWages: num(st.state_amount ?? st.state_wages),
      stateIncomeTax: num(st.state_tax_withheld),
      localWages: num(loc.local_amount),
      localIncomeTax: num(loc.local_tax_withheld),
      localName: loc.locality_raw_name ?? loc.locality_name,
    });
  }
  return {
    id: job._id ?? `pc-w2-${i}`,
    employer: {
      name: issuer.name,
      EIN: ein(issuer.tin_tax_identification_number),
      address: address(issuer.address),
    },
    w2: {
      wages: num(info.wages),
      federalIncomeTaxWithheld: num(info.fit_withheld),
      socialSecurityWages: num(info.social_security_wages),
      socialSecurityTaxWithheld: num(info.social_security_tax_withheld),
      medicareWages: num(info.medicare_wages),
      medicareWagesTaxWithheld: num(info.medicare_tax_withheld),
      socialSecurityTips: num(info.social_security_tips),
      allocatedTips: num(info.allocated_tips),
      dependentCareBenefits: num(info.dependent_care_benefits),
      nonqualifiedPlans: num(info.nonqualified_plans),
      codes,
      checkboxes: {
        isRetirementPlan: info.is_retirement_plan === true ? true : undefined,
        isStatutoryEmployee: info.is_statutory_employee === true ? true : undefined,
        isThirdPartySickPay: info.is_third_party_sick_pay === true ? true : undefined,
      },
      otherItems,
      stateAndLocalTaxItems,
    },
  };
}

function mapInt(row, i) {
  return {
    id: row._id ?? `pc-int-${i}`,
    payerName: row.input_form_addressing_info?.issuer?.name,
    payerTIN: ein(row.input_form_addressing_info?.issuer?.tin_tax_identification_number),
    interestIncome: num(row.interest_income_amount),
    earlyWithdrawalPenalty: num(row.early_withdrawal_penalty_amount),
    interestOnUSSavingsBondAndTreasuryObligations: num(row.interest_on_us_savings_bonds_and_treasury_obligations_amount),
    federalIncomeTaxWithheld: num(row.federal_income_tax_withheld_amount),
    taxExemptInterest: num(row.tax_exempt_interest_amount),
    specifiedPrivateActivityBondInterest: num(row.specified_private_activity_bond_interest_amount),
  };
}

function mapDiv(row, i) {
  return {
    id: row._id ?? `pc-div-${i}`,
    payerName: row.input_form_addressing_info?.issuer?.name,
    payerTIN: ein(row.input_form_addressing_info?.issuer?.tin_tax_identification_number),
    totalOrdinaryDividends: num(row.ordinary_dividends_amount),
    qualifiedDividends: num(row.qualified_dividends_amount),
    totalCapitalGainDistribution: num(row.total_capital_gain_dist_amount ?? row.capital_gain_distributions_amount),
    federalIncomeTaxWithheld: num(row.federal_income_tax_withheld_amount),
    foreignTaxPaid: num(row.foreign_tax_paid_amount),
  };
}

function mapMisc(row, i) {
  const other = num(row.other_income_amount ?? row.box3_other_income);
  const rents = num(row.rents_amount);
  const royalties = num(row.royalties_amount);
  const fit = num(row.federal_income_tax_withheld_amount ?? row.fit_withheld);
  if (other == null && rents == null && royalties == null && fit == null) return undefined;
  return {
    id: row._id ?? `pc-misc-${i}`,
    payerName: row.input_form_addressing_info?.issuer?.name ?? row.payer,
    payerTIN: ein(row.input_form_addressing_info?.issuer?.tin_tax_identification_number ?? row.payer_ein),
    otherIncome: other,
    rents,
    royalties,
    federalIncomeTaxWithheld: fit,
  };
}

function map8949(item, i) {
  const info = item.f1099b_info ?? item;
  const proceeds = num(info.proceeds);
  const costBasis = num(info.cost_or_other_basis);
  if (proceeds == null && costBasis == null) return undefined;
  const acquired = String(info.purchase_date_or_various ?? "").toUpperCase();
  const various = !acquired || acquired === "VARIOUS";
  const box = String(info.applicable_checkbox_on_form_8949 ?? "").toUpperCase();
  return {
    id: item._id ?? `pc-b-${i}`,
    documentId: info.input_form_addressing_info?.issuer?.name,
    reportingAndHoldingInfo: /^[A-L]$/.test(box) ? box : undefined,
    propertyDescription: info.description_of_property,
    isReportingASingleDatePurchase: various ? false : true,
    acquisitionDate: various ? undefined : isoDate(info.purchase_date_or_various),
    dispositionDate: isoDate(info.date_sold_or_disposed),
    proceeds,
    costBasis,
    adjustmentAmount: num(info.wash_sale_loss_disallowed),
  };
}

function parseVehicle(description) {
  const parts = String(description ?? "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return {};
  if (/^\d{4}$/.test(parts[0])) {
    return { year: parts[0], make: parts[1], model: parts.slice(2).join(" ") || undefined };
  }
  return { make: parts[0], model: parts.slice(1).join(" ") || undefined };
}

function mapVehicle(v, id) {
  const biz = num(v.business_mileage ?? v.business_use?.mileage_allocation_business);
  const total = num(v.total_mileage);
  const other = num(v.business_use?.mileage_allocation_other) ?? (total != null && biz != null ? total - biz : undefined);
  return {
    id,
    ...parseVehicle(v.description ?? v.vehicle_info?.make),
    dateInService: isoDate(v.date_placed_in_service),
    milesDroveBusiness: biz,
    milesDroveOther: other,
    isVehicleAvailableForPersonalUse: v.business_use?.is_business_vehicle_available_for_personal_use,
    isVehicleOtherVehicleAvailable: v.business_use?.is_another_vehicle_available_for_personal_use,
  };
}

function mapSchC(biz, i) {
  const income = biz.income_statement?.income ?? {};
  const exp = biz.income_statement?.expenses ?? {};
  const home = biz.home_business ?? {};
  const vehicles = (biz.depreciation?.vehicles_standard_mileage ?? []).map((v, j) => mapVehicle(v, `${biz._id ?? `pc-sch_c-${i}`}-veh-${j}`));
  const details = Array.isArray(exp._other_expenses_detail) && exp._other_expenses_detail.length
    ? exp._other_expenses_detail
    : exp.other_expenses;
  const transactions = (details ?? [])
    .map((r, j) => {
      const amount = num(r?.amount);
      if (amount == null && !r?.description) return undefined;
      return { id: `${biz._id ?? `pc-sch_c-${i}`}-exp-${j}`, description: r.description, amount };
    })
    .filter(Boolean);
  const cogs = biz.balance_sheet?.asset_info?.inventory;
  return {
    id: biz._id ?? `pc-sch_c-${i}`,
    EIN: ein(biz.identification?.ein_employer_identification_number),
    name: biz.name,
    description: biz.business_description?.business_activity ?? biz.business_activity,
    address: address(biz.address),
    scheduleC: {
      businessCode: biz.business_code_number,
      isMaterialParticipation: biz.is_material_participation === true ? true : undefined,
      incomeGrossReceiptsOrSales: num(income.total_gross_receipts_amount),
      incomeOtherIncome: num(income.other_income_info?.amount),
      expensesAdvertising: num(exp.advertising_amount),
      expensesCommissionsAndFees: num(exp.commissions_and_fees_amount),
      expensesContractLabor: num(exp.contract_labor_amount),
      expensesEmployeeBenefitPrograms: num(exp.employee_benefit_program_amount),
      expensesInsurance: num(exp.insurance_amount),
      expensesInterestMortgage: num(exp.interest?.mortgage_interest_paid_banks_amount),
      expensesInterestOther: num(exp.interest?.other_interest_expense_amount),
      expensesLegalAndProfessionalServices: num(exp.legal_and_professional_service_amount),
      expensesOffice: num(exp.office_expenses_amount),
      expensesRentOrLeaseVehiclesMachinery: num(exp.rental?.machinery_and_equipment_rent_amount),
      expensesRentOrLeaseOtherProperty: num(exp.rental?.other_business_property_rent_amount),
      expensesRepairsAndMaintenance: num(exp.repairs_and_maintenance_amount),
      expensesSupplies: num(exp.supplies_expense_amount),
      expensesTaxesAndLicenses: num(exp.taxes_licenses_amount),
      expensesTravel: num(exp.travel_amount),
      expensesDeductibleMeals: num(exp.meals?.other_meals_expense_amount),
      expensesUtilities: num(exp.utilities_amount),
      expensesWages: num(exp.wages_amount),
      isExpensesIsBusinessUseOfHome: home.is_home_business === true ? true : undefined,
      squareFootageUsedForBusiness: num(home.square_footage_used_for_business ?? home.business_use_area_sqft),
      squareFootageOfHome: num(home.square_footage_of_home ?? home.total_area_sqft),
      incomeCostOfGoodsInventoryBeginning: num(cogs?.balance?.balance_at_start),
      incomeCostOfGoodsInventoryEnd: num(cogs?.balance?.balance_at_end),
      incomeCostOfGoodsPurchasesLessCost: num(cogs?.inventory_purchased_during_year),
      incomeCostOfGoodsMaterialsSupplies: num(cogs?.cost_of_materials_supplies_amount),
      incomeCostOfGoodsLaborCost: num(cogs?.cost_of_labor_amount),
      incomeCostOfGoodsOtherCosts: num(cogs?.other_cost_amount),
      vehicles,
      transactions,
    },
  };
}

function mapDependent(d, i, pcDep) {
  const rel = pcRelationship(pcDep?.relationship ?? d.relationship_to_filer);
  const months = pcDep?.months_lived_at_home ?? d.dependent_info?.qualifiers?.number_months_living_with_taxpayer;
  return {
    id: d._id ?? `pc-dep-${i}`,
    firstName: d.basic_info?.name?.first_name,
    lastName: d.basic_info?.name?.last_name,
    middleName: d.basic_info?.name?.middle_name,
    birthDate: d.basic_info?.age?.birth_date,
    socialSecurityNumber: ssn(d.identification?.ssn_social_security_number ?? pcDep?.ssn),
    relationshipToTaxpayer: REL.has(rel) ? rel : rel ? "OTHER" : undefined,
    numberOfMonthsLivingWithTaxpayer: typeof months === "number" ? months : Number(months) || undefined,
  };
}

function basicInfo(person, { primary, filingStatus, hasDependents } = {}) {
  const addr = person.address?.residency_address;
  return {
    firstName: person.basic_info?.name?.first_name,
    middleName: person.basic_info?.name?.middle_name,
    lastName: person.basic_info?.name?.last_name,
    birthDate: person.basic_info?.age?.birth_date,
    socialSecurityNumber: ssn(person.identification?.ssn_social_security_number),
    occupation: person.basic_info?.occupation,
    phoneNumber: primary ? phone(person.basic_info?.contact_info?.phone_number) : undefined,
    homeAddress: primary ? address(addr) : undefined,
    isMarriedOnFinalDayOfTaxYear: primary ? filingStatus === "MFJ" || filingStatus === "MFS" : undefined,
    isPlanningToFileJointReturn: primary ? filingStatus === "MFJ" : undefined,
    isHaveDependents: primary ? hasDependents : undefined,
  };
}

function lifeEvents(used = {}, pc = {}) {
  return {
    incomeCategories: {
      isWorkedSalariedOrHourlyJob: used.is_wages_selected === true,
      isHadInvestmentIncome: used.is_investment_income_selected === true,
      isReceivedRetirementIncome: used.is_retirement_distributions_1099r_selected === true,
      isReceivedSocialSecurityIncome: used.is_social_security_income_selected === true,
      isHadUnemploymentIncome: used.is_unemployment_selected === true,
      isHadOtherIncome: used.is_other_income_selected === true || (pc.f1099misc ?? []).some((m) => money(m.box3_other_income) != null),
    },
    deductionCategories: {
      isMadePaymentsOnStudentLoan: used.is_student_loan_expenses_selected === true,
      isContributedToIRA: used.is_ira_contributions_selected === true,
      isContributedToSEPOrSIMPLEIRA: used.is_sep_simple_plan_selected === true,
    },
    sectionsUsed: {
      isSelfEmploymentSelected: used.is_self_employment_selected === true,
      isEducationalExpensesSelected: used.is_educational_expenses_selected === true,
      isCharitableContributionsSelected: used.is_charitable_contributions_selected === true,
      isAlimonyPaidSelected: used.is_alimony_paid_selected === true,
      isAlimonyReceivedSelected: used.is_alimony_received_selected === true,
      isDependentCareExpensesSelected: used.is_dependent_care_expenses_selected === true,
      isEducatorExpensesSelected: used.is_educator_expenses_selected === true,
      isEnergyCredit: used.is_energy_credit === true,
      isHsaSelected: used.is_hsa_selected === true,
      isK1Selected: used.is_k1_selected === true,
      isMedicalDentalExpensesSelected: used.is_medical_dental_expenses_selected === true,
      isMortgageExpensesSelected: used.is_mortgage_expenses_selected === true,
      isPtcSelected: used.is_ptc_selected === true,
      isRealEstatePersonalPropTaxesSelected: used.is_real_estate_personal_prop_taxes_selected === true,
      isStateRefund1099g: used.is_state_refund_1099g === true,
    },
  };
}

function collectMisc(april) {
  const nested = [];
  for (const biz of april.form_staging_data?.schedule_c_businesses ?? []) {
    nested.push(...(biz.f1099misc_forms ?? []));
  }
  return [...(april.form_staging_data?.f1099misc_forms ?? []), ...nested];
}

export function toDataIn(pcProfile) {
  const pc = pcProfile?.profile ?? pcProfile;
  const april = convert(pc);
  const ids = { primary: april.primary?._id, spouse: april.spouse?._id };
  const filingStatus = FILING[getByPath(april, "household.filing_status.federal")] ?? getByPath(april, "household.filing_status.federal");
  const hasSpouse = Boolean(april.spouse?.basic_info?.name?.last_name || april.spouse?.identification?.ssn_social_security_number);
  const deps = april.related_parties ?? [];
  const out = { primary: {}, spouse: {} };

  for (const [i, job] of (april.form_staging_data?.jobs ?? []).entries()) {
    const bucket = personBucket(job.w2_info ?? job, ids, out);
    bucket.employment ??= { jobs: [] };
    bucket.employment.jobs.push(mapW2(job, i));
  }
  for (const [i, row] of (april.form_staging_data?.interest_income?.f1099int_forms ?? []).entries()) {
    const bucket = personBucket(row, ids, out);
    bucket.investmentIncome ??= {};
    bucket.investmentIncome.interestIncomeForms1099INT ??= [];
    bucket.investmentIncome.interestIncomeForms1099INT.push(mapInt(row, i));
  }
  for (const [i, row] of (april.form_staging_data?.dividend_income?.f1099div_forms ?? []).entries()) {
    const bucket = personBucket(row, ids, out);
    bucket.investmentIncome ??= {};
    bucket.investmentIncome.dividendsAndDistributionsForms1099DIV ??= [];
    bucket.investmentIncome.dividendsAndDistributionsForms1099DIV.push(mapDiv(row, i));
  }
  for (const [i, item] of (april.form_staging_data?.capital_gain_loss?.capital_gain_loss_items?.investment_gain_loss ?? []).entries()) {
    const mapped = map8949(item, i);
    if (!mapped) continue;
    const bucket = personBucket(item.f1099b_info ?? item, ids, out);
    bucket.investmentIncome ??= {};
    bucket.investmentIncome.capitalAssets8949 ??= [];
    bucket.investmentIncome.capitalAssets8949.push(mapped);
  }
  for (const [i, row] of collectMisc(april).entries()) {
    const mapped = mapMisc(row, i);
    if (!mapped) continue;
    const bucket = personBucket(row, ids, out);
    bucket.miscellaneousIncome ??= { miscellaneousInformationForms1099MISC: [] };
    bucket.miscellaneousIncome.miscellaneousInformationForms1099MISC.push(mapped);
  }
  for (const [i, biz] of (april.form_staging_data?.schedule_c_businesses ?? []).entries()) {
    const bucket = biz.business_owner_or_signer?._id === ids.spouse ? out.spouse : out.primary;
    bucket.businessInfo ??= { businesses: [] };
    bucket.businessInfo.businesses.push(mapSchC(biz, i));
  }

  const used = getByPath(april, "primary.life_events.sections_used") ?? {};
  const userData = {
    primary: {
      basicInfo: basicInfo(april.primary ?? {}, { primary: true, filingStatus, hasDependents: deps.length > 0 }),
      lifeEvents: lifeEvents(used, pc),
      ...out.primary,
      rentals: (pc.sch_e?.length || april.form_staging_data?.schedule_e_items?.length) ? { isRentalProperty: true } : undefined,
    },
    filing: {
      stateFiledIn: selectCode((april.household?.state_nexus ?? [])[0] ?? pc.client?.resident_state ?? pc.client?.address?.state),
      filingStatus,
    },
  };
  if (hasSpouse) {
    userData.spouse = {
      basicInfo: basicInfo(april.spouse ?? {}),
      ...out.spouse,
    };
  }
  if (deps.length) {
    userData.dependents = deps.map((d, i) => mapDependent(d, i, pc.dependents?.[i]));
  }
  return { userData: prune(userData) };
}
