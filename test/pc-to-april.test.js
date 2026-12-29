import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { convert } from "../lib/pc-to-april/index.js";
import { estimatedPaymentsFrom, f1099divFrom, f1099miscFrom, issuerNameFromSchDDescription, partnershipK1From, stateHealthCoverageFrom, stateReturnsFrom } from "../lib/extract-pc-dump.js";
import { assertAnonymizedIdentity } from "../lib/pc-to-april/identity.js";
import { splitFirstName, splitMiddleInitial, digitsOnly, pcRelationship, zip5 } from "../lib/pc-to-april/util.js";
// ftusa_automation's own resolvers: the engine uses them when it fills a converted payload.
import { derive, transforms } from "../../ftusa_automation/mapping/resolvers.js";

function pc(profile) {
  return { _source: "proconnect", ...profile };
}

describe("transforms", () => {
  it("splits first + middle from a PC name field", () => {
    assert.equal(splitFirstName("Jane Q"), "Jane");
    assert.equal(splitMiddleInitial("Jane Q"), "Q");
    assert.equal(digitsOnly("214-01-4482"), "214014482");
    assert.equal(pcRelationship("Daughter"), "DAUGHTER");
    assert.equal(zip5("02359"), "02359");
    assert.equal(zip5(2359), "02359");
    assert.equal(zip5("2359"), "02359");
  });
});

describe("MA family size", () => {
  it("is primary + spouse on MFJ/MFS + dependents", () => {
    assert.equal(derive.familySize({ profile: { household: { filing_status: { federal: "SINGLE" } }, related_parties: [] } }), 1);
    assert.equal(derive.familySize({ profile: { household: { filing_status: { federal: "HOH" } }, related_parties: [{}] } }), 2);
    assert.equal(derive.familySize({ profile: { household: { filing_status: { federal: "MFS" } }, related_parties: [{}] } }), 3);
    assert.equal(derive.familySize({ profile: { household: { filing_status: { federal: "MFJ" } }, related_parties: [{}, {}, {}] } }), 5);
  });
});

describe("convert client + household", () => {
  it("writes primary/spouse/_id/filing status/state", () => {
    const april = convert(pc({
      client: {
        filing_status: "MFJ",
        resident_state: "CA = California",
        full_year_resident: true,
        taxpayer: { first_name: "Ada", last_name: "Doe", ssn: "214-01-4482", dob: "01/02/1980", occupation: "Engineer" },
        spouse: { first_name: "Alan", last_name: "Doe", ssn: "318-44-1907", dob: "03/04/1981" },
        address: { street: "84 Maple Dr", city: "Oakland", state: "CA", zip: "94612" },
      },
    }));
    assert.equal(april.primary._id, "pc-primary");
    assert.equal(april.spouse._id, "pc-spouse");
    assert.equal(april.primary.basic_info.name.first_name, "Ada");
    assert.equal(april.primary.basic_info.name.last_name, "Doe");
    assert.equal(april.primary.identification.ssn_social_security_number, "214014482");
    assert.equal(april.primary.address.residency_address.address_line_1, "84 Maple Dr");
    assert.equal(april.household.filing_status.federal, "MFJ");
    assert.deepEqual(april.household.state_nexus, ["CA"]);
    assert.equal(april.flow.residency.is_full_year_resident, true);
  });

  it("adds ME and MA when the W-2 has box 15 wages in both", () => {
    const april = convert(pc({
      client: {
        filing_status: "MFJ",
        resident_state: "ME",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        spouse: { first_name: "Alan", last_name: "Doe" },
        address: { street: "84 Maple Dr", city: "Saco", state: "ME", zip: "04072" },
      },
      w2: [{
        employer: "Public Consulting Group LLC",
        owner: "taxpayer",
        w2_info: {
          wages: 223544,
          state_input_form_info: [
            { state: "MA", state_amount: 222390, state_tax_withheld: 29 },
            { state: "ME", state_amount: 1154, state_tax_withheld: 13369 },
          ],
        },
      }],
    }));
    assert.deepEqual(april.household.state_nexus, ["ME", "MA"]);
    const ctx = { profile: april };
    assert.equal(derive.hasStateNexusBeyondResidency(ctx), true);
    assert.equal(derive.moreStateReturnsNeeded(ctx), true);
    assert.equal(derive.nonResidentNexusState(ctx, { index: 0 }), "MA");
    assert.equal(derive.hasW2StateWages(ctx, { state: "MA", who: "primary" }), true);
    assert.equal(derive.w2StateWages(ctx, { state: "MA", who: "primary" }), 222390);
    assert.equal(derive.hasW2StateWages(ctx, { state: "MA", who: "spouse" }), false);
    assert.equal(derive.w2StateWages(ctx, { state: "MA", who: "household" }), 222390);
  });

  it("writes $0 MA-source retirement when there is no 1099-R", () => {
    const april = convert(pc({
      client: {
        filing_status: "SINGLE",
        resident_state: "ME",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        address: { city: "Saco", state: "ME" },
      },
    }));
    assert.equal(april.primary.retirement.localities.state_ma.nonresident_source_retirement_amt, 0);
    assert.equal(april.spouse.retirement.localities.state_ma.nonresident_source_retirement_amt, 0);
  });

  it("keeps PC-filed ME and MA on nexus even without a nonresident W-2", () => {
    const april = convert(pc({
      client: {
        filing_status: "SINGLE",
        resident_state: "ME",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        address: { city: "Saco", state: "ME" },
      },
      state_returns: ["ME", "MA"],
    }));
    assert.deepEqual(april.household.state_nexus, ["ME", "MA"]);
  });

  it("writes MA county from Schedule HC or Pembroke city/zip", () => {
    const fromHc = convert(pc({
      client: {
        filing_status: "SINGLE",
        resident_state: "MA",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        address: { city: "Boston", state: "MA", zip: "02118" },
        ma_county: "12 = Plymouth",
      },
    }));
    assert.equal(fromHc.primary.address.residency_address.county, "STATE_MA_PLYMOUTH");

    const fromAddr = convert(pc({
      client: {
        filing_status: "SINGLE",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        address: { city: "Pembroke", state: "MA", zip: "02359" },
      },
    }));
    assert.equal(fromAddr.primary.address.residency_address.county, "STATE_MA_PLYMOUTH");
  });

  it("writes NJ county and municipality from the GIT 4-digit code", () => {
    const april = convert(pc({
      client: {
        filing_status: "MARRIED_FILING_JOINTLY",
        resident_state: "NJ",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        address: { street: "84 Maple Dr", city: "Califon", state: "NJ", zip: "07830" },
        nj_municipality: "1024 = Tewksbury Township",
      },
    }));
    assert.equal(april.primary.address.residency_address.county, "STATE_NJ_HUNTERDON");
    assert.equal(april.primary.other_state_adjustments_or_info.all_states.municipality, "STATE_NJ_HUNTERDON_COUNTY_TEWKSBURY_TOWNSHIP");
    assert.equal(transforms.stateCountyCodeToCountyName(april.primary.address.residency_address.county), "Hunterdon");
    assert.equal(transforms.municipalityCodeToName(april.primary.other_state_adjustments_or_info.all_states.municipality), "Tewksbury Township");
    assert.equal(transforms.stateCountyCodeToCountyName("STATE_NJ_ATLANTIC_COUNTY_GALLOWAY_TOWNSHIP"), "Atlantic");
  });

  it("NJ business adjustment is No unless Sch C SALT addback or NJ NOL", () => {
    assert.equal(derive.njHasBusinessAdjustment({
      profile: { form_staging_data: { schedule_c_businesses: [{ localities: { state_nj: {} } }] } },
    }), false);
    assert.equal(derive.njHasBusinessAdjustment({
      profile: {
        form_staging_data: {
          schedule_c_businesses: [{ localities: { state_nj: { state_and_local_tax_adjustment_amount: 100 } } }],
        },
      },
    }), true);
    assert.equal(derive.njHasBusinessAdjustment({
      profile: { primary: { prior_year_required_tax_info: { state_nj: { business_loss_carryforward: 50 } } } },
    }), true);
  });

  it("NJ housing status is owner when Sch A has real estate tax or mortgage", () => {
    assert.equal(derive.njHomeOwnRent({ profile: {} }), "N");
    assert.equal(derive.njHomeOwnRent({
      profile: { primary: { deductions: { real_estate_taxes_amt: 14860 } } },
    }), "O");
    assert.equal(derive.njHomeOwnRent({
      profile: { primary: { deductions: { home_mortgage_interest_amt: 16214 } } },
    }), "O");
    const april = convert(pc({
      client: { filing_status: "MFJ", resident_state: "NJ", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: { state: "NJ" } },
      sch_a: { real_estate_taxes_amt: 14860, home_mortgage_interest_amt: 16214 },
    }));
    assert.equal(april.primary.deductions.real_estate_taxes_amt, 14860);
    assert.equal(april.primary.residency_info.localities.state_nj.property_tax_amount, 14860);
    assert.equal(derive.njHomeOwnRent({ profile: april }), "O");
  });
});

describe("convert MA Schedule HC", () => {
  it("splits 1099-HC by owner and marks full-year private MCC", () => {
    const april = convert(pc({
      client: {
        filing_status: "MFJ",
        resident_state: "MA",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        spouse: { first_name: "Alan", last_name: "Doe" },
        address: { city: "Pembroke", state: "MA", zip: "02359" },
      },
      ma_hc: { insured_all_year: "1", insured_all_year_spouse: "1" },
      f1099hc: [
        { owner: "taxpayer", provider_name: "Mass General Brigham Health Ins", subscriber_number: "R225598803" },
        { owner: "spouse", provider_name: "Blue Cross Blue Shield of Mass", subscriber_number: "9661886970000" },
      ],
    }));
    const tp = april.primary.affordable_care_act.localities.state_ma;
    const sp = april.spouse.affordable_care_act.localities.state_ma;
    assert.equal(tp.mcc_coverage, "FULL_YEAR");
    assert.deepEqual(tp.insurance_type, ["PRIVATE"]);
    assert.deepEqual(tp.f1099hc, [{ provider_name: "Mass General Brigham Health Ins", subscriber_number: "R225598803" }]);
    assert.equal(sp.mcc_coverage, "FULL_YEAR");
    assert.deepEqual(sp.insurance_type, ["PRIVATE"]);
    assert.deepEqual(sp.f1099hc, [{ provider_name: "Blue Cross Blue Shield of Mass", subscriber_number: "9661886970000" }]);
  });

  it("copies a joint 1099-HC onto both spouses", () => {
    const april = convert(pc({
      client: { filing_status: "MFJ", taxpayer: { first_name: "Ada", last_name: "Doe" }, spouse: { first_name: "Alan", last_name: "Doe" }, address: {} },
      f1099hc: [{ owner: "joint", provider_name: "Shared Plan", subscriber_number: "ABC123" }],
    }));
    assert.deepEqual(april.primary.affordable_care_act.localities.state_ma.f1099hc, [
      { provider_name: "Shared Plan", subscriber_number: "ABC123" },
    ]);
    assert.deepEqual(april.spouse.affordable_care_act.localities.state_ma.f1099hc, [
      { provider_name: "Shared Plan", subscriber_number: "ABC123" },
    ]);
  });
});

