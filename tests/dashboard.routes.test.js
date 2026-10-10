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
  process.env.JWT_ACCESS_SECRET = 'dashboard-test-only-jwt-secret-value-0123'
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

it('rejects unauthenticated and unauthorized dashboard reads before business SQL', async () => {
  expect((await app.inject('/api/dashboard/director-summary')).statusCode).toBe(401)
  expect((await app.inject({ url: '/api/dashboard/director-summary', headers: headers() })).statusCode).toBe(403)
  expect((await app.inject({ url: '/api/dashboard/hcga-attendance', headers: headers() })).statusCode).toBe(403)
  expect(state.calls.some(([sql]) => sql.includes('get_director_dashboard(') || sql.includes('get_attendance_dashboard_detail('))).toBe(false)
})

it('returns only summary fields from the existing Director function', async () => {
  state.viewer = { ...state.viewer, director: true }
  state.result = { selected_period_id: id, headcount: { active: 3 }, attendance: { present: 2 },
    pending_requests: [{ id }], kpi_reviews: [{ confidential: 'hidden' }] }
  const response = await app.inject({ url: '/api/dashboard/director-summary', headers: headers() })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ period_id: id, headcount: { active: 3 },
    attendance: { present: 2 }, pending_requests: 1 })
  expect(state.calls.some(([sql]) => sql === 'SELECT public.get_director_dashboard(NULL::uuid) AS result')).toBe(true)
})

it('aggregates HCGA attendance rows without returning employee identities', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  state.result = [{ full_name: 'hidden', status: 'late', late_minutes: 3 },
    { full_name: 'hidden', status: 'absent', late_minutes: 0 }]
  const response = await app.inject({ url: '/api/dashboard/hcga-attendance', headers: headers() })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({ recorded: 2, present: 1, late: 1, absent: 1 })
  expect(JSON.stringify(response.json())).not.toContain('hidden')
})
