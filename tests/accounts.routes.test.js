import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ viewer: null, result: null, calls: [] }))
vi.mock('../src/database/pool.js', () => ({ pool: { end: async () => {}, connect: async () => ({
  release() {}, async query(sql, values) {
    state.calls.push([sql, values])
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) || sql.includes('set_config')) return { rows: [] }
    if (sql.includes('p2_viewer()')) return { rows: [{ result: state.viewer }] }
    return { rows: [{ result: state.result }] }
  }
}) } }))
vi.mock('../src/modules/auth/auth.service.js', async original => ({ ...await original(),
  getMe: vi.fn(async () => ({ employee_id: '00000000-0000-4000-8000-000000000001', must_change_password: false })) }))

const id = '00000000-0000-4000-8000-000000000001'
let app
beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'accounts-test-only-jwt-secret-value-0001'
  const { buildApp } = await import('../src/app.js')
  app = buildApp(); app.log.level = 'silent'; await app.ready()
})
afterAll(async () => { await app?.close() })
beforeEach(() => {
  state.viewer = { employee_id: id, hcga: false, director: false, super_admin: false, fleet_editor: false, fleet_view: false }
  state.result = null; state.calls = []
})
const headers = () => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) })
const send = (method, url, payload) => app.inject({ method, url, headers: headers(), payload })
const business = () => state.calls.filter(([sql]) => sql.startsWith('SELECT public.') && !sql.includes('p2_viewer'))


it('limits V17 account management to Super Admin before any SQL', async () => {
  state.viewer = { ...state.viewer, hcga: true, director: true }
  for (const [method, url, payload] of [['GET', '/api/accounts'],
    ['POST', '/api/accounts', { employee_id: id, role: 'employee', password: 'Sementara123' }],
    ['PUT', `/api/accounts/${id}/role`, { role: 'function_admin' }],
    ['POST', `/api/accounts/employees/${id}/temporary-password`]]) {
    expect((await send(method, url, payload)).statusCode).toBe(403)
  }
  expect(business()).toEqual([])
})

it('maps account actions to fixed V17 functions with explicit enum casts', async () => {
  state.viewer = { ...state.viewer, super_admin: true }
  state.result = { login_email: 'dev@example.test' }
  expect((await send('POST', '/api/accounts', { employee_id: id, role: 'director', password: 'Sementara123' })).statusCode).toBe(200)
  expect((await send('PUT', `/api/accounts/${id}/role`, { role: 'director' })).statusCode).toBe(200)
  expect((await send('PUT', `/api/accounts/${id}/role`, { role: 'employee' })).statusCode).toBe(200)
  expect((await send('PUT', `/api/accounts/${id}/status`, { status: 'suspended' })).statusCode).toBe(200)
  expect((await send('POST', `/api/accounts/${id}/employee-link`, { employee_id: id, confirm_identity: false })).statusCode).toBe(200)
  expect((await send('PUT', `/api/accounts/${id}/email`, { new_email: 'baru@example.test' })).statusCode).toBe(200)
  expect((await send('PUT', `/api/accounts/employees/${id}/fingerprint`, { fingerprint_no: '17' })).statusCode).toBe(200)
  expect((await send('POST', `/api/accounts/employees/${id}/temporary-password`)).statusCode).toBe(200)
  const calls = business()
  expect(calls.map(([sql]) => /public\.([a-z_]+)\(/.exec(sql)[1])).toEqual(['api_create_employee_account', 'set_user_access_role',
    'set_user_access_role', 'set_account_status', 'api_link_account_to_employee', 'api_change_login_email', 'set_master_fingerprint_no', 'admin_set_employee_password'])
  expect(calls[1][1]).toEqual([id, 'function_admin', 'DIRECTOR'])
  expect(calls[2][1]).toEqual([id, 'employee', null])
  expect(calls[3][0]).toContain('$2::public.account_status')
  expect(calls[7][0]).toContain('p_new_password=>$2::text'); expect(calls[7][1]).toEqual([id, null])
})

it('rejects invalid account payloads, including super_admin escalation', async () => {
  state.viewer = { ...state.viewer, super_admin: true }
  expect((await send('PUT', `/api/accounts/${id}/role`, { role: 'super_admin' })).statusCode).toBe(400)
  expect((await send('PUT', `/api/accounts/${id}/status`, { status: 'deleted' })).statusCode).toBe(400)
  expect((await send('POST', '/api/accounts', { employee_id: id, role: 'employee', password: 'short' })).statusCode).toBe(400)
  expect((await send('POST', '/api/accounts', { employee_id: id, role: 'employee', password: 'x'.repeat(73) })).statusCode).toBe(400)
  expect((await send('PUT', `/api/accounts/employees/${id}/fingerprint`, { fingerprint_no: ' ' })).statusCode).toBe(400)
  expect((await send('POST', `/api/accounts/employees/${id}/temporary-password`, { new_password: 'Chosen123' })).statusCode).toBe(400)
  expect(business()).toEqual([])
})

it('requires explicit identity confirmation and a valid login email', async () => {
  state.viewer = { ...state.viewer, super_admin: true }
  expect((await send('POST', `/api/accounts/${id}/employee-link`, { employee_id: id })).statusCode).toBe(400)
  expect((await send('POST', `/api/accounts/${id}/employee-link`, { employee_id: id, confirm_identity: 'yes' })).statusCode).toBe(400)
  for (const new_email of ['not-an-email', 'a@b', ' ', 'x'.repeat(250) + '@e.co']) expect((await send('PUT', `/api/accounts/${id}/email`, { new_email })).statusCode).toBe(400)
  expect(business()).toEqual([])
  expect((await send('POST', `/api/accounts/${id}/employee-link`, { employee_id: id, confirm_identity: true })).statusCode).toBe(200)
  expect(business()[0][1]).toEqual([id, id, true])
})

it('never links or activates accounts during login', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  for (const file of readdirSync('src/modules/auth')) expect(readFileSync(`src/modules/auth/${file}`, 'utf8')).not.toMatch(/claim_employee_account|link_account_to_employee/)
  expect(readFileSync('database/migrations/031_account_identity_presence.sql', 'utf8')).toMatch(/REVOKE ALL ON FUNCTION public\.claim_employee_account\(\) FROM PUBLIC, armada_app_dev/)
})