describe("convert dependents", () => {
  it("stamps related_parties _ids and relationship codes", () => {
    const april = convert(pc({
      client: { filing_status: "HOH", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      dependents: [{ first_name: "Kim", last_name: "Doe", ssn: "402-18-7731", relationship: "Daughter", months_lived_at_home: 12 }],
    }));
    assert.equal(april.related_parties.length, 1);
    assert.equal(april.related_parties[0]._id, "pc-dep-0");
    assert.equal(april.related_parties[0].relationship_to_filer, "DAUGHTER");
    assert.equal(april.related_parties[0].identification.ssn_social_security_number, "402187731");
    assert.equal(april.related_parties[0].dependent_info.qualifiers.number_months_living_with_taxpayer, 12);
    assert.equal(april.primary.basic_info.tax_situation_indicators.is_dependents, true);
  });
});

describe("convert W-2", () => {
  it("wraps employer + recipients", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      w2: [{
        employer: "Acme",
        employer_ein: "12-3456789",
        owner: "taxpayer",
        employer_address: { street: "1 Main", city: "X", state: "CA", zip: "90001" },
        w2_info: { wages: 50000, fit_withheld: 4000 },
      }],
    }));
    const job = april.form_staging_data.jobs[0];
    assert.equal(job.w2_info.wages, 50000);
    assert.equal(job.w2_info.input_form_addressing_info.issuer.name, "Acme");
    assert.equal(job.w2_info.input_form_addressing_info.issuer.tin_tax_identification_number, "123456789");
    assert.deepEqual(job.w2_info.input_form_addressing_info.recipients, [{ _id: "pc-primary" }]);
    assert.equal(job.w2_info.input_form_addressing_info.issuer.address.state, "CA");
    assert.equal(april.primary.life_events.sections_used.is_wages_selected, true);
  });

  it("maps employer state from the W-2 city/state/zip dump id", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      w2: [{ employer: "Organ Recovery Systems Inc.", owner: "taxpayer", employer_address: { street: "1 Pierce Pl", city: "Itasca", zip: "60143" } }],
      pc_items: {
        w2: [{
          _keyed: { "w2.w_2.employer_information.city_state_zip_code.state": "IL = Illinois" },
        }],
      },
    }));
    assert.equal(april.form_staging_data.jobs[0].w2_info.input_form_addressing_info.issuer.address.state, "IL");
  });

  it("does not overwrite employer state with box 15 state id", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      w2: [{
        employer: "Organ Recovery Systems Inc.",
        owner: "taxpayer",
        employer_address: { street: "1 Pierce Pl", city: "Itasca", state: "IL", zip: "60143" },
      }],
      pc_items: {
        w2: [{
          _keyed: {
            "w2.w_2.state_and_local.15_employer_s_state_id_number": "361234567",
          },
        }],
      },
    }));
    assert.equal(april.form_staging_data.jobs[0].w2_info.input_form_addressing_info.issuer.address.state, "IL");
  });

  it("maps W-2 box 12 codes and amounts onto box12_info", () => {
    const keyed = {
      "w2.w_2.box_12.12a__code": "C = C - Cost of group-term life ins. over $50,000",
      "w2.w_2.box_12.12a__amount": 50,
      "w2.w_2.box_12.12b__code": "DD = DD - Cost of employer-sponsored health coverage",
      "w2.w_2.box_12.12b__amount": 15384,
      "w2.w_2.box_12.12c__code": "E = E - Elective deferrals to 403(b) plan",
      "w2.w_2.box_12.12c__amount": 9223,
    };
    const expected = [
      { code: "C", amount: 50 },
      { code: "DD", amount: 15384 },
      { code: "E", amount: 9223 },
    ];
    const fromExtract = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      w2: [{
        employer: "Acme",
        employer_ein: "12-3456789",
        owner: "taxpayer",
        w2_info: { wages: 50000, box12_info: expected },
      }],
      pc_items: { w2: [{ _keyed: keyed }] },
    }));
    assert.deepEqual(fromExtract.form_staging_data.jobs[0].w2_info.box12_info, expected);

    const keyedOnly = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      w2: [{ employer: "Acme", employer_ein: "12-3456789", owner: "taxpayer", w2_info: { wages: 50000 } }],
      pc_items: { w2: [{ _keyed: keyed }] },
    }));
    assert.deepEqual(keyedOnly.form_staging_data.jobs[0].w2_info.box12_info, expected);
  });
});

