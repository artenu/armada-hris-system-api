import { z } from 'zod'
import { date, optionalDate, optionalText, optionalUuid, optionalMoney, money, timestamp, jsonRows, text } from '../../shared/domain.js'

export const token = z.object({ token: z.string().regex(/^[0-9a-f]{40}$/) }).strict()
export const moduleParams = z.object({ token: z.string().regex(/^[0-9a-f]{40}$/), moduleKey: z.string().regex(/^[a-z]{2,16}$/) }).strict()
export const referenceParams = z.object({ kind: z.enum(['departments', 'positions', 'work-locations', 'employment-types']) }).strict()
export const regionParams = z.object({ level: z.enum(['provinces', 'cities', 'districts', 'villages']) }).strict()
export const publicRegionParams = token.extend({ level: z.enum(['provinces', 'cities', 'districts', 'villages']) }).strict()
export const regionQuery = z.object({ parent: z.string().regex(/^[0-9.]{1,20}$/).optional() }).strict()

export const requisitionSchema = z.object({
  requester_employee_id: z.uuid(), position_title: text(300), department_id: optionalUuid,
  headcount: z.number().int().min(1).max(10000), target_start_date: optionalDate,
  employment_relationship: z.enum(['pkwt', 'pkwtt']), pkwt_duration: optionalText(100),
  reason_type: z.enum(['penambahan', 'menggantikan']), replacing_employee_id: optionalUuid,
  workload_basis: optionalText(5000), salary_range_min: optionalMoney, salary_range_max: optionalMoney,
  budget_note: optionalText(5000), qual_age: optionalText(500), qual_education: optionalText(500),
  qual_skill: optionalText(5000), qual_experience: optionalText(5000), qual_competency: optionalText(5000)
}).strict()
export const closeSchema = z.object({ note: optionalText(5000) }).strict()

export const candidateSchema = z.object({
  candidate_name: text(300), position_level: z.enum(['staf', 'spv', 'ops']), department_id: optionalUuid,
  position_type: z.enum(['baru', 'menggantikan']), screening_date: optionalDate, short_address: optionalText(500),
  phone_no: optionalText(40), requisition_id: optionalUuid
}).strict()
export const statusSchema = z.object({
  status: z.enum(['lamaran', 'screening', 'test', 'wawancara', 'penawaran', 'onboarding', 'diterima', 'gagal']),
  status_date: date, note: optionalText(5000)
}).strict()

// Candidate biodata; identical field set for HCGA entry and the public self-fill link.
const nullableBool = z.boolean().nullable().optional().transform(value => value ?? null)
export const PROFILE_FIELDS = [
  ['birth_place', 'text', optionalText(200)], ['birth_date', 'date', optionalDate], ['id_number', 'text', optionalText(64)],
  ['domicile_address', 'text', optionalText(1000)], ['marital_status_admin', 'text', optionalText(100)], ['email', 'text', optionalText(254)],
  ['family_members', 'jsonb', jsonRows().optional().transform(value => value ?? [])],
  ['education_history', 'jsonb', jsonRows().optional().transform(value => value ?? [])],
  ['work_experience', 'jsonb', jsonRows().optional().transform(value => value ?? [])],
  ['courses_certifications', 'jsonb', jsonRows().optional().transform(value => value ?? [])],
  ['personality_traits', 'jsonb', jsonRows().optional().transform(value => value ?? [])],
  ['skills_text', 'text', optionalText(5000)],
  ['ref_work_name', 'text', optionalText(200)], ['ref_work_phone', 'text', optionalText(40)],
  ['ref_work_institution', 'text', optionalText(200)], ['ref_work_relation', 'text', optionalText(200)],
  ['ref_prof_name', 'text', optionalText(200)], ['ref_prof_phone', 'text', optionalText(40)],
  ['ref_prof_institution', 'text', optionalText(200)], ['ref_prof_relation', 'text', optionalText(200)],
  ['salary_expectation', 'numeric', optionalMoney], ['source_of_info', 'text', optionalText(500)],
  ['work_readiness', 'text', optionalText(500)], ['current_status', 'text', optionalText(500)],
  ['domicile_street_address', 'text', optionalText(500)], ['domicile_province_code', 'text', optionalText(20)],
  ['domicile_city_code', 'text', optionalText(20)], ['domicile_district_code', 'text', optionalText(20)],
  ['domicile_village_code', 'text', optionalText(20)], ['domicile_postal_code', 'text', optionalText(20)],
  ['bank_name', 'text', optionalText(200)], ['bank_account_no', 'text', optionalText(64)], ['bank_account_name', 'text', optionalText(200)],
  ['screen_willing_mon_sat', 'boolean', nullableBool], ['screen_domicile_jakbar', 'boolean', nullableBool],
  ['screen_willing_relocate', 'boolean', nullableBool], ['screen_bound_other_contract', 'boolean', nullableBool],
  ['gender', 'text', optionalText(20)], ['npwp_number', 'text', optionalText(40)], ['ptkp_status', 'text', optionalText(20)]
]
export const PROFILE_FIELD_NAMES = PROFILE_FIELDS.map(([name]) => name)
export const profileSchema = z.object(Object.fromEntries(PROFILE_FIELDS.map(([name, , schema]) => [name, schema]))).strict()
export const selfFillSchema = profileSchema.extend({ consent: z.boolean() }).strict()

