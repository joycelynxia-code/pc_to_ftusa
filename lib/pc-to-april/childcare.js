import { keyedByDumpId } from "./apply-rules.js";
import { digitsOnly, filled, issuerAddress, money, newId } from "./util.js";

const PROVIDER = {
  first: "OSIEdit10-57",
  street: "OSIEdit11-59",
  city: "OSIEdit60-110",
  state: "OSIEdit61-112",
  zip: "OSIEdit62-114",
  ein: "OSIEdit13-63-taxid",
  amount: "field-OSICtrlE14-71-label",
};

const DEP = {
  first: "OSIEdit2-57",
  dob: "OSIEdit11-63",
  ssn: "OSIEdit4-65-taxid",
  amount: "field-OSICtrlE5-67-label",
};

function providerRows(pc) {
  const raw = pc.f2441_providers?.length || pc.childcare?.length
    ? (pc.f2441_providers ?? pc.childcare)
    : (pc.pc_items?.f2441_providers ?? []).map(() => ({}));
  return raw
    .map((row, i) => {
      const v = (dumpId) => keyedByDumpId(pc, "f2441_providers", dumpId, i);
      return {
        name: v(PROVIDER.first) ?? row.name ?? row.provider_name,
        street: row.street ?? v(PROVIDER.street),
        city: row.city ?? v(PROVIDER.city),
        state: row.state ?? v(PROVIDER.state),
        zip: row.zip ?? v(PROVIDER.zip),
        ein: row.ein ?? v(PROVIDER.ein),
        amount: row.amount_paid ?? row.amount ?? v(PROVIDER.amount),
      };
    })
    .filter((row) => filled(row.name) || money(row.amount) != null);
}

function dependentRows(pc) {
  const raw = pc.f2441_dependents?.length
    ? pc.f2441_dependents
    : (pc.pc_items?.f2441_dependents ?? []).map(() => ({}));
  return raw
    .map((row, i) => {
      const v = (dumpId) => keyedByDumpId(pc, "f2441_dependents", dumpId, i);
      return {
        first_name: row.first_name ?? v(DEP.first),
        dob: row.dob ?? v(DEP.dob),
        ssn: row.ssn ?? v(DEP.ssn),
        qualified_expenses: row.qualified_expenses ?? row.amount ?? v(DEP.amount),
      };
    })
    .filter((row) => filled(row.first_name) || filled(row.ssn) || filled(row.dob) || money(row.qualified_expenses) != null);
}

function sumMoney(values) {
  const amounts = values.map(money).filter((v) => v != null);
  return amounts.length ? amounts.reduce((a, b) => a + b, 0) : undefined;
}

export function convertChildcare(pc, april) {
  const providers = providerRows(pc);
  const caregivers = providers.map((row, i) => {
    const loc = issuerAddress({
      street: row.street,
      city: row.city,
      state: row.state,
      zip: row.zip,
    });
    return {
      _id: newId("care", i),
      business: {
        name: row.name ?? row.provider_name,
        ein_employer_identification_number: digitsOnly(row.ein) || row.ein,
      },
      amount_paid: money(row.amount_paid ?? row.amount),
      ...(loc ? { care_provided_location: loc } : {}),
    };
  });
  if (caregivers.length) {
    april.primary ??= {};
    april.primary.cdcc_child_dependent_care_credit ??= {};
    april.primary.cdcc_child_dependent_care_credit.caregivers = caregivers;
  }
  // PC reports one household total; FTUSA asks per child, so the last listed child gets all of it.
  const total = sumMoney(dependentRows(pc).map((row) => row.qualified_expenses))
    ?? sumMoney(caregivers.map((c) => c.amount_paid));
  const dep = total ? april.related_parties?.at(-1) : undefined;
  const cdcc = dep ? [{ _id: newId("cdcc", 0), dependent_object_id: dep._id, dependent_care_qualified_expenses: total }] : [];
  if (cdcc.length) {
    april.form_staging_data ??= {};
    april.form_staging_data.cdcc_child_dependent_care_credit = cdcc;
  }
  return { caregivers, cdcc };
}