describe("convert Schedule C", () => {
  it("attaches 2106 vehicles, 8829 home office, and QBI UBIA from _keyed", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: { street: "84 Maple Dr", city: "X", state: "CA", zip: "90001" } },
      sch_c: [{
        business_activity: "Rideshare",
        business_code: "485300",
        business_name: "Ada Rides",
        income_statement: {
          income: { total_gross_receipts_amount: 12000 },
          expenses: { advertising_amount: 50, other_expenses: [{ description: "Tolls", amount: 20 }] },
        },
        _keyed: {
          "sch_c.qual_bus_inc_deduction.qualified_business.unadjusted_basis_immediately_after_acquisition": 8000,
          "sch_c.business_information.general_information.spouse": false,
        },
      }],
      form_2106: [{ activity: "Rideshare", vehicle: "Prius", date_placed_in_service: "01/01/2024", total_mileage: 10000, business_mileage: 8000, owner: "taxpayer" }],
      form_8829: { activity: "Rideshare", business_use_area_sqft: 180, total_area_sqft: 3900 },
      pc_items: {
        f8829: [{
          _keyed: {
            "f8829.general_information.osiedit4_32": 180,
            "f8829.business_use_of_home.total_area_of_home_sq_ft": 3900,
          },
        }],
      },
    }));
    const biz = april.form_staging_data.schedule_c_businesses[0];
    assert.equal(biz.business_code_number, "485300");
    assert.equal(biz.business_description.business_activity, "Rideshare");
    assert.equal(biz.business_owner_or_signer._id, "pc-primary");
    assert.equal(biz.depreciation.vehicles_standard_mileage[0].description, "Prius");
    assert.equal(biz.home_business.is_home_business, true);
    assert.equal(biz.home_business.square_footage_used_for_business, 180);
    assert.equal(biz.home_business.square_footage_of_home, 3900);
    assert.equal(biz.qualified_business_income_deduction_info.qbi_ubia, 8000);
    assert.equal(biz.income_statement.expenses.other_expenses[0].description, "Miscellaneous");
    assert.equal(biz.income_statement.expenses.other_expenses[0].amount, 20);
    assert.equal(biz.is_other_business_expenses, true);
    assert.equal(april.primary.life_events.sections_used.is_self_employment_selected, true);
  });

  it("drops empty extra Sch C tabs and writes SEHI onto the owner's business", () => {
    const april = convert(pc({
      client: {
        filing_status: "MFJ",
        taxpayer: { first_name: "Tim", last_name: "Doe" },
        spouse: { first_name: "Kimberly", last_name: "Doe" },
        address: {},
      },
      sch_c: [
        { business_activity: "PHYSICAL THERAPY", business_code: "621340", income_statement: { income: { total_gross_receipts_amount: 66615 } } },
        { business_activity: "PHYSICAL THERAPY", business_code: "621340", income_statement: { income: { total_gross_receipts_amount: 112031 } } },
        { business_activity: "REGULATORY MANGER", business_code: "561110" },
        { business_activity: "REGULATORY MANGER", business_code: "561110" },
      ],
      form_2106: [{ form: "Schedule C", activity: "PHYSICAL THERAPY", owner: "taxpayer", vehicle: "SUBARU", total_mileage: 22755, business_mileage: 11378 }],
      pc_items: {
        sch_c: [
          { _keyed: { "sch_c.business_information.general_information.spouse": true, "sch_c.income_statement.gross_receipts_or_sales": 66615 } },
          { _keyed: { "sch_c.business_information.general_information.taxpayer": true, "sch_c.income_statement.gross_receipts_or_sales": 112031 } },
        ],
      },
      _keyed: {
        "adjustments.health_insurance.se_health_insurance_7206.premiums_not_entered_elsewhere_excluding_long__spouse": 4487,
      },
    }));
    const list = april.form_staging_data.schedule_c_businesses;
    assert.equal(list.length, 2);
    assert.equal(list[0].business_owner_or_signer._id, "pc-spouse");
    assert.equal(list[1].business_owner_or_signer._id, "pc-primary");
    assert.equal(list[0].health_insurance.health_insurance_premiums_paid_amt, 4487);
    assert.equal(list[1].health_insurance?.health_insurance_premiums_paid_amt, undefined);
    assert.equal(list[1].depreciation.vehicles_standard_mileage[0].description, "SUBARU");
    assert.equal(list[0].depreciation?.vehicles_standard_mileage, undefined);
  });

  it("keeps calculated QBI when PC has no override and asks wages/UBIA when taxable income is over the threshold", () => {
    const april = convert(pc({
      client: { filing_status: "MARRIED_FILING_JOINTLY", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{ business_activity: "Healthcare Administrator", business_code: "622000" }],
      federal_summary: { taxable_income: 472893 },
    }));
    const biz = april.form_staging_data.schedule_c_businesses[0];
    assert.equal(biz.is_qbi_keep, true);
    assert.equal(biz.qualified_business_income_deduction_info.qbi_category, undefined);
    assert.equal(biz.qualified_business_income_deduction_info.taxable_income_amt, 472893);
    assert.equal(transforms.boolOrFalse(biz.is_qbi_keep), true);
    assert.equal(derive.qbiEnteredAmount({ item: biz }), null);
    assert.equal(derive.qbiTaxableIncomeOverThreshold({ item: biz }), true);
  });

  it("enters the PC QBI override and skips wages/UBIA when taxable income is at or under the threshold", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{ business_activity: "Rideshare", business_code: "485300" }],
      pc_items: {
        sch_c: [{
          _keyed: { "sch_c.qual_bus_inc_deduction.qualified_business.qualified_business_income_qbi_loss": 1348 },
        }],
      },
      federal_summary: { taxable_income: 197300 },
    }));
    const biz = april.form_staging_data.schedule_c_businesses[0];
    assert.equal(biz.is_qbi_keep, false);
    assert.equal(biz.qual_bus_inc_deduction.qualified_business.qualified_business_income_qbi_loss, 1348);
    assert.equal(biz.qualified_business_income_deduction_info.qbi_income_amount, 1348);
    assert.equal(transforms.boolOrFalse(biz.is_qbi_keep), false);
    assert.equal(derive.qbiEnteredAmount({ item: biz }), 1348);
    assert.equal(derive.qbiTaxableIncomeOverThreshold({ profile: april, item: biz }), false);
  });

  it("uses the single QBI threshold unless filing jointly", () => {
    const item = { qualified_business_income_deduction_info: { taxable_income_amt: 321984 } };
    const status = (federal) => ({ household: { filing_status: { federal } } });
    assert.equal(derive.qbiTaxableIncomeOverThreshold({ profile: status("SINGLE"), item }), true);
    assert.equal(derive.qbiTaxableIncomeOverThreshold({ profile: status("HOH"), item }), true);
    assert.equal(derive.qbiTaxableIncomeOverThreshold({ profile: status("MFJ"), item }), false);
  });

  it("marks Sch C SSTB from the Qual. Bus. Inc. Deduction checkbox", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{ business_activity: "Healthcare Administrator", business_code: "622000" }],
      pc_items: {
        sch_c: [{
          _keyed: { "sch_c.qual_bus_inc_deduction.qualified_business.specified_service_trade_or_business_sstb": true },
        }],
      },
    }));
    const biz = april.form_staging_data.schedule_c_businesses[0];
    assert.equal(biz.qualified_business_income_deduction_info.qbi_category, "SSTB");
    assert.equal(biz.qual_bus_inc_deduction.qualified_business.specified_service_trade_or_business_sstb, true);
    assert.equal(derive.itemIsSstb({ item: biz }), true);
  });

  it("leaves SSTB off when the PC checkbox is absent so April stays No", () => {
    const item = { qualified_business_income_deduction_info: { qbi_income_amount: 2828.24 } };
    assert.equal(derive.itemIsSstb({ item }), false);
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{ business_activity: "Healthcare Administrator", business_code: "622000" }],
    }));
    assert.equal(april.form_staging_data.schedule_c_businesses[0].qualified_business_income_deduction_info?.qbi_category, undefined);
    assert.equal(derive.itemIsSstb({ item: april.form_staging_data.schedule_c_businesses[0] }), false);
  });

  it("marks Sch E SSTB from OSICheckBox5-1877", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_e: [{
        rental_name: "Colchester",
        address: { street: "1 Main", city: "Colchester", state: "VT", zip: "05446" },
        income: 6800,
      }],
      pc_items: {
        sch_e: [{
          _keyed: { "sch_e.qual_bus_inc_deduction.qualified_business.specified_service_trade_or_business_sstb": true },
        }],
      },
    }));
    const item = april.form_staging_data.schedule_e_items[0];
    assert.equal(item.qualified_business_income_deduction_info.qbi_category, "SSTB");
    assert.equal(item.qual_bus_inc_deduction.qualified_business.specified_service_trade_or_business_sstb, true);
    assert.equal(derive.itemIsSstb({ item }), true);
  });

  it("maps Sch E QBI wages and UBIA from the Qual. Bus. Inc. Deduction dump ids", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      federal_summary: { taxable_income: 472893 },
      sch_e: [{
        rental_name: "Colchester",
        address: { street: "1 Main", city: "Colchester", state: "VT", zip: "05446" },
        income: 6800,
      }],
      pc_items: {
        sch_e: [{
          _keyed: {
            "sch_e.qual_bus_inc_deduction.qualified_business.w_2_wages_allocable_to_qualified_business_income": 1200,
            "sch_e.qual_bus_inc_deduction.qualified_business.unadjusted_basis_immediately_after_acquisition": 330000,
          },
        }],
      },
    }));
    const item = april.form_staging_data.schedule_e_items[0];
    assert.equal(item.is_qbi_keep, true);
    assert.equal(item.qualified_business_income_deduction_info.qbi_wages, 1200);
    assert.equal(item.qualified_business_income_deduction_info.qbi_ubia, 330000);
    assert.equal(item.qualified_business_income_deduction_info.taxable_income_amt, 472893);
    assert.equal(derive.qbiWagesAmount({ item }), 1200);
    assert.equal(derive.qbiEnteredAmount({ item }), null);
    assert.equal(derive.qbiTaxableIncomeOverThreshold({ item }), true);
  });

  it("keeps April QBI wages on the statutory path when convert did not set qbi_wages", () => {
    const item = { income_statement: { income: { total_statutory_wages_amt: 5000 } } };
    assert.equal(derive.qbiWagesAmount({ item }), 5000);
    assert.equal(derive.qbiEnteredAmount({ item }), 0);
  });

  it("leaves April QBI answers unchanged when convert did not set PC-only flags", () => {
    const item = { qualified_business_income_deduction_info: { qbi_income_amount: 2828.24 } };
    assert.equal(transforms.boolOrFalse(item.is_qbi_keep), false);
    assert.equal(derive.qbiEnteredAmount({ item }), 2828.24);
    assert.equal(derive.qbiTaxableIncomeOverThreshold({ item, runDir: "/no-april-xml" }), false);
  });

  it("uses the 1099-included receipts override as gross receipts when the main line is empty", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{ business_activity: "Healthcare Administrator", business_code: "622000" }],
      pc_items: {
        sch_c: [{
          _keyed: { "sch_c.income_statement.income.gross_receipts_or_sales.gross_receipts_or_sales_3": 35650 },
        }],
      },
    }));
    assert.equal(
      april.form_staging_data.schedule_c_businesses[0].income_statement.income.total_gross_receipts_amount,
      35650
    );
  });

  it("does not let the 1099-included receipts override replace a filled gross-receipts line", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{
        business_activity: "Healthcare Administrator",
        business_code: "622000",
        income_statement: { income: { total_gross_receipts_amount: 40000 } },
      }],
      pc_items: {
        sch_c: [{
          _keyed: { "sch_c.income_statement.income.gross_receipts_or_sales.gross_receipts_or_sales_3": 35650 },
        }],
      },
    }));
    assert.equal(
      april.form_staging_data.schedule_c_businesses[0].income_statement.income.total_gross_receipts_amount,
      40000
    );
  });

  it("maps Sch C other income from the income-statement dump id onto misc_inc", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{
        business_activity: "Healthcare Administrator",
        business_code: "622000",
        _keyed: {
          "sch_c.business_information.business_income.principal_business_or_profession": "Healthcare Administrator",
          "sch_c.income_statement.other_income": 1500,
        },
      }],
      pc_items: {
        sch_c: [{
          _keyed: { "sch_c.income_statement.other_income": 1500 },
        }],
      },
    }));
    const biz = april.form_staging_data.schedule_c_businesses[0];
    assert.equal(biz.income_statement.income.other_income_info.amount, 1500);
    assert.equal(biz.is_business_other_income, true);
    assert.notEqual(biz.income_statement.income.other_income_info.amount, "Healthcare Administrator");
  });

  it("keeps Sch C other_expenses as an array when keyed other expenses is a total", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{
        business_name: "Ada Rides",
        income_statement: {
          expenses: {
            other_expenses: [
              { description: "Dues and subscriptions", amount: 239 },
              { description: "Other expenses", amount: 305 },
            ],
          },
        },
      }],
      pc_items: {
        sch_c: [{
          _keyed: {
            "sch_c.income_statement.expenses.dues_and_subscriptions": 239,
            "sch_c.income_statement.expenses.other_expenses": 305,
          },
        }],
      },
    }));
    const exp = april.form_staging_data.schedule_c_businesses[0].income_statement.expenses.other_expenses;
    assert.equal(Array.isArray(exp), true);
    assert.equal(exp[0].description, "Miscellaneous");
    assert.equal(exp[0].amount, 544);
    assert.equal(april.form_staging_data.schedule_c_businesses[0].is_other_business_expenses, true);

    const keyedOnly = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{ business_name: "Ada Rides" }],
      pc_items: {
        sch_c: [{
          _keyed: {
            "sch_c.income_statement.expenses.miscellaneous": 40,
            "sch_c.income_statement.expenses.other_expenses": 305,
          },
        }],
      },
    }));
    const rows = keyedOnly.form_staging_data.schedule_c_businesses[0].income_statement.expenses.other_expenses;
    assert.equal(Array.isArray(rows), true);
    assert.equal(rows[0].description, "Miscellaneous");
    assert.equal(rows[0].amount, 345);
  });

  it("treats a missing Sch C address as same-as-home and maps a street when present", () => {
    const none = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{ business_name: "Ada Rides", income_statement: { income: { total_gross_receipts_amount: 1 } } }],
    }));
    assert.equal(none.form_staging_data.schedule_c_businesses[0].is_work_and_home_same_address, true);
    assert.equal(none.form_staging_data.schedule_c_businesses[0].address, undefined);

    const has = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{
        business_name: "Ada Rides",
        income_statement: { income: { total_gross_receipts_amount: 1 } },
        _keyed: {
          "sch_c.business_information.business_address_if.street_address": "9 Market",
          "sch_c.business_information.business_address_if.city": "Oakland",
          "sch_c.business_information.business_address_if.state": "CA",
          "sch_c.business_information.business_address_if.zip": "94612",
        },
      }],
    }));
    const biz = has.form_staging_data.schedule_c_businesses[0];
    assert.equal(biz.is_work_and_home_same_address, false);
    assert.equal(biz.address.address_line_1, "9 Market");
    assert.equal(biz.address.city, "Oakland");
  });
});

describe("partnership K-1 extract", () => {
  it("maps Lines 1-10 from keyed values and from dump grids", () => {
    const fromKeyed = partnershipK1From([{
      _keyed: {
        "k1_partnership.info.how_to_import_k_1.name_of_partnership": "Future Africa III LP",
        "k1_partnership.info.part_ii_information.spouse": true,
        "k1_partnership.lines_1_10.part_iii_lines_1_10.1_ordinary_business_income_loss": 1200,
        "k1_partnership.lines_1_10.part_iii_lines_1_10.5_interest_income_banks_savings_and_loan_credit": 40,
        "k1_partnership.lines_1_10.part_iii_lines_1_10.5_u_s_bonds_t_bills_etc_nontaxable_to_state": 2,
        "k1_partnership.lines_1_10.part_iii_lines_1_10.6a_ordinary_dividends": 15,
      },
    }]);
    assert.equal(fromKeyed[0].ordinary_income_amt, 1200);
    assert.equal(fromKeyed[0].interest_income_amt, 42);
    assert.equal(fromKeyed[0].ordinary_dividends_amt, 15);
    assert.equal(fromKeyed[0].owner, "spouse");

    const fromDump = partnershipK1From([], {
      screens: [{
        key: "Partnership Info (1065 K-1) > Details > Lines 1-10 > Entry #1",
        fields: [
          { label: "Name of partnership", value: "Future Africa III LP" },
          { type: "radio", label: "Spouse", checked: true },
          { label: "expanded detail input", value: "1,200", grid: { row: "(1) Ordinary business income (loss)", column: "Federal Amount" } },
          { label: "expanded detail input", value: "40", grid: { row: "(5) Interest income: banks, savings & loan, credit unions, etc.", column: "Federal Amount" } },
          { label: "expanded detail input", value: "15", grid: { row: "(6A) Ordinary dividends", column: "Federal Amount" } },
          { label: "expanded detail input", value: "9", grid: { row: "(6A) Ordinary dividends", column: "State Source Amount" } },
        ],
      }],
    });
    assert.equal(fromDump[0].issuer_name, "Future Africa III LP");
    assert.equal(fromDump[0].ordinary_income_amt, 1200);
    assert.equal(fromDump[0].interest_income_amt, 40);
    assert.equal(fromDump[0].ordinary_dividends_amt, 15);
    assert.equal(fromDump[0].owner, "spouse");
  });
});

describe("convert K-1 + estimates", () => {
  it("passes through April-shaped k1_forms and estimates", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      form_staging_data: {
        k1_related: {
          k1_forms: [{
            k1_type: "S_CORPORATION",
            issuer_name: "Acme LLC",
            owner: "taxpayer",
            ordinary_income_amt: 1500,
            input_form_addressing_info: { issuer: { tin_tax_identification_number: "394370199" } },
          }],
        },
      },
      primary: { estimated_tax_payments: { federal: { payment: { amount: 200 } }, state: { payment: { amount: 50 } } } },
    }));
    assert.equal(april.form_staging_data.k1_related.k1_forms[0].k1_type, "S_CORPORATION");
    assert.equal(april.form_staging_data.k1_related.k1_forms[0].owner, "PRIMARY");
    assert.equal(april.primary.estimated_tax_payments.federal.payment.amount, 200);
    assert.equal(april.flow.credits.payments.is_estimated_payments_federal, true);
    assert.equal(april.primary.life_events.sections_used.is_k1_selected, true);
  });
});

