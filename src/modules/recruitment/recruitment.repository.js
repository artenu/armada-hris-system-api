import { createCaller } from '../../shared/domain.js'
import { PROFILE_FIELDS } from './recruitment.schema.js'

const profileArgs = offset => PROFILE_FIELDS.map(([name, cast], index) => `p_${name}=>$${index + offset}::${cast}`).join(',')

// Named-argument calls pin the newest legacy overload of each function.
export const queries = {
  workspace: 'SELECT public.get_hcga_recruitment_workspace() AS result',
  employeeOptions: "SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.full_name),'[]'::jsonb) AS result FROM public.list_hcga_employee_options() x",
  reference: 'SELECT public.p2_reference($1::text) AS result',
  regions: 'SELECT public.p2_regions($1::text,$2::text) AS result',
  saveRequisition: 'SELECT public.save_hcga_recruitment_requisition(p_id=>$1::uuid,p_requester_employee_id=>$2::uuid,p_position_title=>$3::text,p_department_id=>$4::uuid,p_headcount=>$5::integer,p_target_start_date=>$6::date,p_employment_relationship=>$7::text,p_pkwt_duration=>$8::text,p_reason_type=>$9::text,p_replacing_employee_id=>$10::uuid,p_workload_basis=>$11::text,p_salary_range_min=>$12::numeric,p_salary_range_max=>$13::numeric,p_budget_note=>$14::text,p_qual_age=>$15::text,p_qual_education=>$16::text,p_qual_skill=>$17::text,p_qual_experience=>$18::text,p_qual_competency=>$19::text) AS result',
  verifyRequisition: 'SELECT public.verify_hcga_recruitment_requisition($1::uuid) AS result',
  closeRequisition: 'SELECT public.close_hcga_recruitment_requisition($1::uuid,$2::text) AS result',
  saveCandidate: 'SELECT public.save_hcga_recruitment_candidate(p_id=>$1::uuid,p_candidate_name=>$2::text,p_position_level=>$3::text,p_department_id=>$4::uuid,p_position_type=>$5::text,p_screening_date=>$6::date,p_short_address=>$7::text,p_phone_no=>$8::text,p_requisition_id=>$9::uuid) AS result',
  deleteCandidate: 'SELECT public.delete_hcga_recruitment_candidate($1::uuid) AS result',
  addStatus: 'SELECT public.add_hcga_recruitment_status($1::uuid,$2::text,$3::date,$4::text) AS result',
  saveProfile: `SELECT public.save_hcga_recruitment_candidate_profile(p_candidate_id=>$1::uuid,${profileArgs(2)}) AS result`,
  selfFillLink: 'SELECT public.generate_hcga_candidate_self_fill_link($1::uuid) AS result',
  testSessionLink: 'SELECT public.generate_hcga_recruitment_test_session_link($1::uuid) AS result',
  addOfflineTest: 'SELECT public.add_hcga_recruitment_test_offline($1::uuid,$2::text,$3::text,$4::date,$5::text) AS result',
  deleteTestAssignment: 'SELECT public.delete_hcga_recruitment_test_assignment($1::uuid) AS result',
  testConclusion: 'SELECT public.set_hcga_recruitment_test_conclusion($1::uuid,$2::text,$3::text) AS result',
  documentStatus: 'SELECT public.set_hcga_recruitment_document_status($1::uuid,$2::text,$3::text) AS result',
  saveInterview: 'SELECT public.save_hcga_recruitment_interview($1::uuid,$2::uuid,$3::date,$4::uuid,$5::uuid) AS result',
  saveScore: 'SELECT public.save_hcga_recruitment_interview_score($1::uuid,$2::integer,$3::text) AS result',
  finalizeInterview: 'SELECT public.finalize_hcga_recruitment_interview($1::uuid,$2::text,$3::text) AS result',
  interviewSchedule: 'SELECT public.get_hcga_recruitment_interview_schedule() AS result',
  setInterviewSchedule: 'SELECT public.set_hcga_recruitment_interview_schedule($1::uuid,$2::text,$3::date,$4::time,$5::text) AS result',
  setInterviewOutcome: 'SELECT public.set_hcga_recruitment_interview_outcome($1::uuid,$2::text) AS result',
  saveInterviewHrNotes: 'SELECT public.save_hcga_recruitment_interview_hr_notes($1::uuid,$2::text) AS result',
  interviewLetter: 'SELECT public.issue_hcga_recruitment_interview_letter($1::uuid,$2::text,$3::timestamptz,$4::text,$5::text,$6::text,$7::jsonb,$8::uuid) AS result',
  offeringLetter: 'SELECT public.issue_hcga_recruitment_offering_letter(p_candidate_id=>$1::uuid,p_position_title=>$2::text,p_department_id=>$3::uuid,p_employment_relationship=>$4::text,p_pkwt_duration=>$5::text,p_base_salary=>$6::numeric,p_allowance_note=>$7::text,p_join_date=>$8::date,p_work_location=>$9::text,p_confirmation_deadline=>$10::timestamptz,p_hcga_contact=>$11::text,p_issued_by_employee_id=>$12::uuid,p_remuneration_items=>$13::jsonb,p_savings_deduction=>$14::numeric,p_direct_supervisor_name=>$15::text) AS result',
  respondOffer: 'SELECT public.respond_hcga_recruitment_offering_letter($1::uuid,$2::text) AS result',
  recruit: 'SELECT public.recruit_hcga_candidate_as_employee($1::uuid,$2::text,$3::uuid,$4::uuid,$5::uuid,$6::text,$7::date,$8::text) AS result',
  // Public candidate links
  selfFillForm: 'SELECT public.get_candidate_self_fill_form($1::text) AS result',
  submitSelfFill: `SELECT public.submit_candidate_self_fill(p_token=>$1::text,${profileArgs(2)},p_consent=>$${PROFILE_FIELDS.length + 2}::boolean) AS result`,
  publicRegions: 'SELECT public.p2_public_regions($1::text,$2::text,$3::text) AS result',
  testSession: 'SELECT public.get_candidate_test_session($1::text) AS result',
  testModule: 'SELECT public.get_candidate_test_session_module($1::text,$2::text) AS result',
  submitTestModule: 'SELECT public.submit_candidate_test_session_module($1::text,$2::text,$3::jsonb) AS result'
}

export const call = createCaller(queries)
