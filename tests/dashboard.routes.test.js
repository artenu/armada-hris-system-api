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
  expect((await app.inject({ url: '/api/dashboard/people-radar', headers: headers() })).statusCode).toBe(403)
  expect((await app.inject({ method: 'POST', url: `/api/dashboard/employees/${id}/confirm-permanent`, headers: headers(),
    payload: { assessment_id: id, note: null } })).statusCode).toBe(403)
  expect(state.calls.some(([sql]) => sql.includes('get_director_dashboard(') || sql.includes('get_attendance_dashboard_detail('))).toBe(false)
})

it('projects V17 People Radar and forwards only fixed, authorized legacy actions', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  state.result = { birthdays: [{ full_name: 'DEV Person', days_remaining: 2 }], employment_reminders: [] }
  const radar = await app.inject({ url: '/api/dashboard/people-radar', headers: headers() })
  expect(radar.statusCode).toBe(200)
  expect(radar.json().birthdays[0].full_name).toBe('DEV Person')
  expect(state.calls.some(([sql]) => sql === 'SELECT public.api_get_people_radar() AS result')).toBe(true)
  state.calls = []
  const followup = await app.inject({ method: 'POST', url: `/api/dashboard/employment-reminders/${id}/contract-followup`,
    headers: headers(), payload: { action: 'EXTENDED', note: 'DEV renewal', new_end_date: '2026-12-31' } })
  expect(followup.statusCode).toBe(200)
  expect(state.calls.some(([sql, values]) => sql.includes('public.record_contract_followup(') && values[0] === id && values[1] === 'EXTENDED')).toBe(true)
  state.calls = []
  const confirm = await app.inject({ method: 'POST', url: `/api/dashboard/employees/${id}/confirm-permanent`,
    headers: headers(), payload: { assessment_id: id, note: null } })
  expect(confirm.statusCode).toBe(200)
  expect(state.calls.some(([sql, values]) => sql.includes('public.confirm_employee_permanent(') && values[0] === id)).toBe(true)
  expect((await app.inject({ method: 'POST', url: `/api/dashboard/employment-reminders/${id}/contract-followup`,
    headers: headers(), payload: { action: 'DELETE', note: 'bad', new_end_date: null } })).statusCode).toBe(400)
})

it('keeps the HCGA Employee report separate from the general directory', async () => {
  expect((await app.inject({ url: '/api/employees/report?dimension=ptkp', headers: headers() })).statusCode).toBe(403)
  state.viewer = { ...state.viewer, hcga: true }
  state.result = { dimension: 'ptkp', groups: [{ label: 'TK/0', count: 1 }], total: 1, page: 1,
    page_size: 50, items: [{ employee_no: 'DEV-001', ptkp_code: 'TK/0' }] }
  const response = await app.inject({ url: '/api/employees/report?dimension=ptkp', headers: headers() })
  expect(response.statusCode).toBe(200)
  expect(response.json().items[0].ptkp_code).toBe('TK/0')
  expect(state.calls.some(([sql,values]) => sql.includes('api_get_employee_dynamic_report(') && values[0] === 'ptkp')).toBe(true)
  expect((await app.inject({ url: '/api/employees/report?dimension=salary', headers: headers() })).statusCode).toBe(400)
})

it('limits V17 leave balance and control card reports to HCGA', async () => {
  expect((await app.inject({ url: '/api/leave/balances?year=2026', headers: headers() })).statusCode).toBe(403)
  expect((await app.inject({ url: `/api/leave/employees/${id}/card?year=2026`, headers: headers() })).statusCode).toBe(403)
  expect(state.calls.some(([sql]) => sql.includes('get_all_leave_balances(') || sql.includes('get_employee_leave_card('))).toBe(false)
  state.viewer = { ...state.viewer, hcga: true }
  state.result = [{ employee_id: id, available: 12 }]
  const balances = await app.inject({ url: '/api/leave/balances?year=2026', headers: headers() })
  expect(balances.statusCode).toBe(200)
  expect(state.calls.some(([sql, values]) => sql.includes('get_all_leave_balances($1::integer)') && values[0] === 2026)).toBe(true)
  state.result = { employee: { employee_id: id }, entries: [] }
  const card = await app.inject({ url: `/api/leave/employees/${id}/card?year=2026`, headers: headers() })
  expect(card.statusCode).toBe(200)
  expect(state.calls.some(([sql, values]) => sql.includes('get_employee_leave_card(') && values[0] === id && values[1] === 2026)).toBe(true)
  expect((await app.inject({ url: '/api/leave/balances', headers: headers() })).statusCode).toBe(400)
  expect((await app.inject({ url: '/api/leave/employees/not-a-uuid/card?year=2026', headers: headers() })).statusCode).toBe(400)
})