describe("1099-INT/DIV/R and education", () => {
  it("drops empty extra 1099-INT tabs", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f1099int: [
        { payer: "APEX CLEARING - 0422", owner: "taxpayer", box1_interest_income: 729 },
        { owner: "taxpayer" },
        { payer: "Fidelity - 7640", owner: "taxpayer", box1_interest_income: 33 },
      ],
    }));
    const forms = april.form_staging_data.interest_income.f1099int_forms;
    assert.equal(forms.length, 2);
    assert.deepEqual(forms.map((f) => f.input_form_addressing_info.issuer.name), ["APEX CLEARING - 0422", "Fidelity - 7640"]);
  });

  it("keeps the account number on a Sch D issuer name", () => {
    assert.equal(issuerNameFromSchDDescription("Apex - 4830 ST C"), "Apex - 4830");
    assert.equal(issuerNameFromSchDDescription("Fidelity - 7640 ST C"), "Fidelity - 7640");
    assert.equal(issuerNameFromSchDDescription("Coinbase - 3997 LT C"), "Coinbase - 3997");
  });

  it("builds April list items with issuer + recipients", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe", ssn: "214-01-4482" }, address: {} },
      f1099int: [{ payer: "Bank", payer_ein: "11-1111111", owner: "taxpayer", box1_interest_income: 12 }],
      f1099div: [{ payer: "Broker", owner: "taxpayer", box1a_ordinary_dividends: 8 }],
      f1099r: [{ payer: "TSP", payer_ein: "22-2222222", owner: "taxpayer", box1_gross_distribution: 1000, box7_code_1: "7" }],
      f1098t: [{ institution_name: "State U", institution_ein: "33-3333333", qualified_tuition_and_fees: 4000, student_ssn: "214-01-4482" }],
    }));
    assert.equal(april.form_staging_data.interest_income.f1099int_forms[0].interest_income_amount, 12);
    assert.equal(april.form_staging_data.dividend_income.f1099div_forms[0].ordinary_dividends_amount, 8);

    const dupDetails = convert(pc({
      client: { filing_status: "MFJ", taxpayer: { first_name: "Ada", last_name: "Doe" }, spouse: { first_name: "Alan", last_name: "Doe" }, address: {} },
      f1099div: [
        { payer: "National Financial Services 3567", owner: "spouse", box1a_ordinary_dividends: 14048, box1b_qualified_dividends: 9919 },
        { payer: "National Financial Services 7825", owner: "spouse", box1a_ordinary_dividends: 33307, box1b_qualified_dividends: 24101, box2a_total_capital_gain: 5572 },
      ],
      pc_items: {
        f1099div: [
          { _keyed: { "f1099div.victory_funds.1a_total_ordinary_dividends": 14048, "f1099div.payer.name_of_payer": "National Financial Services 3567" } },
          { _keyed: { "f1099div.victory_funds.1a_total_ordinary_dividends": 14048, "f1099div.payer.name_of_payer": "National Financial Services 3567" } },
        ],
      },
    }));
    const divs = dupDetails.form_staging_data.dividend_income.f1099div_forms;
    assert.deepEqual(divs.map((f) => f.input_form_addressing_info.issuer.name), [
      "National Financial Services 3567",
      "National Financial Services 7825",
    ]);
    assert.deepEqual(divs.map((f) => f.ordinary_dividends_amount), [14048, 33307]);
    assert.equal(divs[1].total_capital_gain_dist_amount, 5572);
    assert.deepEqual(april.form_staging_data.retirement.f1099r_forms[0].distribution_codes, ["SEVEN"]);
    assert.equal(april.form_staging_data.retirement.f1099r_forms[0].is_rolled_over, false);

    const g = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f1099r: [{ payer: "Fidelity", owner: "taxpayer", box1_gross_distribution: 426433, box7_code_1: "G" }],
    }));
    assert.deepEqual(g.form_staging_data.retirement.f1099r_forms[0].distribution_codes, ["G"]);
    assert.equal(g.form_staging_data.retirement.f1099r_forms[0].is_rolled_over, true);
    assert.equal(g.form_staging_data.retirement.f1099r_forms[0].non_backdoor_rollover_amt, 426433);
    assert.equal(derive.hasDirectIraRollover({ item: g.form_staging_data.retirement.f1099r_forms[0] }), true);
    assert.equal(derive.rolledOverAmount({ item: g.form_staging_data.retirement.f1099r_forms[0] }), 426433);
    assert.equal(derive.rolledOverAmount({ item: { distribution_codes: ["TWO"], backdoor_roth_amt: 7000, is_rolled_over: false } }), null);
    assert.equal(april.form_staging_data.educational_expenses[0].student._id, "pc-primary");
    assert.equal(april.primary.life_events.sections_used.is_investment_income_selected, true);
    assert.equal(april.primary.life_events.sections_used.is_educational_expenses_selected, true);
  });

  it("defaults a missing payer address and keeps a real one", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f1099int: [{ payer: "Bank", owner: "taxpayer", box1_interest_income: 12 }],
      f1099r: [{ payer: "TSP", owner: "taxpayer", payer_address: { street: "9 Elm", city: "Boston", state: "MA", zip: "02108" }, box1_gross_distribution: 1000 }],
      f1098t: [{ institution_name: "State U", qualified_tuition_and_fees: 4000 }],
    }));
    assert.deepEqual(april.form_staging_data.interest_income.f1099int_forms[0].input_form_addressing_info.issuer.address, {
      address_line_1: "123 main street",
      city: "some city",
      state: "NY",
      zip_code: "10001",
    });
    assert.equal(april.form_staging_data.retirement.f1099r_forms[0].input_form_addressing_info.issuer.address.address_line_1, "9 Elm");
    assert.equal(april.form_staging_data.educational_expenses[0].f1098t_forms?.[0]?.input_form_addressing_info?.issuer?.address, undefined);
  });
});

describe("Sch A, energy, childcare, 1099-G/B", () => {
  it("writes itemized amounts and energy/childcare/1099 lists", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe", ssn: "214-01-4482" }, address: {} },
      sch_a: { cash_contributions: 100, medical_and_dental_expenses_amt: 50 },
      credits: { improvements: [{ improvement_type: "WINDOW", qmid: "S6A2", cost: 2200 }] },
      f2441_providers: [{ name: "Daycare", ein: "55-5555555", amount: 800 }],
      f1099g: [{ payer: "EDD", owner: "taxpayer", unemployment_compensation: 300, payer_state: "CA" }],
      f1099b: [{ owner: "taxpayer", f1099b_info: { proceeds: 10, description_of_property: "AAPL", input_form_addressing_info: { issuer: { name: "Broker" } } } }],
    }));
    assert.equal(april.primary.charity.gifts_by_cash_check_amt, 100);
    assert.equal(april.household.household_income_tax_summary.federal.standard_deduction.is_forcing_itemized_deductions, true);
    assert.equal(april.primary.other_deductions_and_credits.energy_credit.energy_efficiency.improvement[0].qmid_number, "S6A2");
    assert.equal(april.primary.other_deductions_and_credits.energy_credit.is_energy_efficient_credit, true);
    assert.equal(april.primary.life_events.sections_used.is_energy_credit, true);
    assert.equal(april.primary.cdcc_child_dependent_care_credit.caregivers[0].amount_paid, 800);
    assert.equal(april.primary.cdcc_child_dependent_care_credit.caregivers[0].care_provided_location, undefined);
    assert.equal(april.primary.government_payments.f1099g_forms[0].payer_state, "CA");
    assert.equal(april.primary.government_payments.f1099g_forms[0].unemployment_compensation, 300);
    assert.equal(april.primary.life_events.sections_used.is_unemployment_selected, true);
    assert.equal(april.form_staging_data.capital_gain_loss.capital_gain_loss_items.investment_gain_loss[0].f1099b_info.proceeds, 10);
    assert.equal(april.flow.investment.is_f1099b, true);
  });

  it("maps Sch D Details adjustments onto f1099b_info for FTUSA", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f1099b: [{
        owner: "taxpayer",
        f1099b_info: {
          proceeds: 1000,
          cost_or_other_basis: 800,
          description_of_property: "Apex - 4830 ST C",
          capital_gain_loss_type: "SHORT_TERM",
          input_form_addressing_info: { issuer: { name: "Apex" } },
        },
      }],
      pc_items: {
        sch_d: [{
          _keyed: {
            "sch_d.schedule_d.schedule_d.basis_adjustment_if_incorrect_on_1099_b_box_1e": 50,
            "sch_d.schedule_d.schedule_d.other_adjustment_to_gain_or_loss_1_for_all": 25,
            "sch_d.schedule_d.schedule_d.accrued_market_discount_adjustment": 10,
            "sch_d.schedule_d.schedule_d.federal_income_tax_withheld": 7,
            "sch_d.schedule_d.schedule_d.wash_sale_amount_disallowed_1_to_disallow_all": 40,
            "sch_d.schedule_d.schedule_d.reported_on_blank_1099_b_basis_to_irs_1_1099_b": "1",
            "sch_d.schedule_d.schedule_d.received_1099_b_1099_da_or_1099_s_as_a_nominee": true,
          },
        }],
      },
    }));
    const info = april.form_staging_data.capital_gain_loss.capital_gain_loss_items.investment_gain_loss[0].f1099b_info;
    assert.equal(info.fit_withheld, 7);
    assert.equal(info.wash_sale_loss_disallowed, 40);
    assert.equal(info.applicable_checkbox_on_form_8949, "B");
    assert.equal(info.adjusted_cost_basis, 850);
    const byCode = Object.fromEntries((info.adjustments ?? []).map((a) => [a.code, a.amt]));
    assert.equal(byCode.B, 50);
    assert.equal(byCode.O, 25);
    assert.equal(byCode.D, 10);
    assert.equal(byCode.N, undefined);
    assert.ok((info.adjustments ?? []).some((a) => a.code === "N"));
    assert.equal(derive.f1099bHasAnyAdjustment({ item: { f1099b_info: info } }), true);
    assert.equal(derive.f1099bHasAdjustmentCode({ item: { f1099b_info: info } }, { code: "O" }), true);
    assert.equal(derive.f1099bHasAdjustmentCode({ item: { f1099b_info: info } }, { code: "B" }), true);
    assert.equal(derive.f1099bCorrectedBasis({ item: { f1099b_info: info } }), 850);
  });

  it("turns Sch D -1 wash/other into the realized gain or loss", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f1099b: [{
        owner: "taxpayer",
        f1099b_info: {
          proceeds: 400,
          cost_or_other_basis: 700,
          description_of_property: "Loss lot ST C",
          input_form_addressing_info: { issuer: { name: "Broker" } },
        },
      }],
      pc_items: {
        sch_d: [{
          _keyed: {
            "sch_d.schedule_d.schedule_d.wash_sale_amount_disallowed_1_to_disallow_all": -1,
            "sch_d.schedule_d.schedule_d.other_adjustment_to_gain_or_loss_1_for_all": -1,
          },
        }],
      },
    }));
    const info = april.form_staging_data.capital_gain_loss.capital_gain_loss_items.investment_gain_loss[0].f1099b_info;
    assert.equal(info.wash_sale_loss_disallowed, 300);
    const other = (info.adjustments ?? []).find((a) => a.code === "O");
    assert.equal(other?.amt, -300);
  });

  it("maps 1099-MISC payer address onto issuer.address", () => {
    const fromExtract = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f1099misc: [{
        payer: "TRUSTEES OF BOSTON UNIVERSITY",
        payer_ein: "04-2103547",
        payer_address: { street: "25 BUICK ST", city: "BOSTON", state: "MA", zip: "02215" },
        box3_other_income: 1625,
      }],
    }));
    const issuer = fromExtract.form_staging_data.f1099misc_forms[0].input_form_addressing_info.issuer;
    assert.equal(issuer.name, "TRUSTEES OF BOSTON UNIVERSITY");
    assert.equal(issuer.address.address_line_1, "25 BUICK ST");
    assert.equal(issuer.address.city, "BOSTON");
    assert.equal(issuer.address.state, "MA");
    assert.equal(issuer.address.zip_code, "02215");

    const fromKeyed = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f1099misc: [{ payer: "TRUSTEES OF BOSTON UNIVERSITY", box3_other_income: 1625 }],
      pc_items: {
        ss_misc: [{
          _keyed: {
            "ss_misc.form_1099_misc_nec.street_address": "25 BUICK ST",
            "ss_misc.form_1099_misc_nec.city": "BOSTON",
            "ss_misc.form_1099_misc_nec.state": "MA",
            "ss_misc.form_1099_misc_nec.zip_code": "02215",
          },
        }],
      },
    }));
    assert.deepEqual(fromKeyed.form_staging_data.f1099misc_forms[0].input_form_addressing_info.issuer.address, {
      address_line_1: "25 BUICK ST",
      city: "BOSTON",
      state: "MA",
      zip_code: "02215",
    });
  });

  it("puts household 1099 overtime/tips on a single standalone 1099-MISC", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f1099misc: [{ payer: "TRUSTEES OF BOSTON UNIVERSITY", box3_other_income: 1625 }],
      _keyed: {
        "adjustments.additional_deductions.no_tax_on_tips_and_no.qualified_overtime_compensation_included_in__taxpayer_2": 400,
        "adjustments.additional_deductions.no_tax_on_tips_and_no.qualified_tips_received_in_the_course_of_a__taxpayer": 50,
      },
    }));
    const form = april.form_staging_data.f1099misc_forms[0];
    assert.equal(form.qualified_overtime_amt, 400);
    assert.equal(form.qualified_tips_amt, 50);

    const two = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f1099misc: [
        { payer: "TRUSTEES OF BOSTON UNIVERSITY", box3_other_income: 1625 },
        { payer: "OTHER PAYER", box3_other_income: 100 },
      ],
      _keyed: {
        "adjustments.additional_deductions.no_tax_on_tips_and_no.qualified_overtime_compensation_included_in__taxpayer_2": 400,
      },
    }));
    assert.equal(two.form_staging_data.f1099misc_forms[0].qualified_overtime_amt, undefined);
    assert.equal(two.form_staging_data.f1099misc_forms[1].qualified_overtime_amt, undefined);
  });

  it("attaches two 1099-NEC box 1 amounts to the named Sch C", () => {
    const april = convert(pc({
      client: {
        filing_status: "MFJ",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        spouse: { first_name: "Alan", last_name: "Doe" },
        address: {},
      },
      sch_c: [{
        business_activity: "Photography",
        business_code: "541920",
        owner: "spouse",
        income_statement: { income: { total_gross_receipts_amount: 55138 } },
      }],
      f1099misc: [
        { payer: "CARE USA", owner: "spouse", box1_nonemployee_compensation: 1070, schedule_c: "Photography" },
        { payer: "Ipas", owner: "spouse", box1_nonemployee_compensation: 9620, schedule_c: "Photography" },
      ],
    }));
    const nec = april.form_staging_data.schedule_c_businesses[0].f1099nec_forms;
    assert.deepEqual(nec.map((f) => f.nonemployee_compensation_amt), [1070, 9620]);
    assert.deepEqual(nec.map((f) => f.input_form_addressing_info.issuer.name), ["CARE USA", "Ipas"]);
    assert.equal(nec[0].input_form_addressing_info.recipients[0]._id, "pc-spouse");
    assert.equal(april.form_staging_data.f1099nec_forms?.length ?? 0, 0);
  });

