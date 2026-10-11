import { z } from 'zod'
import { routeTable, idParams } from '../../shared/domain.js'
import { operation } from '../../shared/ops.js'
import { LoginError } from '../auth/auth.service.js'

// V17 "Akun" (Super Admin). Each route names one audited V17 function, which
// repeats its own Super Admin / HCGA check; the account creation wrapper
// replaces V17's Supabase signUp() (migration 024).
const op = (method, url, fn, args, extra = {}) => operation({ method, url, access: 'superAdmin', fn, args, ...extra })
const sql = (method, url, body, query, values) => ({ method, url, access: 'superAdmin', body, params: idParams,
  handler: async ({ client, body: input, params }) => ({ result: (await client.query(query, values(input, params.id))).rows[0]?.result ?? null }) })
const required = (...keys) => ({ values }) => {
  if (keys.some(key => typeof values[key] !== 'string' || !values[key].trim())) throw new LoginError(400, 'INVALID_REQUEST')
}

const roleBody = z.object({ role: z.enum(['employee', 'function_admin', 'director']) }).strict()
const statusBody = z.object({ status: z.enum(['active', 'invited', 'suspended', 'disabled']) }).strict()

export const accountRouteTable = [
  op('GET', '/api/accounts', 'api_account_directory'),
  { method: 'POST', url: '/api/accounts', access: 'superAdmin',
    body: z.object({ employee_id: z.uuid(), role: z.enum(['employee', 'function_admin', 'director']),
      // bcrypt reads at most 72 bytes; V17 required at least 8 characters.
      password: z.string().min(8).max(72) }).strict(),
    handler: async ({ client, body }) => ({ result: (await client.query(
      'SELECT public.api_create_employee_account($1::uuid,$2::text,$3::text) AS result',
      [body.employee_id, body.role, body.password])).rows[0]?.result ?? null }) },
  // Explicit, identity-checked link (migration 031); login never links accounts.
  op('POST', '/api/accounts/:id/employee-link', 'api_link_account_to_employee', 'p_user_id:uuid@id,p_employee_id:uuid,p_confirm_identity:boolean',
    { guard: ({ values }) => { if (!values.employee_id || typeof values.confirm_identity !== 'boolean') throw new LoginError(400, 'INVALID_REQUEST') } }),
  sql('PUT', '/api/accounts/:id/status', statusBody,
    'SELECT public.set_account_status(p_user_id=>$1::uuid,p_status=>$2::public.account_status) AS result', (b, id) => [id, b.status]),
  // Same mapping as the V17 role select: Direktur is function_admin/DIRECTOR.
  sql('PUT', '/api/accounts/:id/role', roleBody,
    'SELECT public.set_user_access_role(p_user_id=>$1::uuid,p_role=>$2::public.app_role,p_function_code=>$3::text) AS result',
    (b, id) => [id, b.role === 'director' ? 'function_admin' : b.role,
      b.role === 'function_admin' ? 'HCGA' : b.role === 'director' ? 'DIRECTOR' : null]),
  // Login email only (employee contact email unchanged); revokes the account's sessions.
  op('PUT', '/api/accounts/:id/email', 'api_change_login_email', 'p_user_id:uuid@id,p_new_email:text', { guard: ({ values }) => {
    if (typeof values.new_email !== 'string' || values.new_email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.new_email.trim())) throw new LoginError(400, 'INVALID_REQUEST') } }),
  // Returns the generated temporary password once, as V17 displayed it once.
  op('POST', '/api/accounts/employees/:id/temporary-password', 'admin_set_employee_password', 'p_employee_id:uuid@id,p_new_password:text=null'),
  op('PUT', '/api/accounts/employees/:id/fingerprint', 'set_master_fingerprint_no', 'p_employee_id:uuid@id,p_fingerprint_no:text',
    { guard: required('fingerprint_no') })
]

export async function accountRoutes(app) {
  routeTable(app, accountRouteTable, { unavailable: 'ACCOUNTS_UNAVAILABLE' })
}
