import { digitsOnly, filled, issuerAddress, newId } from "./util.js";

function studentId(row, april, ids) {
  const ssn = digitsOnly(row.student_ssn);
  const dep = (april.related_parties ?? []).find((d) => digitsOnly(d.identification?.ssn_social_security_number) === ssn);
  if (dep) return dep._id;
  if (ssn && ssn === digitsOnly(april.primary?.identification?.ssn_social_security_number)) return ids.primary;
  if (ssn && ssn === digitsOnly(april.spouse?.identification?.ssn_social_security_number)) return ids.spouse;
  return ids.primary;
}

export function convertEducation(pc, april, ids) {
  const rows = (pc.f1098t ?? []).map((row, i) => ({
    _id: newId("edu", i),
    student: { _id: studentId(row, april, ids) },
    f1098t_forms: [
      {
        payment_qualified_education_expense_amount: row.qualified_tuition_and_fees,
        is_at_least_half_time_student: row.is_half_time !== false,
        is_graduate_student: row.is_graduate === true,
        is_hope_or_aotc_claimed_already: row.prior_years_aoc_claimed === true,
        input_form_addressing_info: {
          issuer: {
            name: row.institution_name,
            tin_tax_identification_number: digitsOnly(row.institution_ein) || row.institution_ein,
            ...(issuerAddress(row.institution_address) ? { address: issuerAddress(row.institution_address) } : {}),
          },
        },
      },
    ],
  }));
  april.form_staging_data ??= {};
  april.form_staging_data.educational_expenses = rows;
  if (filled(pc.adjustments?.student_loan_interest)) {
    april.primary ??= {};
    april.primary.student_loan_interest_deduction ??= {};
    april.primary.student_loan_interest_deduction.student_loan_interest_paid = pc.adjustments.student_loan_interest;
    april.primary.student_loans ??= {};
    april.primary.student_loans.f1098e_form ??= {};
    april.primary.student_loans.f1098e_form.student_loan_interest_paid ??= pc.adjustments.student_loan_interest;
  }
  return rows;
}