function dumpField(id, value, extra = {}) {
  if (typeof value === "boolean") return { type: "checkbox", checked: value, attributes: { id }, ...extra };
  return { attributes: { id }, displayValue: value, ...extra };
}

describe("extract 1099-DIV and 1099-NEC", () => {
  it("prefers the Quick Entry dividend grid when Details copied entry 1 twice", () => {
    const rows = f1099divFrom({
      screens: [
        {
          key: "Dividend Income (1099-DIV)",
          title: "Quick Entry: Dividend Income",
          fields: [
            dumpField("QuickEntry-cell2-input-idx-0", "National Financial Services 3567"),
            dumpField("QuickEntry-cell3-input-idx-0", "2"),
            dumpField("field-QuickEntry-cell4-input-idx-0-label", "14,048"),
            dumpField("field-QuickEntry-cell5-input-idx-0-label", "9,919"),
            dumpField("QuickEntry-cell2-input-idx-1", "National Financial Services 7825"),
            dumpField("QuickEntry-cell3-input-idx-1", "2"),
            dumpField("field-QuickEntry-cell4-input-idx-1-label", "33,307"),
            dumpField("field-QuickEntry-cell5-input-idx-1-label", "24,101"),
            dumpField("field-QuickEntry-cell6-input-idx-1-label", "5,572"),
          ],
        },
        {
          key: "Dividend Income (1099-DIV) > Details > National Financial S... > Entry #1",
          fields: [
            dumpField("OSIEdit60-60", "National Financial Services 3567"),
            dumpField("field-OSICtrlE24-187-label", "14,048"),
            dumpField("field-OSIText16-498-569-570", "635"),
          ],
        },
        {
          key: "Dividend Income (1099-DIV) > Details > National Financial S... > Entry #2",
          fields: [
            dumpField("OSIEdit60-60", "National Financial Services 3567"),
            dumpField("field-OSICtrlE24-187-label", "14,048"),
          ],
        },
      ],
    });
    assert.deepEqual(rows.map((r) => [r.payer, r.box1a_ordinary_dividends, r.owner]), [
      ["National Financial Services 3567", 14048, "spouse"],
      ["National Financial Services 7825", 33307, "spouse"],
    ]);
    assert.equal(rows[0].box7_foreign_tax_paid, 635);
    assert.equal(rows[1].box2a_total_capital_gain, 5572);
  });

  it("keeps each SS Benefits tab as its own 1099-NEC and skips Add", () => {
    const rows = f1099miscFrom({
      screens: [
        {
          key: "SS Benefits, Alimony, Misc. Income > Details > CARE USA > Entry #1",
          fields: [
            dumpField("OSIEdit19-141", "CARE USA"),
            dumpField("OSIEdit10-139-taxid", "13-1685039"),
            dumpField("OSIEdit121-313-314", "Photography"),
            dumpField("OSICheckBox11-318", true),
            dumpField("field-OSIText3-439-459-460", "1,070"),
          ],
        },
        {
          key: "SS Benefits, Alimony, Misc. Income > Details > Ipas > Entry #1",
          fields: [
            dumpField("OSIEdit19-141", "Ipas"),
            dumpField("OSIEdit10-139-taxid", "56-1071085"),
            dumpField("OSIEdit121-313-314", "Photography"),
            dumpField("OSICheckBox11-318", true),
            dumpField("field-OSIText3-439-459-460", "9,620"),
          ],
        },
        {
          key: "SS Benefits, Alimony, Misc. Income > Details > Add > Entry #1",
          fields: [
            dumpField("OSIEdit19-141", "CARE USA"),
            dumpField("field-OSIText3-439-459-460", "1,070"),
          ],
        },
      ],
    });
    assert.deepEqual(rows.map((r) => [r.payer, r.box1_nonemployee_compensation, r.owner, r.schedule_c]), [
      ["CARE USA", 1070, "spouse", "Photography"],
      ["Ipas", 9620, "spouse", "Photography"],
    ]);
  });
});

  it("builds 1099-G from pc_items when extract has no f1099g array", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      pc_items: {
        f1099g: [{
          _keyed: {
            "f1099g.view_all.name_of_payer": "EDD",
            "f1099g.unemployment.total_received_1": 16268,
            "f1099g.additional_payer.state": "CA = California",
          },
        }],
      },
    }));
    const form = april.primary.government_payments.f1099g_forms[0];
    assert.equal(form.unemployment_compensation, 16268);
    assert.equal(form.input_form_addressing_info.issuer.name, "EDD");
    assert.equal(form.payer_state, "CA");
    assert.equal(april.primary.life_events.sections_used.is_unemployment_selected, true);
  });

  it("turns a State and Local Refunds 1099-G into April's refund stub, not unemployment", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      pc_items: {
        f1099g: [{
          _keyed: {
            "f1099g.view_all.name_of_payer": "STATE OF CALIFORNIA",
            "f1099g.state_and_local_refunds.income_tax_refunds_credits_or_offsets_2": 886,
            "f1099g.additional_payer.state": "CA",
          },
        }],
      },
    }));
    const gp = april.primary.government_payments;
    assert.equal(gp.f1099g_forms[0].tax_refund_year, 2024);
    assert.equal(gp.f1099g_forms[0].unemployment_compensation, undefined);
    assert.equal(gp.prior_year_taxable_refund_amt, 886);
    assert.equal(april.primary.life_events.sections_used.is_state_refund_1099g, true);
    assert.equal(april.primary.life_events.sections_used.is_unemployment_selected, false);
  });

  it("maps keyed Sch A mortgage/taxes and 8283 noncash onto April deduction paths", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      _keyed: {
        "sch_a.interest.home_mortgage_interest_and_points_on_form_1098": 32952,
        "sch_a.taxes.1_force_actual_2_force.principal_residence": 4664,
      },
      pc_items: {
        f8283_donee: [{
          _keyed: {
            "f8283_donee.donee.name_of_charitable_organization_donee": "Goodwill",
            "f8283_donee.donee.street_address": "21 S Broadway",
            "f8283_donee.donee.city": "Denver",
            "f8283_donee.donee.state_zip_code.state": "CO",
            "f8283_donee.donee.state_zip_code.zip_code": 80209,
          },
        }],
        f8283_a: [{
          _keyed: {
            "f8283_a.donee_information.donee_click_on_arrow_to_select_from_list": "Goodwill",
            "f8283_a.information_on_donated.description_of_donated_property": "Clothing",
            "f8283_a.information_on_donated.fair_market_value": 300,
            "f8283_a.information_on_donated.date_of_the_contribution": "01/28/2025",
            "f8283_a.information_on_donated.how_donated_property_was_acquired_by_donor": "Purchase",
            "f8283_a.information_on_donated.method_used_to_determine_fmv_ctrl_t_or_describe": "Thrift Shop Value",
          },
        }],
      },
    }));
    assert.equal(april.primary.deductions.home_mortgage_interest_amt, 32952);
    assert.equal(april.primary.deductions.real_estate_taxes_amt, 4664);
    assert.equal(april.primary.charity.gifts_not_by_cash_check_amt, 300);
    assert.equal(april.primary.charity.noncash_contributions[0].charity_name, "Goodwill");
    assert.deepEqual(april.primary.charity.noncash_contributions[0].address, {
      address_line_1: "21 S Broadway",
      city: "Denver",
      state: "CO",
      zip_code: "80209",
    });
    assert.equal(april.primary.charity.noncash_contributions[0].fmv_amt, 300);
    assert.equal(april.primary.charity.noncash_contributions[0].fmv_method, "THRIFT_SHOP_VALUE");
    assert.equal(april.primary.life_events.sections_used.is_mortgage_expenses_selected, true);
    assert.equal(april.primary.life_events.sections_used.is_real_estate_personal_prop_taxes_selected, true);
    assert.equal(april.primary.life_events.sections_used.is_charitable_contributions_selected, true);
    assert.equal(april.household.household_income_tax_summary.federal.standard_deduction.is_forcing_itemized_deductions, true);
  });

  it("maps 5695 Part I geothermal cost onto geothermal_heatpump_amt", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      _keyed: {
        "credits.home.eic.qualified_geothermal_heat_pump_property_costs__taxpayer": 6132,
      },
    }));
    const credit = april.primary.other_deductions_and_credits.energy_credit;
    assert.equal(credit.geothermal_heatpump_amt, 6132);
    assert.equal(credit.is_clean_energy_credit, true);
    assert.equal(april.primary.life_events.sections_used.is_energy_credit, true);
  });
});

