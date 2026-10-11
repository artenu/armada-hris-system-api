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
  process.env.JWT_ACCESS_SECRET = 'tasks-test-only-jwt-secret-value-00000001'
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


it('scopes organization reads, writes and manager changes to the V17 roles before SQL', async () => {
  expect((await send('GET', '/api/organization')).statusCode).toBe(403)
  expect((await send('PUT', `/api/organization/employees/${id}/manager`, { manager_id: null })).statusCode).toBe(403)
  state.viewer = { ...state.viewer, director: true }
  expect((await send('GET', '/api/organization')).statusCode).toBe(200)
  expect((await send('POST', '/api/organization/units', { kind: 'department', parent_id: id, code: 'hcga', name: 'HCGA' })).statusCode).toBe(403)
  expect((await send('PUT', `/api/organization/employees/${id}/manager`, { manager_id: id })).statusCode).toBe(403)
  expect(business().map(([sql]) => /public\.([a-z_]+)\(/.exec(sql)[1])).toEqual(['api_organization_master'])
})

it('creates organization units only for Super Admin with a fixed kind whitelist', async () => {
  state.viewer = { ...state.viewer, super_admin: true, hcga: true }
  expect((await send('POST', '/api/organization/units', { kind: 'position', parent_id: id, code: 'spv', name: 'Supervisor', grade_id: id })).statusCode).toBe(200)
  expect((await send('POST', '/api/organization/units', { kind: 'division', parent_id: id, code: 'ops', name: 'Operasional', grade_id: id })).statusCode).toBe(200)
  const calls = business()
  expect(calls[0][1]).toEqual(['position', id, 'spv', 'Supervisor', id])
  expect(calls[1][1]).toEqual(['division', id, 'ops', 'Operasional', null])
  expect((await send('POST', '/api/organization/units', { kind: 'companies', parent_id: id, code: 'X', name: 'X' })).statusCode).toBe(400)
  expect((await send('PUT', `/api/organization/employees/${id}/manager`, { manager_id: null })).statusCode).toBe(200)
  expect(business().at(-1)[1]).toEqual([id, null])
})

it('maps employee task actions to the V17 functions and validates states', async () => {
  state.viewer = { ...state.viewer }
  expect((await send('GET', '/api/me/tasks')).statusCode).toBe(200)
  expect((await send('POST', '/api/me/tasks', { assignee_id: id, title: 'Laporan', description: 'Susun laporan', priority: 'high', due_at: null })).statusCode).toBe(200)
  expect((await send('POST', `/api/me/tasks/${id}/progress`, { status: 'in_progress', progress: 40, note: null })).statusCode).toBe(200)
  expect((await send('POST', `/api/me/tasks/${id}/review`, { accept: true, note: 'Baik' })).statusCode).toBe(200)
  expect((await send('POST', `/api/me/tasks/${id}/cross-approval`, { approve: false, note: null })).statusCode).toBe(200)
  expect(business().map(([sql]) => /public\.([a-z_]+)\(/.exec(sql)[1])).toEqual(['get_my_task_workspace', 'create_employee_task', 'update_my_task', 'review_employee_task', 'approve_cross_division_task'])
  expect((await send('POST', '/api/me/tasks', { assignee_id: id, title: 'X', description: 'Y', priority: 'critical', due_at: null })).statusCode).toBe(400)
  expect((await send('POST', `/api/me/tasks/${id}/progress`, { status: 'completed', progress: 100, note: null })).statusCode).toBe(400)
  expect((await send('POST', `/api/me/tasks/${id}/progress`, { status: 'in_progress', progress: 140, note: null })).statusCode).toBe(400)
})