it('lets only HCGA cancel an approved leave, with a required reason', async () => {
  const cancel = payload => app.inject({ method: 'POST', url: `/api/leave/requests/${id}/hcga-cancel`, headers: headers(), payload })
  expect((await cancel({ reason: 'Atasan salah setujui' })).statusCode).toBe(403)
  expect((await app.inject({ url: '/api/leave/approved?year=2026', headers: headers() })).statusCode).toBe(403)
  expect(state.calls.some(([sql]) => sql.includes('ops_hcga_cancel_leave('))).toBe(false)
  state.viewer = { ...state.viewer, hcga: true }
  state.result = [{ id, request_no: 'CUTI-1', leave_type: 'annual' }]
  expect((await app.inject({ url: '/api/leave/approved?year=2026', headers: headers() })).json().result[0].request_no).toBe('CUTI-1')
  expect(state.calls.some(([sql, values]) => sql.includes('api_hcga_approved_leaves($1::integer)') && values[0] === 2026)).toBe(true)
  state.result = { status: 'cancelled', balance_released: 2, attendance_days_recalculated: 1, future_days_cleared: 1, payroll_recalc_needed: false }
  const response = await cancel({ reason: 'Atasan salah setujui' })
  expect(response.statusCode).toBe(200)
  expect(response.json().result.balance_released).toBe(2)
  expect(state.calls.some(([sql, values]) => sql === 'SELECT public.ops_hcga_cancel_leave($1::uuid,$2::text) AS result' && values[0] === id && values[1] === 'Atasan salah setujui')).toBe(true)
  expect((await cancel({ reason: 'abc' })).statusCode).toBe(400)
  expect((await cancel({ reason: 'Alasan cukup', employee_id: id })).statusCode).toBe(400)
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

it('serves V17 dashboard widgets to HCGA/Director and narrows the Director workspace', async () => {
  expect((await app.inject({ url: '/api/dashboard/attendance-detail', headers: headers() })).statusCode).toBe(403)
  expect((await app.inject({ url: '/api/dashboard/hcga-command-summary', headers: headers() })).statusCode).toBe(403)
  expect((await app.inject({ url: '/api/dashboard/director', headers: headers() })).statusCode).toBe(403)
  state.viewer = { ...state.viewer, director: true }
  state.result = { period: { start_date: '2026-09-26', end_date: '2026-10-25' }, rows: [] }
  expect((await app.inject({ url: '/api/dashboard/attendance-detail', headers: headers() })).json().period.end_date).toBe('2026-10-25')
  state.result = { selected_period_id: id, profile: { full_name: 'DEV Director', id }, periods: [{ id, code: 'P1', extra: 1 }],
    pending_requests: [{ id, request_no: 'REQ-1', title: 'Cuti', details: 'private', payload: { start_date: '2026-10-01' }, requester_name: 'DEV' }],
    kpi_reviews: [{ id, employee_name: 'DEV', total_score: 88, reviewer_name: 'HCGA', scores: [{ name: 'Target', actual: 90, source: 'employee' }] }] }
  const response = await app.inject({ url: `/api/dashboard/director?period_id=${id}`, headers: headers() })
  expect(response.statusCode).toBe(200)
  const body = response.json()
  expect(body.pending_requests[0]).not.toHaveProperty('details'); expect(body.pending_requests[0]).not.toHaveProperty('payload')
  expect(body.kpi_reviews[0]).not.toHaveProperty('reviewer_name'); expect(body.kpi_reviews[0].scores[0]).not.toHaveProperty('source')
  expect(body.profile).not.toHaveProperty('id')
  expect(state.calls.some(([sql, values]) => sql.includes('get_director_dashboard($1::uuid)') && values[0] === id)).toBe(true)
  expect((await app.inject({ url: '/api/dashboard/director?period_id=bad', headers: headers() })).statusCode).toBe(400)
})