describe("form gates: Sch E, SSA, adjustments, HSA/1095-A/2441", () => {
  it("builds schedule_e_items from pc_items and attaches Sch E 4562 assets", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      pc_items: {
        sch_e: [{
          _keyed: {
            "sch_e.property_information.rental_and_royalty.description_of_property": "Oak Circle",
            "sch_e.property_information.rental_and_royalty.street_address": "1158 Oak Circle",
            "sch_e.property_information.rental_and_royalty.city": "Lakewood",
            "sch_e.property_information.rental_and_royalty.state": "CO",
            "sch_e.property_information.rental_and_royalty.zip_code": 80215,
            "sch_e.property_information.foreign.type_of_property_click_on_arrow_to_select_from": "3 = Vacation/Short-Term Rental",
            "sch_e.property_information.foreign.number_of_days_rented": 153,
            "sch_e.income_statement.income.rents_or_royalties_received": 30415,
            "sch_e.income_statement.expenses.advertising__direct": 7300,
            "sch_e.income_statement.expenses.cleaning_and_maintenance__direct": 7206,
            "sch_e.income_statement.expenses.mortgage_banks_etc_form_1098__direct": 3943,
            "sch_e.income_statement.expenses.real_estate__direct": 1590,
            "sch_e.income_statement.expenses.miscellaneous__direct": 1565,
            "sch_e.personal_use_of_property.personal_use_of.number_of_days_personal_use": 212,
          },
        }],
        f4562: [{
          _keyed: {
            "f4562.depreciation.depreciation_4562.description_of_property": "Building",
            "f4562.depreciation.general.form_click_on_arrow_to_select_from_list": "3 = Schedule E (rental)",
            "f4562.depreciation.category.osiedit152_139": "06/01/2024",
            "f4562.depreciation.asset_information.cost_or_basis": 330000,
            "f4562.depreciation.asset_information.method_click_on_arrow_to_select_from_list": "85 = MACRS 27.5-year SL Residential Rental Building",
            "f4562.depreciation.asset_information.prior_depreciation_amortization": 6501,
          },
        }],
      },
    }));
    const item = april.form_staging_data.schedule_e_items[0];
    assert.equal(item.rental_name, "Oak Circle");
    assert.equal(item.rental_type, "VACATION_SHORT_TERM");
    assert.equal(item.address.address_line_1, "1158 Oak Circle");
    assert.equal(item.address.city, "Lakewood");
    assert.equal(item.income.income_amt, 30415);
    assert.equal(item.expenses.advertising_amt, 7300);
    assert.equal(item.expenses.interest.mortgage_interest_paid_amt, 3943);
    assert.equal(item.expenses.other_expenses[0].amt, 1565);
    assert.equal(item.depreciation.assets[0].cost_of_asset_amt, 330000);
    assert.equal(item.depreciation.assets[0].depreciable_life, "VALUE_27_5");
    assert.equal(april.primary.rentals.is_rental_property, true);
    assert.equal(item.qualified_business_income_deduction_info.qbi_category, "QBI");
    assert.equal(transforms.qbiCategoryOrQualified(undefined), "QBI");
    assert.equal(transforms.qbiCategoryOrQualified("NONE"), "NONE");
  });

  it("keeps a leading zero on Sch E zip when keyed stored the zip as a number", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_e: [{
        rental_name: "Colchester",
        address: { street: "1 Main", city: "Colchester", state: "VT", zip: "05446" },
        income: 6800,
      }],
      pc_items: {
        sch_e: [{
          _keyed: { "sch_e.property_information.rental_and_royalty.zip_code": 5446 },
        }],
      },
    }));
    assert.equal(april.form_staging_data.schedule_e_items[0].address.zip_code, "05446");
  });

  it("does not open the rental hub without an address and income or name", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      pc_items: { sch_e: [{ _keyed: { "sch_e.income_statement.expenses.advertising__direct": 10 } }] },
    }));
    assert.equal(april.form_staging_data.schedule_e_items?.length ?? 0, 0);
    assert.equal(april.primary.rentals?.is_rental_property, undefined);
  });

  it("maps cancellation of debt (1099-C) from ss_misc", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      _keyed: {
        "ss_misc.social_security_benefits.cancellation_of_debt_1099_c__taxpayer": 12637,
      },
    }));
    assert.equal(april.primary.other_income.cancellation_of_debt.income, 12637);
    assert.equal(april.primary.other_income.cancellation_of_debt.is_existing, true);
    assert.equal(april.primary.debt_cancellation_income.is_f1099c, true);
    assert.equal(april.primary.debt_cancellation_income.f1099c_forms[0].debt_discharged_amount, 12637);
    assert.equal(april.primary.debt_cancellation_income.f1099c_forms[0].input_form_addressing_info.recipients[0]._id, "pc-primary");
    assert.equal(april.form_staging_data.canceled_debt[0].debt_discharged_amount, 12637);
    assert.equal(derive.hasCanceledDebt({ profile: april }), true);
    assert.equal(derive.hasOtherSourcesIncome({ profile: april }), false);
  });

  it("maps SSA-1099 box 5 from ss_misc keyed values", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      _keyed: {
        "ss_misc.social_security_benefits.social_security_benefits_ssa_1099_box_5__taxpayer": 18400,
        "ss_misc.social_security_benefits.voluntary_federal_income_tax_withheld.voluntary_federal_income_tax_withheld_ssa_1099__taxpayer": 400,
      },
    }));
    assert.equal(april.primary.retirement.fssa1099_forms[0].ssa_net_benefits, 18400);
    assert.equal(april.primary.retirement.fssa1099_forms[0].fit_withheld, 400);
    assert.equal(april.primary.retirement.fssa1099_forms[0].ssa_benefits_paid, 18400);
    assert.equal(april.primary.life_events.sections_used.is_social_security_income_selected, true);
  });

  it("leaves vehicles_actual_expenses unset for a standard-mileage-only vehicle", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      sch_c: [{ business_activity: "Private judging", business_code: "541100" }],
      pc_items: {
        f2106: [{
          _keyed: {
            "f2106.vehicle_expenses.description_of_vehicle__vehicle_1": "2014 CORVETTE",
            "f2106.vehicle_expenses.business_mileage__vehicle_1": 560,
            "f2106.vehicle_expenses.parking_fees_and_tolls_business_portion_only__vehicle_1": 204,
          },
        }],
      },
    }));
    const d = april.form_staging_data.schedule_c_businesses[0].depreciation ?? {};
    assert.equal(d.vehicles_actual_expenses, undefined);
    assert.ok(!d.vehicles_standard_mileage || Array.isArray(d.vehicles_standard_mileage));
  });

  it("routes SSA-1099 Medicare premiums to Sch C health insurance or Sch A medical", () => {
    const keyed = (flag) => ({
      "ss_misc.social_security_benefits.social_security_benefits_ssa_1099_box_5__taxpayer": 36997,
      "ss_misc.social_security_benefits.medicare_premiums_paid_ssa_1099__taxpayer": 8046,
      ...(flag ? { "ss_misc.social_security_benefits.1_treat_medicare_premiums_paid_as_se_health__taxpayer": flag } : {}),
    });
    const client = { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} };
    const sehi = convert(pc({ client, sch_c: [{ business_activity: "Consulting", business_code: "541600" }], _keyed: keyed(1) }));
    assert.equal(sehi.form_staging_data.schedule_c_businesses[0].health_insurance.health_insurance_premiums_paid_amt, 8046);
    assert.equal(sehi.primary.deductions?.medical_and_dental_expenses_amt, undefined);

    const medical = convert(pc({ client, sch_c: [{ business_activity: "Consulting", business_code: "541600" }], _keyed: keyed(null) }));
    assert.equal(medical.form_staging_data.schedule_c_businesses[0].health_insurance?.health_insurance_premiums_paid_amt, undefined);
    assert.equal(medical.primary.deductions.medical_and_dental_expenses_amt, 8046);
  });

  it("writes IRA / student loan / educator / SEP paths only for real amounts", () => {
    const april = convert(pc({
      client: { filing_status: "MFJ", taxpayer: { first_name: "Ada", last_name: "Doe" }, spouse: { first_name: "Alan", last_name: "Doe" }, address: {} },
      _keyed: {
        "adjustments.retirement.traditional_ira.ira_contributions_1_maximum_deduction__taxpayer": 6500,
        "adjustments.education.education_related.total_qualified_student_loan_interest_paid__taxpayer": 1200,
        "adjustments.education.education_related.educator_expenses__taxpayer": 300,
        "adjustments.retirement.sep_simple_qualified.self_employed_sep_25_1_25_1_maximum__taxpayer": 8000,
      },
    }));
    assert.equal(april.primary.retirement.plan_contributions.traditional_ira_amount, 6500);
    assert.equal(april.primary.student_loans.f1098e_form.student_loan_interest_paid, 1200);
    assert.equal(april.primary.educator_expense_deductions.educator_expenses_amount, 300);
    assert.equal(april.primary.retirement.sep_simple_qualified_plan_deductible_amount, 8000);
    assert.equal(april.primary.life_events.sections_used.is_ira_contributions_selected, true);
    assert.equal(april.primary.life_events.sections_used.is_student_loan_expenses_selected, true);
    assert.equal(april.primary.life_events.sections_used.is_educator_expenses_selected, true);
    assert.equal(april.primary.life_events.sections_used.is_sep_simple_plan_selected, true);

    const empty = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      _keyed: { "adjustments.retirement.traditional_ira.ira_contributions_1_maximum_deduction__taxpayer": 1 },
    }));
    assert.equal(empty.primary.retirement?.plan_contributions?.traditional_ira_amount, undefined);
    assert.equal(empty.primary.life_events.sections_used.is_ira_contributions_selected, false);
  });

  it("opens HSA / 1095-A / 2441 from pc_items when extract arrays are missing", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      _keyed: {
        "f8889.contributions_and.hsa_contributions_that_you_made_1_maximum__taxpayer": 3600,
      },
      pc_items: {
        f1095a: [{
          _keyed: { "f1095a.recipient_information.2_marketplace_assigned_policy_number": "POL-1" },
        }],
        f2441_providers: [{
          _keyed: {
            "f2441_providers.osiedit10_57": "Daycare",
            "f2441_providers.persons_or.total_amount_paid_to_care_provider_in_2025_for": 800,
          },
        }],
      },
    }));
    assert.equal(april.primary.health_medicare_savings_accounts.taxpayer_contributions_amount, 3600);
    assert.equal(april.primary.life_events.sections_used.is_hsa_selected, true);
    assert.equal(april.primary.ptc_premium_tax_credit.f1095a_forms[0]._keyed["f1095a.recipient_information.2_marketplace_assigned_policy_number"], "POL-1");
    assert.equal(april.primary.life_events.sections_used.is_ptc_selected, true);
    assert.deepEqual(april.primary.ptc_premium_tax_credit.f1095a_forms[0].monthly_premiums, Array(12).fill(null));
    assert.equal(april.primary.cdcc_child_dependent_care_credit.caregivers[0].amount_paid, 800);
    assert.equal(april.primary.life_events.sections_used.is_dependent_care_expenses_selected, true);
  });

  it("maps family HDHP coverage and 8889 line 6 split without personal HSA contributions", () => {
    const april = convert(pc({
      client: {
        filing_status: "MFJ",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        spouse: { first_name: "Alan", last_name: "Doe" },
        address: {},
      },
      f8889: { coverage: "2", coverage_spouse: "2" },
      _keyed: {
        "f8889.type_of_coverage_1_self_only_2_family": 2,
        "f8889.type_of_coverage_1_self_only_2_family.type_of_coverage_1_self_only_2_family_2": 2,
        "f8889.contributions_and.allocable_share_of_limitation_8889_line_6__taxpayer": 6667,
        "f8889.contributions_and.allocable_share_of_limitation_8889_line_6__spouse": 1883,
      },
    }));
    assert.equal(april.primary.health_medicare_savings_accounts.full_year_coverage, "FAMILY");
    assert.equal(april.spouse.health_medicare_savings_accounts.full_year_coverage, "FAMILY");
    assert.equal(april.primary.health_medicare_savings_accounts.allocable_share_of_limitation_amt, 6667);
    assert.equal(april.spouse.health_medicare_savings_accounts.allocable_share_of_limitation_amt, 1883);
    assert.equal(april.primary.health_medicare_savings_accounts.is_archer_msa_or_hsa, true);
    assert.equal(april.primary.life_events.sections_used.is_hsa_selected, true);
    const ctx = { profile: april };
    assert.equal(derive.hasHsa(ctx, { person: "primary" }), true);
    assert.equal(derive.hasHsa(ctx, { person: "spouse" }), true);
    assert.equal(derive.federalXmlTagNth(ctx, {
      tag: "HSALimitedGrossContributionAmt",
      index: 0,
      profilePath: "primary.health_medicare_savings_accounts.allocable_share_of_limitation_amt",
    }), 6667);
    assert.equal(derive.federalXmlTagNth(ctx, {
      tag: "HSALimitedGrossContributionAmt",
      index: 1,
      profilePath: "spouse.health_medicare_savings_accounts.allocable_share_of_limitation_amt",
    }), 1883);
  });

  it("writes 1095-A monthly premiums / SLCSP / APTC as April arrays", () => {
    const april = convert(pc({
      client: {
        filing_status: "MFJ",
        taxpayer: { first_name: "Tim", last_name: "Doe" },
        spouse: { first_name: "Kimberly", last_name: "Doe" },
        address: { state: "TX" },
      },
      pc_items: {
        f1095a: [{
          _keyed: {
            "f1095a.recipient_information.spouse_is_recipient": true,
            "f1095a.recipient_information.1_marketplace_identifier": "TX",
            "f1095a.recipient_information.2_marketplace_assigned_policy_number": 172141138,
            "f1095a.monthly_enrollment.21_january": 989,
            "f1095a.monthly_enrollment.21_january.21_january_2": 1128,
            "f1095a.monthly_enrollment.21_january.21_january_3": 468,
            "f1095a.monthly_enrollment.22_february": 989,
            "f1095a.monthly_enrollment.22_february.22_february_2": 1128,
            "f1095a.monthly_enrollment.22_february.22_february_3": 468,
            "f1095a.monthly_enrollment.23_march": 989,
            "f1095a.monthly_enrollment.23_march.23_march_2": 1128,
            "f1095a.monthly_enrollment.23_march.23_march_3": 468,
            "f1095a.monthly_enrollment.24_april": 99,
            "f1095a.monthly_enrollment.24_april.24_april_2": 1128,
            "f1095a.monthly_enrollment.24_april.24_april_3": 47,
          },
        }],
      },
    }));
    const form = april.primary.ptc_premium_tax_credit.f1095a_forms[0];
    assert.deepEqual(form.monthly_premiums.slice(0, 4), [989, 989, 989, 99]);
    assert.deepEqual(form.second_lowest_cost_silver_plan_premium.slice(0, 4), [1128, 1128, 1128, 1128]);
    assert.deepEqual(form.monthly_advance_premium_tax_credit.slice(0, 4), [468, 468, 468, 47]);
    assert.equal(form.monthly_premiums[4], null);
    assert.equal(form.account_number, "172141138");
    assert.equal(form.recipient_information["1_marketplace_identifier"], "TX");
    assert.equal(form.recipient_information.spouse_is_recipient, true);
    const ctx = { profile: april, item: form };
    assert.equal(derive.arrayElementField(ctx, { arrayPath: "monthly_premiums", index: 0 }), 989);
    assert.equal(derive.arrayElementField(ctx, { arrayPath: "monthly_advance_premium_tax_credit", index: 3 }), 47);
    assert.equal(derive.f1095aRecipientName(ctx), "Kimberly");
    assert.equal(form["monthly_premiums[*]"], undefined);
  });

  it("maps 2441 provider street/city/zip without joining street into the name", () => {
    const fromExtract = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f2441_providers: [{
        name: "Community Nursery Kinder",
        street: "105 Center Street",
        city: "Pembroke",
        state: "MA",
        zip: "02359",
        ein: "04-2374394",
        amount: 1760,
      }],
    }));
    const caregiver = fromExtract.primary.cdcc_child_dependent_care_credit.caregivers[0];
    assert.equal(caregiver.business.name, "Community Nursery Kinder");
    assert.deepEqual(caregiver.care_provided_location, {
      address_line_1: "105 Center Street",
      city: "Pembroke",
      state: "MA",
      zip_code: "02359",
    });

    const fromKeyed = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      pc_items: {
        f2441_providers: [{
          _keyed: {
            "f2441_providers.osiedit10_57": "Community Nursery Kinder",
            "f2441_providers.osiedit11_59": "105 Center Street",
            "f2441_providers.street_address.city_state_zip_code.city": "Pembroke",
            "f2441_providers.street_address.city_state_zip_code.state": "MA",
            "f2441_providers.street_address.city_state_zip_code.zip_code": "02359",
            "f2441_providers.identification_number_ssn_or_ein": "04-2374394",
            "f2441_providers.persons_or.total_amount_paid_to_care_provider_in_2025_for": 1760,
          },
        }],
      },
    }));
    assert.deepEqual(fromKeyed.primary.cdcc_child_dependent_care_credit.caregivers[0].care_provided_location, {
      address_line_1: "105 Center Street",
      city: "Pembroke",
      state: "MA",
      zip_code: "02359",
    });
    assert.equal(fromKeyed.primary.cdcc_child_dependent_care_credit.caregivers[0].business.name, "Community Nursery Kinder");

    const fromNumber = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      f2441_providers: [{ name: "Community Nursery Kinder", zip: 2359, amount: 1760 }],
    }));
    assert.equal(fromNumber.primary.cdcc_child_dependent_care_credit.caregivers[0].care_provided_location.zip_code, "02359");
  });

  it("puts the full 2441 expense on the last child", () => {
    const april = convert(pc({
      client: { filing_status: "MFJ", taxpayer: { first_name: "Ada", last_name: "Doe" }, spouse: { first_name: "Alan", last_name: "Doe" }, address: {} },
      dependents: [
        { first_name: "Nico", last_name: "Doe", ssn: "402-18-7731", dob: "09/22/2017", relationship: "Son", months_lived_at_home: 12 },
        { first_name: "Ari", last_name: "Doe", ssn: "402-18-7731", dob: "02/09/2020", relationship: "Son", months_lived_at_home: 12 },
        { first_name: "Viken", last_name: "Doe", ssn: "402-18-7731", dob: "08/10/2023", relationship: "Son", months_lived_at_home: 12 },
      ],
      f2441_dependents: [{ ssn: "641-41-1808", qualified_expenses: 1760 }],
      f2441_providers: [{ name: "Community Nursery Kinder", amount: 1760 }],
      pc_items: {
        f2441_dependents: [{
          _keyed: { "f2441_dependents.persons_and_expenses.first_name.first_name_5": "08/10/2023" },
        }],
      },
    }));
    const row = april.form_staging_data.cdcc_child_dependent_care_credit[0];
    assert.equal(row.dependent_care_qualified_expenses, 1760);
    assert.equal(row.dependent_object_id, "pc-dep-2");
    assert.equal(april.related_parties[2].basic_info.name.first_name, "Viken");
  });

  it("sums provider payments onto the last child in the list", () => {
    const april = convert(pc({
      client: { filing_status: "MFJ", taxpayer: { first_name: "Ada", last_name: "Doe" }, spouse: { first_name: "Alan", last_name: "Doe" }, address: {} },
      dependents: [
        { first_name: "Viken", last_name: "Doe", dob: "08/10/2023", relationship: "Son", months_lived_at_home: 12 },
        { first_name: "Nico", last_name: "Doe", dob: "09/22/2017", relationship: "Son", months_lived_at_home: 12 },
      ],
      f2441_providers: [{ name: "Nursery A", amount: 1000 }, { name: "Nursery B", amount: 500 }],
    }));
    assert.deepEqual(april.form_staging_data.cdcc_child_dependent_care_credit.map((r) => [r.dependent_object_id, r.dependent_care_qualified_expenses]), [["pc-dep-1", 1500]]);
  });
});

