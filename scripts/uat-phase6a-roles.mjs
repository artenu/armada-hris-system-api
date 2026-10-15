// Phase 6A pre-UAT: account states, role x module access matrix, cross-record
// denials, report/fleet grants and candidate-token boundary. In-process against
// a disposable UAT clone named in ASS_UAT_CLONE; no stored password is read.
// Synthetic fixtures (department, employee, account) are labelled UAT6A.
// Prints case results only (no personal data, tokens or passwords).
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import dotenv from 'dotenv'
import pg from 'pg'
import { backendRoot, validateTarget, verifyTargetConfig } from './seed-dev.mjs'

dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
const config = verifyTargetConfig()
validateTarget(config)
assert.ok(config.allowUatClone, 'Run only against a named UAT clone')
const { buildApp } = await import('../src/app.js')
const { pool } = await import('../src/database/pool.js')
const admin = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: config.database, user: 'postgres',
  password: process.env.DEV_SEED_ADMIN_PASSWORD ?? (await readFile(join(backendRoot, 'database/private/admin-password.txt'), 'utf8')).trim() })
await admin.connect()
const sql = async (text, values = []) => (await admin.query(text, values)).rows
assert.equal((await sql('SELECT current_database() AS n'))[0].n, config.database)
const app = buildApp(); app.log.level = 'silent'
await app.ready()

const cases = []
const record = (id, module, role, title, expected, actual, pass, note) => cases.push({ id, module, role, title, expected, actual, result: pass ? 'PASS' : 'FAIL', ...(note ? { note } : {}) })
const DENY = [401, 403, 404, 422]
const tokenFor = user => user ? app.jwt.sign({ sub: user }) : null
async function call(method, url, user, payload, headers = {}) {
  const response = await app.inject({ method, url, headers: { ...(user ? { authorization: `Bearer ${tokenFor(user)}` } : {}), ...headers },
    ...(payload === undefined ? {} : { payload }) })
  let body = null; try { body = response.json() } catch {}
  return { status: response.statusCode, body }
}
const userOf = async email => (await sql('SELECT user_id::text, employee_id::text FROM public.app_users WHERE email=$1', [email]))[0]
const E = await userOf('dev.employee@auth.ass.armada.internal')
const H = await userOf('dev.hcga@auth.ass.armada.internal')
const D = await userOf('dev.director@auth.ass.armada.internal')
const SA = await userOf('dev.superadmin@auth.ass.armada.internal')
assert.ok(E && H && D && SA)
const tag = 'UAT6A-' + randomBytes(3).toString('hex').toUpperCase()

