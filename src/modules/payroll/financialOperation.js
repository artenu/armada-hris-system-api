import { LoginError } from '../auth/auth.service.js'
import { operation, parseArgs } from '../../shared/ops.js'

const optional = new Set(['p_start_period', 'p_note', 'p_manual_net', 'p_pph_manual_amount', 'p_lateness_occurrences', 'p_lateness_manual_amount'])
const pinNames = new Set(['p_pin', 'p_current_pin', 'p_new_pin'])

// Phase 4 mutation inputs are required unless the audited SQL signature has an
// intentionally nullable choice. The generic operation helper permits missing
// values for older slices, so the financial boundary tightens them here.
export function financialOperation(method, url, access, fn, args = '') {
  const inputs = parseArgs(args).filter(x => x.source === 'input')
  const guard = method === 'GET' ? undefined : ({ values }) => {
    for (const arg of inputs) {
      const value = values[arg.key]
      if (!optional.has(arg.name) && (value === null || value === undefined || value === '')) throw new LoginError(400, 'INVALID_REQUEST')
      if (pinNames.has(arg.name) && !/^[0-9]{6}$/.test(value ?? '')) throw new LoginError(400, 'INVALID_REQUEST')
      if (arg.cast === 'jsonb' && value != null && !Array.isArray(value) && (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)) throw new LoginError(400, 'INVALID_REQUEST')
      if (arg.name === 'p_choices' && !Array.isArray(value)) throw new LoginError(400, 'INVALID_REQUEST')
      if (arg.name === 'p_payload' && (Array.isArray(value) || !value || !Object.keys(value).length)) throw new LoginError(400, 'INVALID_REQUEST')
    }
    if (fn === 'advance_payroll_status' && !['calculated','approved','paid'].includes(values.status)) throw new LoginError(400, 'INVALID_REQUEST')
    if (fn === 'create_guided_payroll' && !['ARMADA','ARTHA'].includes(values.group)) throw new LoginError(400, 'INVALID_REQUEST')
    if (fn === 'set_payroll_direct_deduction' && !(values.amount >= 0 && values.amount <= 1e12)) throw new LoginError(400, 'INVALID_REQUEST')
    if (fn === 'set_employee_deposit_account' && !['active','excluded','refund_due','refunded'].includes(values.status)) throw new LoginError(400, 'INVALID_REQUEST')
    if ((fn === 'create_employee_loan' || fn === 'update_employee_loan') && !['single','installment'].includes(values.repayment_type)) throw new LoginError(400, 'INVALID_REQUEST')
  }
  return operation({ method, url, access, fn, args, guard })
}