describe("state mappings", () => {
  it("maps NJ-HCC Health Care Coverage yes to covered-now and covered-all-year", () => {
    const april = convert(pc({
      client: { filing_status: "MFJ", resident_state: "NJ", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: { state: "NJ" } },
      _keyed: {
        "nj_schedule_nj_hcc_nj_ez_enroll_form.new_jersey_schedule_nj.1_yes_2_no": 1,
      },
    }));
    assert.equal(april.primary.affordable_care_act.localities.all_states.is_household_covered_all_year, true);
    assert.equal(april.primary.affordable_care_act.localities.all_states.is_minimum_essential_coverage, true);
    assert.equal(derive.allHouseholdMinimumEssentialCoverage({ profile: april }), true);
  });

  it("writes high-confidence April state fields and PC-only FTUSA gaps", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: { state: "CO" } },
      _keyed: {
        "co_contributions.colorado_contributions.alzheimer_s_association_fund": 25,
        "ks_credits.exempt_income.child_support": 400,
        "wv_credits.west_virginia_credits.industrial_advancement_act_tax_credit": 150,
        "hi_credits.other_refundable_credits.credit_from_a_regulated_investment_company": 80,
      },
    }));
    assert.equal(april.primary.charity.localities.state_co.alzheimers, 25);
    assert.equal(april.primary.other_state_adjustments_or_info.state_ks.property_tax_credits.child_support_amt, 400);
    assert.equal(april.primary.other_state_adjustments_or_info.state_wv.industrial_advancement_act_tax_credit, 150);
    assert.equal(april.primary.other_state_adjustments_or_info.state_hi.credit_from_a_regulated_investment_compa, 80);
  });
});

