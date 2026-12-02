import { routeTable } from '../../shared/domain.js'
import { operation } from '../../shared/ops.js'

const op = (method, url, access, fn, args) => operation({ method, url, access, fn, args })

// KPI calculations, period sequencing, scoring and publication stay in the
// legacy SQL functions. Node gates by role family; mixed-role steps (direct
// manager scoring, own acknowledgement, manager drafts) are 'member' and the
// SQL decides using the organization structure and evaluator snapshots.
export const kpiRouteTable = [
  // V17.37 KPI review flow (KpiModule)
  op('GET', '/api/me/kpi/workspace', 'member', 'get_my_kpi_workspace', ''),
  op('GET', '/api/kpi/attendance-snapshot', 'member', 'get_kpi_attendance_snapshot', 'p_employee_id:uuid,p_start:date,p_end:date'),
  op('POST', '/api/kpi/reviews', 'member', 'submit_kpi_review_v3', 'p_employee_id:uuid,p_period_id:uuid,p_review_type:text,p_notes:text,p_measurements:jsonb'),
  op('POST', '/api/kpi/reviews/:id/submit', 'member', 'submit_kpi_for_approval', 'p_review_id:uuid@id'),
  op('POST', '/api/kpi/reviews/:id/approve', 'hcga', 'approve_and_publish_kpi', 'p_review_id:uuid@id'),
  op('POST', '/api/kpi/reviews/:id/director-approve', 'director', 'director_approve_kpi', 'p_review_id:uuid@id,p_note:text'),
  op('POST', '/api/kpi/reviews/:id/acknowledge', 'self', 'acknowledge_my_kpi_review', 'p_review_id:uuid@id'),
  op('POST', '/api/kpi/reviews/:id/return', 'hcga', 'return_kpi_review_to_draft', 'p_review_id:uuid@id,p_reason:text'),
  op('POST', '/api/kpi/reviews/:id/delete', 'member', 'delete_kpi_review', 'p_review_id:uuid@id,p_reason:text'),
  op('POST', '/api/kpi/templates', 'hcga', 'save_kpi_template', 'p_position_name:text,p_effective_from:date,p_change_note:text,p_parameters:jsonb'),
  // Operational cycle (KpiOperationalFlow)
  op('GET', '/api/kpi/operational-workspace', 'member', 'get_kpi_operational_workspace', ''),
  op('GET', '/api/kpi/periods/:id/detail', 'member', 'get_kpi_period_detail', 'p_period_id:uuid@id,p_employee_id:uuid'),
  // ASS addition (050): replaces the Supabase pg_cron auto_create_kpi_period job.
  op('POST', '/api/kpi/periods', 'hcga', 'create_kpi_period', 'p_start:date,p_end:date,p_code:text'),
  op('POST', '/api/kpi/periods/:id/open', 'hcga', 'open_kpi_operational_period', 'p_period_id:uuid@id'),
  op('POST', '/api/kpi/periods/:id/finalize', 'hcga', 'finalize_kpi_period', 'p_period_id:uuid@id'),
  op('GET', '/api/kpi/target-items/:id/evidence', 'member', 'get_kpi_evidence_entries', 'p_target_item_id:uuid@id'),
  op('POST', '/api/kpi/target-items/:id/evidence', 'hcga', 'add_kpi_evidence_entry', 'p_target_item_id:uuid@id,p_entry_date:date,p_description:text,p_status:text,p_note:text'),
  op('DELETE', '/api/kpi/evidence/:id', 'hcga', 'delete_kpi_evidence_entry', 'p_id:uuid@id'),
  op('PUT', '/api/kpi/cycle-reviews/:id/target-items', 'hcga', 'save_kpi_target_items', 'p_review_id:uuid@id,p_parameter_id:uuid,p_items:jsonb'),
  op('PUT', '/api/kpi/cycle-reviews/:id/realization', 'hcga', 'save_kpi_employee_realization', 'p_review_id:uuid@id,p_entries:jsonb,p_submit:boolean,p_takeover_reason:text'),
  op('PUT', '/api/kpi/cycle-reviews/:id/manager-scores', 'member', 'save_kpi_manager_scores', 'p_review_id:uuid@id,p_scores:jsonb,p_submit:boolean'),
  op('POST', '/api/kpi/cycle-reviews/:id/pull-system', 'hcga', 'pull_kpi_system_values', 'p_review_id:uuid@id'),
  op('POST', '/api/kpi/cycle-reviews/:id/finalize', 'hcga', 'finalize_kpi_cycle_review', 'p_review_id:uuid@id'),
  op('POST', '/api/kpi/cycle-reviews/:id/final-action', 'hcga', 'manage_final_kpi_review', 'p_review_id:uuid@id,p_action:text,p_reason:text'),
  // Governance (profiles, evaluator matrix)
  op('GET', '/api/kpi/governance', 'view', 'get_kpi_governance_workspace', ''),
  op('POST', '/api/kpi/profile-assignments', 'hcga', 'assign_kpi_profile', 'p_employee_id:uuid,p_profile_id:uuid,p_effective_from:date,p_note:text'),
  op('POST', '/api/kpi/evaluators', 'hcga', 'set_kpi_evaluator', 'p_employee_id:uuid,p_evaluator_id:uuid,p_step:text,p_effective_from:date,p_required:boolean,p_note:text'),
  op('PUT', '/api/kpi/job-profiles/:id', 'hcga', 'save_kpi_job_profile', 'p_profile_id:uuid@id,p_name:text,p_description:text,p_effective_from:date,p_status:text')
]

export async function kpiRoutes(app) {
  routeTable(app, kpiRouteTable, { unavailable: 'KPI_UNAVAILABLE' })
}
