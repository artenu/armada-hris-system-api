import { routeTable } from '../../shared/domain.js'
import { financialOperation as op } from '../payroll/financialOperation.js'

// V17.37 exposes these transitions to HCGA. It has no employee-originated
// kasbon request/approval SQL flow, so no such route is invented here.
export const depositRouteTable = [
  op('GET', '/api/deposits/recalculation-suggestions', 'hcga', 'get_deposit_recalculation_suggestions'),
  op('GET', '/api/deposits/refund-candidates', 'hcga', 'get_inactive_deposit_refund_candidates'),
  op('PUT', '/api/deposits/accounts/:id', 'hcga', 'set_employee_deposit_account', 'p_employee_id:uuid@id,p_amount_per_period:numeric,p_status:text,p_start_period:date,p_note:text'),
  op('POST', '/api/deposits/accounts/:id/recalculate', 'hcga', 'apply_employee_deposit_recalculation', 'p_employee_id:uuid@id,p_dry_run:boolean'),
  op('POST', '/api/deposits/accounts/:id/refund-request', 'hcga', 'submit_deposit_refund_request', 'p_employee_id:uuid@id'),
  op('POST', '/api/deposits/accounts/:id/refund-paid', 'hcga', 'confirm_deposit_refund_paid', 'p_employee_id:uuid@id'),
  op('POST', '/api/deposits/loans', 'hcga', 'create_employee_loan', 'p_employee_id:uuid,p_principal_amount:numeric,p_repayment_type:text,p_installment_count:integer,p_installment_amount:numeric,p_start_period:date,p_note:text'),
  op('PUT', '/api/deposits/loans/:id', 'hcga', 'update_employee_loan', 'p_loan_id:uuid@id,p_principal_amount:numeric,p_repayment_type:text,p_installment_count:integer,p_installment_amount:numeric,p_start_period:date,p_note:text'),
  op('POST', '/api/deposits/loans/:id/cancel', 'hcga', 'cancel_employee_loan', 'p_loan_id:uuid@id,p_reason:text'),
]

export async function depositRoutes(app) {
  routeTable(app, depositRouteTable, { unavailable: 'DEPOSITS_UNAVAILABLE' })
}
