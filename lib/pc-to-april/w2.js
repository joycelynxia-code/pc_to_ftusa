import { keyedByDumpId } from "./apply-rules.js";
import { clone, digitsOnly, issuerAddress, money, newId, recipientsFor } from "./util.js";

const BOX12_SLOTS = [
  { codeDumpId: "OSIEdit60-455-456", amountDumpId: "field-OSICtrlE61-458-label" },
  { codeDumpId: "OSIEdit57-447-448", amountDumpId: "field-OSICtrlE58-450-label" },
  { codeDumpId: "OSIEdit28-439-440", amountDumpId: "field-OSICtrlE38-442-label" },
  { codeDumpId: "OSIEdit25-431-432", amountDumpId: "field-OSICtrlE26-434-label" },
];

function box12Code(raw) {
  if (raw == null || raw === "") return undefined;
  const s = String(raw).trim();
  return s.match(/^([A-Z]{1,2})\s*=/i)?.[1]?.toUpperCase()
    ?? s.match(/^([A-Z]{1,2})$/i)?.[1]?.toUpperCase();
}

export function attachBox12(pc, jobs) {
  for (let i = 0; i < (jobs ?? []).length; i++) {
    const info = jobs[i].w2_info ?? (jobs[i].w2_info = {});
    const rows = [];
    const seen = new Set();
    const add = (code, amount) => {
      const c = box12Code(code);
      const amt = money(amount);
      if (!c || amt == null) return;
      const key = `${c}|${amt}`;
      if (seen.has(key)) return;
      seen.add(key);
      rows.push({ code: c, amount: amt });
    };
    if (Array.isArray(info.box12_info)) {
      for (const r of info.box12_info) add(r?.code, r?.amount);
    }
    for (const slot of BOX12_SLOTS) {
      add(keyedByDumpId(pc, "w2", slot.codeDumpId, i), keyedByDumpId(pc, "w2", slot.amountDumpId, i));
    }
    info.box12_info = rows;
  }
}

export function convertW2(pc, april, ids) {
  const jobs = (pc.w2 ?? []).map((row, i) => {
    const info = clone(row.w2_info) ?? {};
    const address = {
      ...(row.employer_address ?? {}),
      state: row.employer_address?.state ?? keyedByDumpId(pc, "w2", "OSIEdit138-56", i),
    };
    info.input_form_addressing_info = {
      issuer: {
        name: row.employer,
        tin_tax_identification_number: digitsOnly(row.employer_ein) || row.employer_ein,
        ...(issuerAddress(address) ? { address: issuerAddress(address) } : {}),
      },
      recipients: recipientsFor(row.owner, ids),
    };
    return { _id: newId("w2", i), w2_info: info };
  });
  attachBox12(pc, jobs);
  april.form_staging_data ??= {};
  april.form_staging_data.jobs = jobs;
  return jobs;
}