export const offlineTestSchema = z.object({ test_type: text(200), manual_score: optionalText(100), manual_date: optionalDate, manual_note: optionalText(5000) }).strict()
export const conclusionSchema = z.object({ status: z.enum(['lulus', 'tidak_lulus', 'perlu_ditinjau']).nullable().optional().transform(value => value ?? null), note: optionalText(5000) }).strict()
export const documentStatusSchema = z.object({ status: z.enum(['lengkap', 'belum', 'na']), note: optionalText(5000) }).strict()
export const interviewSchema = z.object({ interview_date: optionalDate, hcga_interviewer_id: optionalUuid, user_interviewer_id: optionalUuid }).strict()
export const scoreSchema = z.object({ score: z.number().int().min(1).max(5).nullable(), evidence_text: optionalText(5000) }).strict()
export const finalizeSchema = z.object({ recommendation: z.enum(['direkomendasikan', 'dipertimbangkan_ulang', 'tidak_direkomendasikan']), followup_note: optionalText(5000) }).strict()
export const interviewScheduleSchema = z.object({
  jenis: z.enum(['test', 'wawancara']), date, time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), mode: z.enum(['online', 'offline'])
}).strict()
export const interviewOutcomeSchema = z.object({ outcome: z.enum(['selesai', 'tidak_hadir']) }).strict()
export const interviewHrNotesSchema = z.object({ hr_notes: optionalText(5000) }).strict()
export const interviewLetterSchema = z.object({
  test_type: optionalText(200), schedule_at: timestamp.nullable().optional().transform(value => value ?? null),
  timezone_label: optionalText(20), location_or_link: optionalText(1000), hcga_contact: optionalText(200),
  required_documents: z.array(z.string().max(200)).max(30).optional().transform(value => value ?? []), issued_by_employee_id: optionalUuid
}).strict()
export const offeringLetterSchema = z.object({
  position_title: optionalText(300), department_id: optionalUuid, employment_relationship: z.enum(['pkwt', 'pkwtt']),
  pkwt_duration: optionalText(100), base_salary: optionalMoney, allowance_note: optionalText(5000), join_date: optionalDate,
  work_location: optionalText(300), confirmation_deadline: timestamp.nullable().optional().transform(value => value ?? null),
  hcga_contact: optionalText(200), issued_by_employee_id: optionalUuid,
  // Stored verbatim as legacy jsonb ({ label, amount, note }); amount is a digit string in V17.37.
  remuneration_items: z.array(z.object({ label: z.string().max(200), amount: z.union([z.string().regex(/^\d{0,13}(\.\d{1,2})?$/), money]), note: z.string().max(500).nullable().optional() }).strict()).max(30),
  savings_deduction: money, direct_supervisor_name: optionalText(300)
}).strict()
export const offerResponseSchema = z.object({ response: z.enum(['menerima', 'menolak']) }).strict()
export const recruitSchema = z.object({
  employee_no: text(40), position_id: z.uuid(), work_location_id: z.uuid(), employment_type_id: z.uuid(),
  ptkp_code: optionalText(20), join_date: optionalDate, work_email: optionalText(254)
}).strict()
export const answersSchema = z.object({
  answers: z.record(z.string().regex(/^[a-z]{2,16}-[A-Za-z0-9-]{1,24}$/), z.union([z.number().int().min(-10).max(10), z.string().max(10)]))
    .refine(value => Object.keys(value).length <= 1160)
}).strict()
