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
  process.env.JWT_ACCESS_SECRET = 'profile-workflow-test-secret-value-0123'
  const { buildApp } = await import('../src/app.js')
  app = buildApp(); app.log.level = 'silent'; await app.ready()
})
afterAll(async () => { await app?.close() })
beforeEach(() => {
  state.viewer = { employee_id: id, hcga: false, director: false, super_admin: false,
    fleet_editor: false, fleet_view: false }
  state.result = null; state.calls = []
})
const headers = () => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) })

it('allows only self-scoped profile draft read and rejects unknown edit fields', async () => {
  expect((await app.inject('/api/me/profile/edit')).statusCode).toBe(401)
  state.result = { status: 'draft', employee: { personal_email: null } }
  const read = await app.inject({ url: '/api/me/profile/edit', headers: headers() })
  expect(read.statusCode).toBe(200)
  expect(read.json().data.status).toBe('draft')
  const invalid = await app.inject({ method: 'PUT', url: '/api/me/profile/draft', headers: headers(),
    payload: { employee: { salary: 1000000 }, ktp: {}, domicile: {} } })
  expect(invalid.statusCode).toBe(400)
  expect(state.calls.some(([sql]) => sql.includes('save_my_employee_profile'))).toBe(false)
})

it('keeps HCGA review inaccessible to employee and Director', async () => {
  expect((await app.inject({ url: '/api/profile-reviews', headers: headers() })).statusCode).toBe(403)
  state.viewer = { ...state.viewer, director: true }
  expect((await app.inject({ url: '/api/profile-reviews', headers: headers() })).statusCode).toBe(403)
  expect(state.calls.some(([sql]) => sql.includes('get_profile_review_inbox'))).toBe(false)
})

it('projects HCGA inbox without returning unneeded function data', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  state.result = [{ employee_id: id, full_name: 'Employee', profile_status: 'submitted',
    bank_account_no: '1234', secret: 'hidden' }]
  const response = await app.inject({ url: '/api/profile-reviews', headers: headers() })
  expect(response.statusCode).toBe(200)
  expect(response.json().items[0]).toMatchObject({ employee_id: id, status: 'submitted' })
  expect(JSON.stringify(response.json())).not.toContain('hidden')
})

it('validates review outcomes and binds employee id as SQL parameter', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  const url = `/api/profile-reviews/${id}/decision`
  expect((await app.inject({ method: 'POST', url, headers: headers(), payload: {
    result: 'approved', missing_fields: [], note: null } })).statusCode).toBe(400)
  const response = await app.inject({ method: 'POST', url, headers: headers(), payload: {
    result: 'revision_requested', missing_fields: ['NIK'], note: 'Perbaiki NIK' } })
  expect(response.statusCode).toBe(200)
  expect(state.calls.find(([sql]) => sql.includes('review_employee_profile'))[1])
    .toEqual([id, 'revision_requested', '["NIK"]', 'Perbaiki NIK'])
})

it('allows the browser PATCH preflight used by Employee edits', async () => {
  const response = await app.inject({ method: 'OPTIONS', url: `/api/employees/${id}`,
    headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'PATCH' } })
  expect(response.statusCode).toBe(204)
  expect(response.headers['access-control-allow-methods']).toContain('PATCH')
})
