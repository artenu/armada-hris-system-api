import { z } from 'zod'
import { authenticate } from '../../middleware/authenticate.js'
import { domainController, routeTable } from '../../shared/domain.js'
import { financialOperation as op } from './financialOperation.js'
import { payrollFileRoutes } from './payroll.files.js'

// Every endpoint names one audited legacy function. The SQL functions retain
// their own business and role checks inside the user-context transaction.
export const payrollRouteTable = [
  op('GET', '/api/me/payroll/slips', 'self', 'get_my_payslips'),
  op('GET', '/api/me/payroll/report-access', 'member', 'get_my_payroll_report_access'),
  op('GET', '/api/payroll/workspace', 'hcga', 'p4_payroll_workspace'),
  op('GET', '/api/payroll/creation-options', 'hcga', 'get_payroll_creation_options'),
  op('POST', '/api/payroll/runs', 'hcga', 'create_guided_payroll', 'p_start:date,p_end:date,p_group:text'),
  op('GET', '/api/payroll/runs/:id/detail', 'hcga', 'p4_payroll_detail', 'p_run_id:uuid@id'),
  op('GET', '/api/payroll/runs/:id/roster-preview', 'hcga', 'preview_payroll_roster', 'p_run_id:uuid@id'),
  op('PUT', '/api/payroll/runs/:id/roster', 'hcga', 'apply_payroll_roster', 'p_run_id:uuid@id,p_included_employee_ids:uuid[]'),
  op('POST', '/api/payroll/runs/:id/roster-checked', 'hcga', 'mark_payroll_roster_checked', 'p_run_id:uuid@id'),
  op('POST', '/api/payroll/runs/:id/ensure-policy', 'hcga', 'ensure_payroll_policy_roster', 'p_run_id:uuid@id'),
  op('PUT', '/api/payroll/runs/:id/policy-choices', 'hcga', 'save_payroll_policy_choices', 'p_run_id:uuid@id,p_choices:jsonb'),
  op('POST', '/api/payroll/runs/:id/prepare-inactive', 'hcga', 'prepare_payroll_inactive_exceptions', 'p_run_id:uuid@id'),
  op('PUT', '/api/payroll/runs/:id/validation-choices', 'hcga', 'set_payroll_validation_choices', 'p_run_id:uuid@id,p_choices:jsonb'),
  op('POST', '/api/payroll/runs/:id/calculate', 'hcga', 'calculate_payroll_workflow', 'p_run_id:uuid@id'),
  op('POST', '/api/payroll/runs/:id/recalculate-bpjs', 'hcga', 'recalculate_payroll_bpjs', 'p_run_id:uuid@id'),
  op('POST', '/api/payroll/runs/:id/validate', 'hcga', 'validate_reviewed_payroll', 'p_run_id:uuid@id'),
  op('POST', '/api/payroll/runs/:id/unvalidate', 'hcga', 'unvalidate_payroll', 'p_run_id:uuid@id,p_reason:text'),
  op('POST', '/api/payroll/runs/:id/status', 'hcga', 'advance_payroll_status', 'p_run_id:uuid@id,p_status:text'),
  op('POST', '/api/payroll/runs/:id/revision-step', 'hcga', 'set_payroll_revision_step', 'p_run_id:uuid@id,p_step:text,p_reason:text'),
  op('POST', '/api/payroll/runs/:id/reopen-locked', 'hcga', 'reopen_locked_payroll_for_revision', 'p_run_id:uuid@id,p_reason:text'),
  op('POST', '/api/payroll/runs/:id/reopen-paid', 'hcga', 'reopen_paid_payroll_for_revision', 'p_run_id:uuid@id,p_reason:text'),
  op('POST', '/api/payroll/runs/clone', 'hcga', 'clone_payroll_from_previous', 'p_source_run_id:uuid,p_target_start:date,p_target_end:date'),
  op('DELETE', '/api/payroll/runs/:id/draft', 'hcga', 'delete_payroll_draft', 'p_run_id:uuid@id'),
  op('POST', '/api/payroll/runs/:id/remove-employee', 'hcga', 'remove_payroll_employee', 'p_run_id:uuid@id,p_employee_id:uuid,p_reason:text'),
  op('POST', '/api/payroll/overrides', 'hcga', 'set_payroll_employee_override', 'p_result_id:uuid,p_pph_mode:text,p_pph_manual_amount:numeric,p_lateness_mode:text,p_lateness_occurrences:integer,p_lateness_manual_amount:numeric,p_reason:text'),
  op('POST', '/api/payroll/adjustments', 'hcga', 'set_payroll_income_adjustment', 'p_run_id:uuid,p_employee_id:uuid,p_type:text,p_description:text,p_amount:numeric'),
  op('POST', '/api/payroll/payment-decisions', 'hcga', 'set_payroll_payment_decision', 'p_result_id:uuid,p_approved:boolean,p_manual_net:numeric,p_note:text'),
  op('PUT', '/api/payroll/runs/:id/direct-deductions', 'hcga', 'set_payroll_direct_deduction', 'p_run_id:uuid@id,p_employee_id:uuid,p_amount:numeric,p_note:text'),
  op('PUT', '/api/payroll/results/:id/zero-pay-note', 'hcga', 'set_payroll_zero_pay_note', 'p_result_id:uuid@id,p_note:text'),
  op('POST', '/api/payroll/result-reviews', 'hcga', 'set_payroll_result_review', 'p_result_id:uuid,p_reviewed:boolean'),
  op('GET', '/api/payroll/financial-ledgers', 'hcga', 'get_payroll_financial_ledgers'),
  op('GET', '/api/payroll/report-grants', 'hcga', 'list_payroll_report_access_grants'),
  op('POST', '/api/payroll/report-grants', 'hcga', 'set_payroll_report_access_grant', 'p_employee_id:uuid,p_view_type:text,p_grant:boolean'),
  op('POST', '/api/payroll/verify-pin', 'hcga', 'verify_payroll_pin', 'p_pin:text'),
  op('POST', '/api/payroll/change-pin', 'hcga', 'change_payroll_pin', 'p_current_pin:text,p_new_pin:text'),
  op('POST', '/api/payroll/compensation/read', 'hcga', 'p4_employee_compensation_with_pin', 'p_employee_id:uuid,p_pin:text'),
  op('POST', '/api/payroll/compensation', 'hcga', 'save_employee_compensation_with_pin', 'p_employee_id:uuid,p_payload:jsonb,p_pin:text'),
  op('PUT', '/api/payroll/policy', 'hcga', 'p4_update_payroll_policy', 'p_payload:jsonb'),
  op('GET', '/api/payroll/runs/:id/accountability', 'view', 'p4_payroll_accountability', 'p_run_id:uuid@id'),
  op('PUT', '/api/payroll/runs/:id/accountability', 'hcga', 'p4_save_payroll_accountability', 'p_run_id:uuid@id,p_payload:jsonb'),
  op('GET', '/api/tax/runs/:id/pph21', 'member', 'get_payroll_pph21_view', 'p_run_id:uuid@id'),
  op('GET', '/api/payroll/runs/:id/entity-breakdown', 'member', 'get_payroll_entity_breakdown', 'p_run_id:uuid@id'),
  op('GET', '/api/payroll/director/final', 'director', 'get_director_payroll_final'),
  op('GET', '/api/payroll/director/accountability', 'director', 'get_director_payroll_accountability_rows', 'p_payroll_run_id:uuid'),
]

export async function payrollRoutes(app) {
  routeTable(app, payrollRouteTable, { unavailable: 'PAYROLL_UNAVAILABLE' })
  app.get('/api/me/payroll/report-periods', { preHandler: authenticate,
    handler: domainController({ access: 'member', unavailable: 'PAYROLL_UNAVAILABLE',
      query: z.object({ kind: z.enum(['PPH21', 'ENTITY_BREAKDOWN']) }).strict(),
      handler: async ({ client, query }) => {
        const sql = query.kind === 'PPH21'
          ? 'SELECT public.get_payroll_pph21_view(NULL::uuid) AS result'
          : 'SELECT public.get_payroll_entity_breakdown(NULL::uuid) AS result'
        const { rows } = await client.query(sql)
        return { items: rows[0]?.result?.available_periods ?? [] }
      } }) })
  payrollFileRoutes(app)
}