describe("anonymization", () => {
  it("accepts extractor identity fakes", () => {
    const april = convert(pc({
      client: {
        filing_status: "SINGLE",
        taxpayer: { first_name: "Ada", last_name: "Doe", ssn: "214-01-4482", work_phone: "5105550148" },
        address: { street: "84 Maple Dr", city: "X", state: "CA", zip: "90001" },
      },
    }));
    assert.deepEqual(assertAnonymizedIdentity(april), []);
  });

  it("flags a last name that did not come from anonymizeExtract", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Smith" }, address: {} },
    }));
    assert.ok(assertAnonymizedIdentity(april).some((p) => p.includes("last_name")));
  });
});

describe("extract estimated payments", () => {
  it("sends a State amount dated on the extension due date to extension_payments.state", () => {
    const cell = (row, column, value, section = "2025 Estimated Tax Payments") => (
      { value, grid: { row, column, section } }
    );
    const dump = {
      screens: [
        {
          key: "Client Information",
          fields: [{ attributes: { id: "US-201-3-270" }, value: "NY" }],
        },
        {
          key: "2025 Estimated Payments",
          fields: [
            cell("Amount paid", "Paid with Extension (not later than 4/15/26)", "174,902", "Federal"),
            cell("Amount paid", "State", "8,562"),
            cell("Date", "Paid with Extension (not later than 4/15/26)", "04/15/2026", "Federal"),
            cell("Date", "State", "04/15/2026"),
          ],
        },
      ],
    };
    const est = estimatedPaymentsFrom(dump);
    assert.equal(est.federal, undefined);
    assert.equal(est.state, undefined);
    assert.equal(est.federalExt, 174902);
    assert.equal(est.stateExt, 8562);
    assert.deepEqual(est.extensionByState, { NY: 8562 });

    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      primary: {
        extension_payments: { federal: 174902, state: 8562, by_state: { NY: 8562 } },
      },
    }));
    assert.equal(april.primary.extension_payments.state, 8562);
    assert.equal(april.primary.extension_payments.federal, 174902);
    assert.equal(april.flow.credits.payments.is_extension_payments_state, true);
    assert.equal(april.flow.credits.payments.is_estimated_payments_state, false);
    assert.deepEqual(april.primary.extension_payments.by_state, { NY: 8562 });
  });

  it("keeps in-year State amounts as estimates and extra state columns on by_state", () => {
    const cell = (row, column, value) => ({ value, grid: { row, column, section: "2025 Estimated Tax Payments" } });
    const dump = {
      screens: [{
        key: "2025 Estimated Payments",
        fields: [
          cell("Amount paid", "State", "750"), cell("Date", "State", "06/12/2025"),
          cell("Amount paid", "ME", "100"), cell("Date", "ME", "09/15/2025"),
        ],
      }],
    };
    const est = estimatedPaymentsFrom(dump);
    assert.equal(est.state, 750);
    assert.equal(est.stateExt, undefined);
    assert.equal(est.statePaidInTaxYear, 750);
    assert.deepEqual(est.estimateByState, { ME: 100 });
  });

  it("adds Additional Estimated Tax Payments rows to the federal total", () => {
    const cell = (column, value) => ({ value, grid: { row: "Amount paid", column, section: "2025 Estimated Tax Payments" } });
    const additional = "Additional Estimated Tax Payments (date paid defaults to 4/15/26)";
    const dump = {
      screens: [{
        key: "2025 Estimated Payments",
        fields: [
          cell("Federal", "500"),
          cell("State", "100"),
          { ...cell(additional, "1,500"), grid: { row: "Amount paid", column: additional, section: "Date" } },
          cell("State", "200"),
        ],
      }],
    };
    const est = estimatedPaymentsFrom(dump);
    assert.equal(est.federal, 2000);
    assert.equal(est.state, 300);
  });
});

describe("state estimated payments on Sch A", () => {
  it("counts only state estimates paid in 2025", () => {
    const cell = (row, column, value) => ({ value, grid: { row, column, section: "2025 Estimated Tax Payments" } });
    const dump = {
      screens: [{
        key: "2025 Estimated Payments",
        fields: [
          cell("Amount paid", "State", "750"), cell("Date", "State", "06/12/2025"),
          cell("Amount paid", "State", "1,250"), cell("Date", "State", "11/18/2025"),
          cell("Amount paid", "State", "500"), cell("Date", "State", "01/14/2026"),
        ],
      }],
    };
    const est = estimatedPaymentsFrom(dump);
    assert.equal(est.state, 2500);
    assert.equal(est.statePaidInTaxYear, 2000);
  });

  it("sends 2025 state estimates plus the Jan 2025 payment to deductions.other_state_local_tax_amt", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: {} },
      primary: { estimated_tax_payments: { state: { payment: { amount: 3500, paid_in_tax_year: 3000 } } } },
      _keyed: { "sch_a.taxes.state.1_25_payment_on_2024_state_estimate": 400 },
    }));
    assert.equal(april.primary.estimated_tax_payments.state.payment.amount, 3500);
    assert.equal(april.primary.deductions.other_state_local_tax_amt, 3400);
  });
});

describe("CA county from city", () => {
  it("fills residency county from the CA city when PC has none", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: { city: "Walnut Creek", state: "CA", zip: "94596" } },
    }));
    assert.equal(april.primary.address.residency_address.county, "STATE_CA_CONTRA_COSTA");
    assert.equal(transforms.stateCountyCodeToCountyName(april.primary.address.residency_address.county), "Contra Costa");
  });

  it("leaves county unset for an unknown CA city or another state", () => {
    const unknown = convert(pc({ client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: { city: "Nowhere", state: "CA" } } }));
    assert.equal(unknown.primary.address.residency_address?.county, undefined);
    const other = convert(pc({ client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: { city: "Oakland", state: "NV" } } }));
    assert.notEqual(other.primary.address.residency_address?.county, "STATE_CA_ALAMEDA");
  });
});

describe("PC state returns", () => {
  it("reads ME and MA from Check return summaries and Details screens", () => {
    const dump = {
      checkReturn: {
        stateSummaries: [
          { label: "Maine Income Tax Summary", frames: [] },
          { label: "Massachusetts Income Tax Summary", frames: [] },
        ],
      },
      screens: [
        { key: "Misc. Info./Direct Deposit > Details > ME > Entry #1" },
        { key: "Misc. Info./Direct Deposit > Details > MA > Entry #1" },
      ],
    };
    assert.deepEqual(stateReturnsFrom(dump), ["ME", "MA"]);
  });
});

describe("state health coverage", () => {
  it("reads the State & Local minimum essential coverage answer", () => {
    const dump = {
      screens: [{
        key: "CA Premium Assistance Subsidy/Penalty",
        rawText: "Minimum Essential Coverage Not Indicated Elsewhere\n1=entire household covered for all months, 2=no months",
        fields: [{ label: "1=entire household covered for all months, 2=no months", value: "1", type: "text" }],
      }],
    };
    assert.deepEqual(stateHealthCoverageFrom(dump), { household_covered_all_year: true, screen: "CA Premium Assistance Subsidy/Penalty" });
  });

  it("sets MEC for everyone on the return and the MD state flag", () => {
    const april = convert(pc({
      client: {
        filing_status: "MFJ",
        taxpayer: { first_name: "Ada", last_name: "Doe" },
        spouse: { first_name: "Bo", last_name: "Doe" },
        address: { state: "MD" },
        resident_state: "MD",
      },
      dependents: [{ first_name: "Cy", last_name: "Doe", relationship: "son" }],
      state_health_coverage: { household_covered_all_year: true },
    }));
    for (const person of [april.primary, april.spouse, ...april.related_parties]) {
      assert.equal(person.affordable_care_act.localities.all_states.is_minimum_essential_coverage, true);
      assert.equal(person.affordable_care_act.localities.state_md.is_healthcare_coverage, true);
    }
  });

  it("leaves the spouse alone on a single return", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, address: { state: "CA" } },
      state_health_coverage: { household_covered_all_year: false },
    }));
    assert.equal(april.primary.affordable_care_act.localities.all_states.is_minimum_essential_coverage, false);
    assert.equal(april.spouse?.affordable_care_act, undefined);
  });
});

describe("county from the state section of Client Information", () => {
  it("reads the state County field through the dictionary", () => {
    const april = convert(pc({
      client: { filing_status: "SINGLE", taxpayer: { first_name: "Ada", last_name: "Doe" }, resident_state: "NY", address: { city: "Brooklyn", state: "NY" } },
      _keyed: { "client.new_york_information.county": "Kings" },
    }));
    assert.equal(april.primary.address.residency_address.county, "STATE_NY_KINGS");
    assert.equal(transforms.stateCountyCodeToCountyName(april.primary.address.residency_address.county), "Kings");
  });
});

describe("NYC/Yonkers residency from Client Information", () => {
  const ny = (keyed, filing_status = "MFJ") => convert(pc({
    client: {
      filing_status,
      taxpayer: { first_name: "Ada", last_name: "Doe" },
      spouse: { first_name: "Bo", last_name: "Doe" },
      resident_state: "NY",
      address: { city: "Brooklyn", state: "NY" },
    },
    _keyed: keyed,
  }));

  it("marks a full-year NYC resident for both spouses", () => {
    const april = ny({ "client.new_york_information.nyc_yonkers_resident": "2 = NYC full year" });
    for (const person of [april.primary, april.spouse]) {
      const s = person.residency_info.localities.state_ny;
      assert.equal(s.is_lived_in_new_york_city, true);
      assert.equal(s.days_lived_in_new_york_city, 365);
      assert.equal(s.is_lived_in_yonkers, false);
    }
    assert.equal(transforms.nycResidencyCode(april.primary.residency_info.localities.state_ny.days_lived_in_new_york_city), "F");
  });

  it("uses living quarters and days spent in NYC for a nonresident", () => {
    const april = ny({
      "client.new_york_information.maintained_living_quarters_in_nyc": true,
      "client.new_york_information.number_of_days_spent_in_nyc": 120,
    }, "SINGLE");
    const s = april.primary.residency_info.localities.state_ny;
    assert.equal(s.is_lived_in_new_york_city, true);
    assert.equal(s.days_lived_in_new_york_city, 120);
    assert.equal(transforms.nycResidencyCode(s.days_lived_in_new_york_city), "P");
    assert.equal(april.spouse?.residency_info, undefined);
  });

  it("marks a Yonkers resident and leaves NYC false", () => {
    const april = ny({ "client.new_york_information.nyc_yonkers_resident": "1 = Yonkers full year" }, "SINGLE");
    const s = april.primary.residency_info.localities.state_ny;
    assert.equal(s.is_lived_in_yonkers, true);
    assert.equal(s.months_lived_in_yonkers, 12);
    assert.equal(s.is_lived_in_new_york_city, false);
  });
});
