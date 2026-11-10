import { call as defaultCall } from './recruitment.repository.js'
import { PROFILE_FIELDS, PROFILE_FIELD_NAMES } from './recruitment.schema.js'
import { LoginError } from '../auth/auth.service.js'

const json = value => JSON.stringify(value)
const profileValues = body => PROFILE_FIELDS.map(([name, cast]) => cast === 'jsonb' ? json(body[name]) : body[name])
const requisitionValues = (id, b) => [id, b.requester_employee_id, b.position_title, b.department_id, b.headcount, b.target_start_date,
  b.employment_relationship, b.pkwt_duration, b.reason_type, b.replacing_employee_id, b.workload_basis, b.salary_range_min,
  b.salary_range_max, b.budget_note, b.qual_age, b.qual_education, b.qual_skill, b.qual_experience, b.qual_competency]
const candidateValues = (id, b) => [id, b.candidate_name, b.position_level, b.department_id, b.position_type,
  b.screening_date, b.short_address, b.phone_no, b.requisition_id]

export function recruitmentService(call = defaultCall) {
  return {
    workspace: ({ client }) => call(client, 'workspace'),
    employeeOptions: async ({ client }) => ({ items: await call(client, 'employeeOptions') }),
    reference: async ({ client, params }) => ({ items: await call(client, 'reference', [params.kind]) }),
    regions: async ({ client, params, query }) => ({ items: await call(client, 'regions', [params.level, query.parent ?? null]) }),
    createRequisition: async ({ client, body }) => ({ id: await call(client, 'saveRequisition', requisitionValues(null, body)) }),
    updateRequisition: async ({ client, params, body }) => ({ id: await call(client, 'saveRequisition', requisitionValues(params.id, body)) }),
    verifyRequisition: ({ client, params }) => call(client, 'verifyRequisition', [params.id]),
    closeRequisition: ({ client, params, body }) => call(client, 'closeRequisition', [params.id, body.note]),
    createCandidate: async ({ client, body }) => ({ id: await call(client, 'saveCandidate', candidateValues(null, body)) }),
    updateCandidate: async ({ client, params, body }) => ({ id: await call(client, 'saveCandidate', candidateValues(params.id, body)) }),
    deleteCandidate: ({ client, params }) => call(client, 'deleteCandidate', [params.id]),
    addStatus: async ({ client, params, body }) => ({ id: await call(client, 'addStatus', [params.id, body.status, body.status_date, body.note]) }),
    saveProfile: async ({ client, params, body }) => ({ id: await call(client, 'saveProfile', [params.id, ...profileValues(body)]) }),
    selfFillLink: ({ client, params }) => call(client, 'selfFillLink', [params.id]),
    testSessionLink: ({ client, params }) => call(client, 'testSessionLink', [params.id]),
    addOfflineTest: async ({ client, params, body }) => ({ id: await call(client, 'addOfflineTest', [params.id, body.test_type, body.manual_score, body.manual_date, body.manual_note]) }),
    deleteTestAssignment: ({ client, params }) => call(client, 'deleteTestAssignment', [params.id]),
    testConclusion: ({ client, params, body }) => call(client, 'testConclusion', [params.id, body.status, body.note]),
    documentStatus: ({ client, params, body }) => call(client, 'documentStatus', [params.id, body.status, body.note]),
    createInterview: async ({ client, params, body }) => ({ id: await call(client, 'saveInterview', [null, params.id, body.interview_date, body.hcga_interviewer_id, body.user_interviewer_id]) }),
    updateInterview: async ({ client, params, body }) => ({ id: await call(client, 'saveInterview', [params.id, null, body.interview_date, body.hcga_interviewer_id, body.user_interviewer_id]) }),
    saveScore: ({ client, params, body }) => call(client, 'saveScore', [params.id, body.score, body.evidence_text]),
    finalizeInterview: ({ client, params, body }) => call(client, 'finalizeInterview', [params.id, body.recommendation, body.followup_note]),
    interviewSchedule: ({ client }) => call(client, 'interviewSchedule'),
    setInterviewSchedule: ({ client, params, body }) => call(client, 'setInterviewSchedule', [params.id, body.jenis, body.date, body.time, body.mode]),
    setInterviewOutcome: ({ client, params, body }) => call(client, 'setInterviewOutcome', [params.id, body.outcome]),
    saveInterviewHrNotes: ({ client, params, body }) => call(client, 'saveInterviewHrNotes', [params.id, body.hr_notes]),
    interviewLetter: ({ client, params, body }) => call(client, 'interviewLetter', [params.id, body.test_type, body.schedule_at,
      body.timezone_label, body.location_or_link, body.hcga_contact, json(body.required_documents), body.issued_by_employee_id]),
    offeringLetter: ({ client, params, body }) => call(client, 'offeringLetter', [params.id, body.position_title, body.department_id,
      body.employment_relationship, body.pkwt_duration, body.base_salary, body.allowance_note, body.join_date, body.work_location,
      body.confirmation_deadline, body.hcga_contact, body.issued_by_employee_id, json(body.remuneration_items),
      body.savings_deduction, body.direct_supervisor_name]),
    respondOffer: ({ client, params, body }) => call(client, 'respondOffer', [params.id, body.response]),
    recruit: async ({ client, params, body }) => ({ employee_id: await call(client, 'recruit', [params.id, body.employee_no,
      body.position_id, body.work_location_id, body.employment_type_id, body.ptkp_code, body.join_date, body.work_email]) }),

    // Anonymous links: only the candidate's own biodata draft is returned, never
    // internal ids, HCGA metadata, tokens or other candidates.
    selfFillForm: async ({ client, params }) => {
      const form = await call(client, 'selfFillForm', [params.token])
      const draft = form?.draft ?? {}
      return { candidate_name: form?.candidate_name ?? '', phone_no: form?.phone_no ?? null,
        draft: Object.fromEntries(PROFILE_FIELD_NAMES.map(name => [name, draft[name] ?? null])) }
    },
    submitSelfFill: async ({ client, params, body }) => {
      await call(client, 'submitSelfFill', [params.token, ...profileValues(body), body.consent])
      return { submitted: true }
    },
    publicRegions: async ({ client, params, query }) => ({ items: await call(client, 'publicRegions', [params.token, params.level, query.parent ?? null]) }),
    testSession: async ({ client, params }) => {
      const session = await call(client, 'testSession', [params.token])
      return { candidate_name: session.candidate_name, next_module_key: session.next_module_key ?? null,
        modules: (session.modules ?? []).map(({ module_key, test_type, status }) => ({ module_key, test_type, status })) }
    },
    testModule: async ({ client, params }) => {
      const module = await call(client, 'testModule', [params.token, params.moduleKey])
      return { candidate_name: module.candidate_name, module_key: module.module_key, test_type: module.test_type }
    },
    submitTestModule: async ({ client, params, body }) => {
      if (params.moduleKey !== 'pauli' && Object.keys(body.answers).length > 300) {
        throw new LoginError(400, 'INVALID_REQUEST')
      }
      const result = await call(client, 'submitTestModule', [params.token, params.moduleKey, json(body.answers)])
      return { done: result.done === true, next_module_key: result.next_module_key ?? null }
    }
  }
}

export const recruitment = recruitmentService()
