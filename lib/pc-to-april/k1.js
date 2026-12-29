import { clone, k1Owner } from "./util.js";

export function convertK1(pc, april) {
  const rows = (pc.form_staging_data?.k1_related?.k1_forms ?? []).map((row) => {
    const out = clone(row);
    out.owner = k1Owner(row.owner);
    out.input_form_addressing_info ??= {};
    out.input_form_addressing_info.issuer ??= {
      name: row.issuer_name,
      tin_tax_identification_number: row.input_form_addressing_info?.issuer?.tin_tax_identification_number,
    };
    return out;
  });
  april.form_staging_data ??= {};
  april.form_staging_data.k1_related ??= {};
  april.form_staging_data.k1_related.k1_forms = rows;
  return rows;
}