try {
  // ---- Synthetic fixtures through Organisasi, Karyawan and Akun --------
  const company = (await sql('SELECT id::text FROM public.companies ORDER BY id LIMIT 1'))[0].id
  const unit = async (kind, parent) => {
    const response = await call('POST', '/api/organization/units', SA.user_id, { kind, parent_id: parent, code: `${tag}-${kind.slice(0, 3)}`.toUpperCase(), name: `${tag} ${kind}` })
    record(`ORG-${kind}`, 'Organisasi', 'SA', `create ${kind}`, 200, response.status, response.status === 200)
    const table = { department: 'departments', division: 'divisions', position: 'positions' }[kind]
    return (await sql(`SELECT id::text FROM public.${table} WHERE name=$1`, [`${tag} ${kind}`]))[0]?.id
  }
  const department = await unit('department', company)
  const division = await unit('division', department)
  const position = await unit('position', division)
  record('ORG-deny', 'Organisasi', 'D', 'director cannot add units', 'deny',
    (await call('POST', '/api/organization/units', D.user_id, { kind: 'department', parent_id: company, code: `${tag}-X`, name: `${tag} x` })).status,
    DENY.includes((await call('POST', '/api/organization/units', D.user_id, { kind: 'department', parent_id: company, code: `${tag}-Y`, name: `${tag} y` })).status))
  const reference = (await sql(`SELECT (SELECT id::text FROM public.work_locations ORDER BY id LIMIT 1) AS wl, (SELECT id::text FROM public.employment_types ORDER BY id LIMIT 1) AS et`))[0]
  const email = `${tag.toLowerCase()}.e2@example.test`
  const createdEmployee = await call('POST', '/api/employees', H.user_id, { employee_no: tag, full_name: `${tag} Second Employee`, position_id: position,
    work_location_id: reference.wl, employment_type_id: reference.et, join_date: '2026-10-01', work_email: email })
  record('EMP-create', 'Karyawan', 'H', 'create employee (other department)', 201, createdEmployee.status, [200, 201].includes(createdEmployee.status))
  const e2Employee = (await sql('SELECT id::text FROM public.employees WHERE work_email=$1', [email]))[0].id
  await call('PUT', `/api/organization/employees/${e2Employee}/manager`, H.user_id, { manager_id: D.employee_id })
  const temporary = randomBytes(12).toString('base64url') + 'Aa1!'
  const account = await call('POST', '/api/accounts', SA.user_id, { employee_id: e2Employee, role: 'employee', password: temporary })
  record('ACC-create', 'Akun', 'SA', 'create employee account (temporary password)', 200, account.status, account.status === 200)
  record('ACC-create-deny', 'Akun', 'H', 'HCGA cannot create accounts', 'deny',
    (await call('POST', '/api/accounts', H.user_id, { employee_id: e2Employee, role: 'employee', password: temporary })).status,
    DENY.includes((await call('POST', '/api/accounts', H.user_id, { employee_id: e2Employee, role: 'employee', password: temporary })).status))
  const login = account.body.result.login_email
  const E2 = await userOf(login)

  // ---- Account states and login (in-process limiter) --------------------
  const tryLogin = (password, identifier = login) => call('POST', '/api/auth/login', null, { identifier, password })
  const first = await tryLogin(temporary)
  record('AUTH-temp', 'Login', 'E2', 'temporary password logs in and requires change', '200 + must_change', `${first.status} ${first.body?.user?.must_change_password ?? first.body?.must_change_password}`,
    first.status === 200 && JSON.stringify(first.body).includes('must_change_password":true'))
  const blocked = await call('GET', '/api/me/profile/edit', E2.user_id)
  record('AUTH-temp-block', 'Login', 'E2', 'domain routes blocked until password changed', 403, blocked.status, blocked.status === 403)
  const finalPassword = randomBytes(12).toString('base64url') + 'Bb2@'
  record('AUTH-weak', 'Login', 'E2', 'weak new password rejected', 400,
    (await call('POST', '/api/auth/change-required-password', E2.user_id, { new_password: 'short' })).status,
    (await call('POST', '/api/auth/change-required-password', E2.user_id, { new_password: 'alllowercase123' })).status === 400)
  const changed = await call('POST', '/api/auth/change-required-password', E2.user_id, { new_password: finalPassword })
  record('AUTH-change', 'Login', 'E2', 'required password change', 200, changed.status, changed.status === 200)
  const relogin = await tryLogin(finalPassword)
  record('AUTH-login', 'Login', 'E2', 'new password logs in', 200, relogin.status, relogin.status === 200)
  const old = await tryLogin(temporary)
  record('AUTH-old', 'Login', 'E2', 'temporary password no longer valid', 401, old.status, old.status === 401)
  const unknown = await tryLogin('Wrong-password-1!', `${tag.toLowerCase()}.nobody@example.test`)
  record('AUTH-unknown', 'Login', 'anon', 'unknown account indistinguishable from wrong password', '401 INVALID_CREDENTIALS', `${unknown.status} ${unknown.body?.error}`,
    unknown.status === 401 && unknown.body?.error === 'INVALID_CREDENTIALS')
  const wrong = await tryLogin('Wrong-password-1!')
  record('AUTH-wrong', 'Login', 'E2', 'wrong password: generic 401, no detail', '401 INVALID_CREDENTIALS', `${wrong.status} ${wrong.body?.error}`,
    wrong.status === 401 && wrong.body?.error === 'INVALID_CREDENTIALS' && !('message' in (wrong.body ?? {})))
  // The limit is 5 attempts per account and IP each minute (login-rate-limit.js,
  // 637ace8). E2 has used 4 (temporary, new, old, wrong); the 6th is limited.
  await tryLogin('Wrong-password-1!')
  const limited = (await tryLogin('Wrong-password-1!')).status
  record('AUTH-rate', 'Login', 'anon', '6th login attempt for one account in a minute is rate-limited', 429, limited, limited === 429)
  const suspend = await call('PUT', `/api/accounts/${E2.user_id}/status`, SA.user_id, { status: 'suspended' })
  record('ACC-suspend', 'Akun', 'SA', 'suspend account', 200, suspend.status, suspend.status === 200)
  const suspendedUse = await call('GET', '/api/me/profile', E2.user_id)
  record('AUTH-suspended', 'Login', 'E2', 'suspended account token refused', 'deny', suspendedUse.status, DENY.includes(suspendedUse.status))
  await call('PUT', `/api/accounts/${E2.user_id}/status`, SA.user_id, { status: 'active' })
  record('AUTH-reactivated', 'Login', 'E2', 'reactivated account works', 200, (await call('GET', '/api/me/profile', E2.user_id)).status,
    (await call('GET', '/api/me/profile', E2.user_id)).status === 200)
  const unlinked = await call('GET', '/api/me/profile/edit', SA.user_id)
  record('AUTH-unlinked', 'Login', 'SA', 'unlinked Super Admin denied own-record edit screens', 'deny', unlinked.status, DENY.includes(unlinked.status))
  const ownAccount = await call('GET', '/api/me/profile', SA.user_id)
  record('AUTH-unlinked-profile', 'Login', 'SA', 'unlinked account sees only its own account block (employee null)', '200 employee=null',
    `${ownAccount.status} employee=${ownAccount.body?.employee}`, ownAccount.status === 200 && ownAccount.body?.employee === null && (ownAccount.body?.addresses ?? []).length === 0)

  // ---- Role x module matrix (V17 role semantics) -------------------------
  const roles = { anon: null, E: E.user_id, E2: E2.user_id, H: H.user_id, SA: SA.user_id, D: D.user_id }
  const run = (await sql(`SELECT id::text FROM public.payroll_runs WHERE status='paid' ORDER BY period_start DESC LIMIT 1`))[0].id
  const matrix = [
    // module, title, url, roles that must succeed (all others must be denied)
    ['Profil Saya', 'own employee profile edit', '/api/me/profile/edit', ['E', 'E2', 'H', 'D']],
    ['Karyawan', 'employee directory', '/api/employees', ['H', 'SA']],
    ['Karyawan', 'full biodata incl. tax/bank', `/api/employees/${E.employee_id}/full-profile`, ['H', 'SA']],
    ['Persetujuan', 'profile verification queue', '/api/profile-reviews', ['H', 'SA']],
    ['Absensi', 'attendance roster (admin)', '/api/attendance/admin/roster', ['H', 'SA']],
    ['Absensi Saya', 'own attendance periods', '/api/me/attendance/periods', ['E', 'E2', 'H', 'D']],
    ['Cuti / Izin', 'all-employee leave balances', '/api/leave/balances?year=2026', ['H', 'SA']],
    ['Cuti / Izin', 'own leave summary', '/api/me/leave/summary?year=2026', ['E', 'E2', 'H', 'D']],
    ['Rekrutmen', 'recruitment workspace', '/api/recruitment/workspace', ['H', 'SA', 'D']],
    ['HCGA work', 'work instructions', '/api/hcga/work-instructions', ['H', 'SA', 'D']],
    ['Handover', 'own handover notes', '/api/me/handover-notes', ['E', 'E2', 'H', 'D']],
    ['Inventaris Karyawan', 'asset register', '/api/inventory/workspace', ['H', 'SA']],
    ['Inventaris Saya', 'own inventory', '/api/me/inventory', ['E', 'E2', 'H', 'D']],
    ['Pelatihan', 'training admin workspace', '/api/training/workspace', ['H', 'SA', 'D']],
    ['Pelatihan', 'own training', '/api/me/training', ['E', 'E2', 'H', 'D']],
    ['Perjalanan Dinas', 'own trips', '/api/me/travel', ['E', 'E2', 'H', 'D']],
    ['Perjalanan Dinas', 'review workspace', '/api/travel/workspace', ['H', 'SA', 'D']],
    ['Aset Management', 'fleet workspace', '/api/fleet/workspace', ['H', 'SA', 'D']],
    ['Aset Management', 'fleet access grants', '/api/fleet/access-grants', ['H', 'SA']],
    ['Inventaris Kantor', 'office vehicle recap', '/api/office-vehicles/recap?year=2026&month=10', ['H', 'SA', 'D']],
    ['KPI', 'KPI governance', '/api/kpi/governance', ['H', 'SA', 'D']],
    ['KPI', 'own KPI workspace', '/api/me/kpi/workspace', ['E', 'E2', 'H', 'D', 'SA']],
    ['Assessment', 'assessment eligibility (admin)', '/api/assessments/eligibility', ['H', 'SA']],
    ['Payroll', 'payroll workspace', '/api/payroll/workspace', ['H', 'SA']],
    ['Payroll', 'run detail', `/api/payroll/runs/${run}/detail`, ['H', 'SA']],
    ['Payroll', 'report grants', '/api/payroll/report-grants', ['H', 'SA']],
    ['Slip Gaji', 'own payslips', '/api/me/payroll/slips', ['E', 'E2', 'H', 'D']],
    ['Laporan Eksekutif', 'director final payroll', '/api/payroll/director/final', ['D']],
    ['Kasbon & Deposit', 'refund candidates', '/api/deposits/refund-candidates', ['H', 'SA']],
    ['Penugasan', 'task workspace', '/api/me/tasks', ['E', 'E2', 'H', 'D', 'SA']],
    ['Pengumuman', 'announcement list', '/api/me/announcements', ['E', 'E2', 'H', 'D', 'SA']],
    ['Pengumuman', 'next document number (publish)', '/api/announcements/next-number?type=announcement', ['H', 'SA']],
    ['Chat Armada', 'coworkers', '/api/me/chat/coworkers', ['E', 'E2', 'H', 'D']],
    ['Akun', 'account directory', '/api/accounts', ['SA']],
    ['Organisasi', 'organization master', '/api/organization', ['H', 'SA', 'D']],
    ['Pengaturan', 'portal settings', '/api/me/portal-settings', ['E', 'E2', 'H', 'D', 'SA']],
    ['Beranda', 'director dashboard', '/api/dashboard/director', ['D']],
    ['Beranda', 'People Radar', '/api/dashboard/people-radar', ['H', 'SA']],
    ['Beranda', 'HCGA command summary', '/api/dashboard/hcga-command-summary', ['H', 'SA', 'D']],
    ['Shell', 'capabilities', '/api/me/capabilities', ['E', 'E2', 'H', 'D', 'SA']]
  ]
  let index = 0
  for (const [module, title, url, allowed] of matrix) {
    index++
    for (const [role, user] of Object.entries(roles)) {
      const response = await call('GET', url, user)
      const expected = allowed.includes(role) ? 200 : 'deny'
      record(`RBAC-${String(index).padStart(2, '0')}-${role}`, module, role, title, expected, response.status,
        expected === 200 ? response.status === 200 : DENY.includes(response.status))
    }
  }

  // ---- Cross-record (IDOR) denials ---------------------------------------
  // /api/me/requests/:id covers every request domain, including leave.
  const request = (await sql(`SELECT r.id::text FROM public.service_requests r WHERE r.requester_id=$1 ORDER BY created_at DESC LIMIT 1`, [E.employee_id]))[0]
  if (!request) cases.push({ id: 'IDOR-request', module: 'Layanan Saya', role: 'E2', title: "another employee's request", result: 'BLOCKED', note: 'E has no request in clone' })
  if (request) record('IDOR-request-owner', 'Layanan Saya', 'E', 'owner reads own request', 200, (await call('GET', `/api/me/requests/${request.id}`, E.user_id)).status,
    (await call('GET', `/api/me/requests/${request.id}`, E.user_id)).status === 200)
  if (request) record('IDOR-request', 'Layanan Saya', 'E2', "another employee's service request", 'deny', (await call('GET', `/api/me/requests/${request.id}`, E2.user_id)).status,
    DENY.includes((await call('GET', `/api/me/requests/${request.id}`, E2.user_id)).status))
  record('IDOR-employee', 'Karyawan', 'E2', 'employee detail of another employee', 'deny', (await call('GET', `/api/employees/${E.employee_id}`, E2.user_id)).status,
    DENY.includes((await call('GET', `/api/employees/${E.employee_id}`, E2.user_id)).status))
  record('IDOR-photo', 'Karyawan', 'E2', "another employee's photo link", 'deny', (await call('GET', `/api/employees/${E.employee_id}/photo-link`, E2.user_id)).status,
    DENY.includes((await call('GET', `/api/employees/${E.employee_id}/photo-link`, E2.user_id)).status))
  const slipsE2 = await call('GET', '/api/me/payroll/slips', E2.user_id)
  record('IDOR-slips', 'Slip Gaji', 'E2', 'new employee sees no other payslips', 0, (slipsE2.body?.result ?? []).length, slipsE2.status === 200 && (slipsE2.body?.result ?? []).length === 0)

  // ---- Grants: fleet (F) and payroll report (P) --------------------------
  record('GRANT-F-before', 'Aset Management', 'E2', 'no fleet grant: fleet workspace denied', 'deny', (await call('GET', '/api/fleet/workspace', E2.user_id)).status,
    DENY.includes((await call('GET', '/api/fleet/workspace', E2.user_id)).status))
  const grantF = await call('PUT', `/api/fleet/access-grants/${e2Employee}`, H.user_id, { grant: true })
  record('GRANT-F', 'Aset Management', 'H', 'grant FULL fleet access', 200, grantF.status, grantF.status === 200)
  for (const [title, url] of [['fleet workspace', '/api/fleet/workspace'], ['fleet documents', '/api/fleet/documents'], ['service dashboard', '/api/fleet/service-dashboard']]) {
    const response = await call('GET', url, E2.user_id)
    record(`GRANT-F-${title}`, 'Aset Management', 'F', `fleet grantee: ${title}`, 200, response.status, response.status === 200)
  }
  const capsF = await call('GET', '/api/me/capabilities', E2.user_id)
  record('GRANT-F-caps', 'Shell', 'F', 'capabilities expose fleet menu', 'fleet_view', JSON.stringify(capsF.body), capsF.body?.fleet_view === true)
  record('GRANT-F-scope', 'Aset Management', 'F', 'fleet grantee still denied payroll', 'deny', (await call('GET', '/api/payroll/workspace', E2.user_id)).status,
    DENY.includes((await call('GET', '/api/payroll/workspace', E2.user_id)).status))
  const revokeF = await call('PUT', `/api/fleet/access-grants/${e2Employee}`, H.user_id, { grant: false })
  record('GRANT-F-revoke', 'Aset Management', 'H', 'revoke fleet access takes effect', 'deny', (await call('GET', '/api/fleet/workspace', E2.user_id)).status,
    revokeF.status === 200 && DENY.includes((await call('GET', '/api/fleet/workspace', E2.user_id)).status))

  const entityUrl = `/api/payroll/runs/${run}/entity-breakdown`
  record('GRANT-P-before', 'Laporan Payroll', 'E', 'no report grant: entity breakdown denied', 'deny', (await call('GET', entityUrl, E.user_id)).status,
    DENY.includes((await call('GET', entityUrl, E.user_id)).status))
  const grantP = await call('POST', '/api/payroll/report-grants', H.user_id, { employee_id: E.employee_id, view_type: 'ENTITY_BREAKDOWN', grant: true })
  record('GRANT-P', 'Laporan Payroll', 'H', 'grant ENTITY_BREAKDOWN report', 200, grantP.status, grantP.status === 200)
  record('GRANT-P-view', 'Laporan Payroll', 'P', 'grantee reads entity breakdown', 200, (await call('GET', entityUrl, E.user_id)).status,
    (await call('GET', entityUrl, E.user_id)).status === 200)
  record('GRANT-P-scope', 'Laporan Payroll', 'P', 'ENTITY grant does not open PPh21 view', 'deny', (await call('GET', `/api/tax/runs/${run}/pph21`, E.user_id)).status,
    DENY.includes((await call('GET', `/api/tax/runs/${run}/pph21`, E.user_id)).status))
  record('GRANT-P-other', 'Laporan Payroll', 'E2', 'non-grantee still denied', 'deny', (await call('GET', entityUrl, E2.user_id)).status,
    DENY.includes((await call('GET', entityUrl, E2.user_id)).status))
  await call('POST', '/api/payroll/report-grants', H.user_id, { employee_id: E.employee_id, view_type: 'ENTITY_BREAKDOWN', grant: false })
  record('GRANT-P-revoke', 'Laporan Payroll', 'H', 'revoked grant denies again', 'deny', (await call('GET', entityUrl, E.user_id)).status,
    DENY.includes((await call('GET', entityUrl, E.user_id)).status))

  // ---- Payroll PIN ---------------------------------------------------------
  const pin = await call('POST', '/api/payroll/verify-pin', H.user_id, { pin: '000000' })
  record('PAY-PIN-wrong', 'Payroll', 'H', 'wrong payroll PIN rejected', 'deny/false', `${pin.status} ${JSON.stringify(pin.body?.result ?? pin.body?.error)}`,
    pin.status !== 200 || pin.body?.result === false || pin.body?.result?.valid === false)
  const compensation = await call('POST', '/api/payroll/compensation/read', H.user_id, { employee_id: E.employee_id, pin: '000000' })
  record('PAY-PIN-comp', 'Payroll', 'H', 'compensation read without correct PIN refused', 'deny', compensation.status, DENY.includes(compensation.status) || compensation.status === 422)

  // ---- Candidate (public token) -------------------------------------------
  const candidate = (await sql('SELECT id::text FROM public.hcga_recruitment_candidates ORDER BY created_at DESC LIMIT 1').catch(() => []))[0]
  if (candidate) {
    const link = await call('POST', `/api/recruitment/candidates/${candidate.id}/self-fill-link`, H.user_id, {})
    const token = /[A-Za-z0-9_-]{20,}/.exec(JSON.stringify(link.body?.result ?? link.body ?? ''))?.[0]
    record('CAND-link', 'Rekrutmen', 'H', 'issue candidate self-fill link', 200, link.status, link.status === 200 && Boolean(token))
    record('CAND-link-deny', 'Rekrutmen', 'E', 'employee cannot issue candidate links', 'deny', (await call('POST', `/api/recruitment/candidates/${candidate.id}/self-fill-link`, E.user_id, {})).status,
      DENY.includes((await call('POST', `/api/recruitment/candidates/${candidate.id}/self-fill-link`, E.user_id, {})).status))
    if (token) {
      const form = await call('GET', `/api/public/candidate/self-fill/${token}`, null)
      const publicForm = form.status === 404 ? await call('GET', `/api/public/candidate/self-fill/${token}`, null) : form
      record('CAND-open', 'Rekrutmen', 'C', 'candidate opens self-fill form anonymously', 200, publicForm.status, publicForm.status === 200)
    }
    const bogus = 'x'.repeat(43)
    const invalid = [await call('GET', `/api/public/candidate/self-fill/${bogus}`, null), await call('GET', `/api/public/candidate/self-fill/${bogus}`, null)]
    record('CAND-invalid', 'Rekrutmen', 'C', 'invalid candidate token refused', 'deny', invalid.map(r => r.status).join('/'), invalid.every(r => [400, 404, 410].includes(r.status)))
  } else {
    cases.push({ id: 'CAND', module: 'Rekrutmen', role: 'C', title: 'candidate token', result: 'BLOCKED', note: 'no candidate in clone' })
  }

  // ---- Module workflows not covered by the reused suites -----------------
  const ok = (id, module, role, title, response, expected = 200) =>
    record(id, module, role, title, expected, response.status, expected === 'deny' ? DENY.includes(response.status) : response.status === expected)
  ok('WF-leave-card', 'Cuti / Izin', 'H', 'employee leave control card data', await call('GET', `/api/leave/employees/${E.employee_id}/card?year=2026`, H.user_id))
  ok('WF-leave-card-deny', 'Cuti / Izin', 'E', 'employee cannot read leave cards', await call('GET', `/api/leave/employees/${E.employee_id}/card?year=2026`, E.user_id), 'deny')
  const edited = await call('PATCH', `/api/employees/${e2Employee}`, H.user_id, { full_name: `${tag} Second Employee Edited`, position_id: position,
    work_location_id: reference.wl, employment_type_id: reference.et, join_date: '2026-10-01', work_email: email, status: 'active', note: `${tag} UAT edit` })
  ok('WF-employee-edit', 'Karyawan', 'H', 'edit employee identity/organization', edited)
  ok('WF-employee-edit-deny', 'Karyawan', 'D', 'director cannot edit employees', await call('PATCH', `/api/employees/${e2Employee}`, D.user_id, { full_name: 'x', position_id: position,
    work_location_id: reference.wl, employment_type_id: reference.et, join_date: '2026-10-01', work_email: email, status: 'active' }), 'deny')
  const persisted = (await sql('SELECT full_name FROM public.employees WHERE id=$1', [e2Employee]))[0].full_name
  // V17 SQL stores employee names upper-cased.
  record('WF-employee-persisted', 'Karyawan', 'H', 'edit persisted (V17 upper-cases names), denied edit did not', `${tag} SECOND EMPLOYEE EDITED`, persisted, persisted === `${tag} Second Employee Edited`.toUpperCase())

  const title = `${tag} pengumuman`
  const published = await call('POST', '/api/announcements', H.user_id, { title, content: `${tag} isi`, type: 'announcement', target_type: 'all', important: true,
    published_at: new Date(Date.now() - 60000).toISOString(), expires_at: null })
  ok('WF-ann-publish', 'Pengumuman', 'H', 'publish all-staff announcement', published)
  ok('WF-ann-publish-deny', 'Pengumuman', 'D', 'director cannot publish (V17 SQL rejects)', await call('POST', '/api/announcements', D.user_id, { title: `${tag} x`, content: 'x',
    type: 'announcement', target_type: 'all', important: false, published_at: null, expires_at: null }), 'deny')
  const listed = (await call('GET', '/api/me/announcements', E2.user_id)).body?.result ?? []
  const announcement = listed.find(item => item.title === title)
  record('WF-ann-visible', 'Pengumuman', 'E2', 'employee sees it as unread and important', 'unread', announcement ? `read=${announcement.is_read}` : 'missing',
    Boolean(announcement) && announcement.is_read === false && announcement.is_important === true)
  if (announcement) {
    ok('WF-ann-read', 'Pengumuman', 'E2', 'mark as read', await call('POST', `/api/me/announcements/${announcement.id}/read`, E2.user_id, {}))
    const after = ((await call('GET', '/api/me/announcements', E2.user_id)).body?.result ?? []).find(item => item.id === announcement.id)
    record('WF-ann-read-state', 'Pengumuman', 'E2', 'read state persisted per employee', true, after?.is_read, after?.is_read === true)
  }

  const task = await call('POST', '/api/me/tasks', D.user_id, { assignee_id: e2Employee, title: `${tag} tugas`, description: `${tag} deskripsi`, priority: 'normal',
    due_at: new Date(Date.now() + 86400000).toISOString() })
  ok('WF-task-create', 'Penugasan', 'D', 'manager assigns a task to a direct report', task)
  const taskId = (await sql('SELECT id::text FROM public.employee_tasks WHERE title=$1', [`${tag} tugas`]).catch(() => []))[0]?.id
  if (taskId) {
    ok('WF-task-progress', 'Penugasan', 'E2', 'assignee reports progress', await call('POST', `/api/me/tasks/${taskId}/progress`, E2.user_id, { status: 'in_progress', progress: 40, note: `${tag} progres` }))
    ok('WF-task-progress-deny', 'Penugasan', 'E', 'unrelated employee cannot update the task', await call('POST', `/api/me/tasks/${taskId}/progress`, E.user_id, { status: 'in_progress', progress: 90, note: 'x' }), 'deny')
  } else cases.push({ id: 'WF-task-progress', module: 'Penugasan', role: 'E2', title: 'assignee reports progress', result: 'BLOCKED', note: 'task table not found by name' })

  ok('WF-chat-send', 'Chat Armada', 'E2', 'send a chat message to a coworker', await call('POST', `/api/me/chat/${E.employee_id}/messages`, E2.user_id, { body: `${tag} halo` }))
  const thread = (await call('GET', `/api/me/chat/${E2.employee_id}/messages`, E.user_id)).body?.result ?? []
  record('WF-chat-receive', 'Chat Armada', 'E', 'recipient reads the message', 'message present', thread.length, JSON.stringify(thread).includes(`${tag} halo`))
  ok('WF-chat-unlinked', 'Chat Armada', 'SA', 'unlinked account cannot chat', await call('POST', `/api/me/chat/${E.employee_id}/messages`, SA.user_id, { body: 'x' }), 'deny')

  ok('WF-settings-theme', 'Pengaturan', 'E2', 'save theme and compact mode', await call('PUT', '/api/me/portal-preferences', E2.user_id, { theme: 'ocean', compact_mode: true }))
  const settings = (await call('GET', '/api/me/portal-settings', E2.user_id)).body?.result
  record('WF-settings-persisted', 'Pengaturan', 'E2', 'preference persisted', 'ocean', JSON.stringify(settings ?? {}).includes('ocean'), JSON.stringify(settings ?? {}).includes('ocean'))
  ok('WF-settings-invalid', 'Pengaturan', 'E2', 'unknown theme rejected', await call('PUT', '/api/me/portal-preferences', E2.user_id, { theme: 'neon', compact_mode: false }), 400)
  const ownPassword = randomBytes(12).toString('base64url') + 'Cc3#'
  ok('WF-own-password', 'Pengaturan', 'E2', 'change own password', await call('POST', '/api/auth/change-password', E2.user_id, { new_password: ownPassword }))
  ok('WF-own-password-weak', 'Pengaturan', 'E2', 'weak own password rejected', await call('POST', '/api/auth/change-password', E2.user_id, { new_password: 'weakpassword' }), 400)

  const summary = cases.reduce((acc, item) => { acc[item.result] = (acc[item.result] ?? 0) + 1; return acc }, {})
  const failures = cases.filter(item => item.result !== 'PASS')
  const out = join(backendRoot, 'database/private/phase6a-roles.json')
  await writeFile(out, JSON.stringify({ database: config.database, tag, summary, cases }, null, 1))
  console.log(JSON.stringify({ database: config.database, tag, total: cases.length, summary, failures }, null, 1))
} finally {
  await app.close(); await pool.end().catch(() => {}); await admin.end()
}
