import { routeTable } from '../../shared/domain.js'
import { operation } from '../../shared/ops.js'

const op = (method, url, access, fn, args) => operation({ method, url, access, fn, args })

// Employee assessments (V2) and organizational assessment cycles. Status
// transitions, score aggregation, recommendation rules and audit logs stay in
// SQL; supervisor/director/self steps are decided there from evaluator tasks.
export const assessmentRouteTable = [
  op('GET', '/api/assessments/workspace', 'member', 'get_assessment_workspace_v2', ''),
  op('GET', '/api/assessments/eligibility', 'hcga', 'get_assessment_eligibility', ''),
  op('POST', '/api/assessments', 'hcga', 'create_assessment_v2', 'p_employee_id:uuid,p_kind:text,p_start:date,p_end:date,p_effective_date:date'),
  op('GET', '/api/assessments/:id', 'member', 'get_assessment_detail_v2', 'p_assessment_id:uuid@id'),
  op('PUT', '/api/assessments/:id/scores', 'member', 'save_assessment_scores_v2', 'p_assessment_id:uuid@id,p_component:text,p_entries:jsonb'),
  op('PUT', '/api/assessments/:id/interview', 'hcga', 'save_assessment_interview_v1568', 'p_assessment_id:uuid@id,p_summary:text,p_recommendation:text'),
  op('POST', '/api/assessments/:id/actions', 'member', 'assessment_action_v2', 'p_assessment_id:uuid@id,p_action:text,p_note:text'),
  op('POST', '/api/assessments/:id/admin-actions', 'hcga', 'assessment_admin_mutation_v2', 'p_assessment_id:uuid@id,p_action:text,p_payload:jsonb'),

  op('GET', '/api/org-assessments/workspace', 'member', 'get_assessment_workspace', ''),
  op('POST', '/api/org-assessments/cycles', 'hcga', 'create_assessment_cycle', 'p_code:text,p_start_date:date,p_end_date:date'),
  op('POST', '/api/org-assessments/cycles/:id/open', 'hcga', 'open_assessment_cycle', 'p_cycle_id:uuid@id'),
  op('POST', '/api/org-assessments/cycles/:id/close', 'hcga', 'close_assessment_cycle', 'p_cycle_id:uuid@id'),
  op('GET', '/api/org-assessments/cycles/:id/recap', 'view', 'get_assessment_recap', 'p_cycle_id:uuid@id'),
  op('GET', '/api/org-assessments/responses/:id', 'member', 'get_assessment_response_detail', 'p_response_id:uuid@id'),
  op('PUT', '/api/org-assessments/responses/:id/answers', 'member', 'save_assessment_answers', 'p_response_id:uuid@id,p_answers:jsonb'),
  op('POST', '/api/org-assessments/responses/:id/submit', 'self', 'submit_assessment_response', 'p_response_id:uuid@id'),
  op('PUT', '/api/org-assessments/responses/:id/interview', 'hcga', 'record_assessment_interview', 'p_response_id:uuid@id,p_answers:jsonb,p_mark_done:boolean'),
  op('POST', '/api/org-assessments/responses/:id/reviewed', 'hcga', 'mark_assessment_response_reviewed', 'p_response_id:uuid@id'),
  op('POST', '/api/org-assessments/responses/:id/reopen', 'hcga', 'reopen_assessment_response', 'p_response_id:uuid@id'),
  op('POST', '/api/org-assessments/findings', 'hcga', 'save_assessment_finding', 'p_id:uuid=null,p_cycle_id:uuid,p_response_id:uuid,p_division_name:text,p_category:text,p_finding_text:text,p_root_cause:text,p_priority:text'),
  op('PUT', '/api/org-assessments/findings/:id', 'hcga', 'save_assessment_finding', 'p_id:uuid@id,p_cycle_id:uuid,p_response_id:uuid,p_division_name:text,p_category:text,p_finding_text:text,p_root_cause:text,p_priority:text'),
  op('DELETE', '/api/org-assessments/findings/:id', 'hcga', 'delete_assessment_finding', 'p_id:uuid@id'),
  op('POST', '/api/org-assessments/recommendations', 'hcga', 'save_assessment_recommendation', 'p_id:uuid=null,p_finding_id:uuid,p_kebutuhan:text,p_rekomendasi:text,p_pic_employee_id:uuid,p_target_date:date,p_status:text'),
  op('PUT', '/api/org-assessments/recommendations/:id', 'hcga', 'save_assessment_recommendation', 'p_id:uuid@id,p_finding_id:uuid,p_kebutuhan:text,p_rekomendasi:text,p_pic_employee_id:uuid,p_target_date:date,p_status:text'),
  op('DELETE', '/api/org-assessments/recommendations/:id', 'hcga', 'delete_assessment_recommendation', 'p_id:uuid@id')
]

export async function assessmentRoutes(app) {
  routeTable(app, assessmentRouteTable, { unavailable: 'ASSESSMENT_UNAVAILABLE' })
}
