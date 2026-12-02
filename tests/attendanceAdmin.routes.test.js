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
  process.env.JWT_ACCESS_SECRET = 'attendance-admin-test-only-jwt-secret-01'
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

it('requires a token and HCGA before any attendance administration SQL', async () => {
  expect((await app.inject('/api/attendance/admin/settings')).statusCode).toBe(401)
  state.viewer = { ...state.viewer, director: true }
  for (const [method, url, payload] of [['GET', '/api/attendance/admin/settings'], ['GET', '/api/attendance/admin/roster'],
    ['GET', '/api/attendance/admin/daily?from=2026-09-26&to=2026-10-25'],
    ['POST', '/api/attendance/admin/manual', { employee_id: id, date: '2026-10-01', first_in: '08:00', last_out: null, status: 'present', reason: 'Lupa absen', duty_in: false, duty_out: false }],
    ['POST', '/api/attendance/admin/recalculate', { start: '2026-09-26', end: '2026-10-25' }]]) {
    expect((await send(method, url, payload)).statusCode).toBe(403)
  }
  expect(business()).toEqual([])
})

it('reads the narrow roster, settings and bounded daily matrix for HCGA', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  state.result = [{ id, employee_no: 'DEV-001' }]
  expect((await send('GET', '/api/attendance/admin/roster')).json().result[0].employee_no).toBe('DEV-001')
  expect((await send('GET', '/api/attendance/admin/daily?from=2026-09-26&to=2026-10-25')).statusCode).toBe(200)
  expect(business().some(([sql, values]) => sql.includes('api_attendance_admin_daily(') && values[0] === '2026-09-26' && values[1] === '2026-10-25')).toBe(true)
  expect((await send('GET', '/api/attendance/admin/daily?from=2026-09-26')).statusCode).toBe(400)
  expect((await send('GET', `/api/attendance/admin/periods/${id}/calendar`)).statusCode).toBe(200)
  expect(business().some(([sql, values]) => sql.includes('api_attendance_admin_period_calendar(') && values[0] === id)).toBe(true)
})

it('casts manual attendance time and status explicitly and rejects unknown statuses', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  state.result = { saved: true, had_existing: false }
  const body = { employee_id: id, date: '2026-10-01', first_in: '08:00', last_out: '17:05', status: 'duty_outside', reason: 'Dinas luar', duty_in: true, duty_out: false }
  expect((await send('POST', '/api/attendance/admin/manual', body)).statusCode).toBe(200)
  const [sql, values] = business().find(([text]) => text.includes('manual_attendance_correction('))
  expect(sql).toContain('$3::time'); expect(sql).toContain('$5::public.attendance_day_status')
  expect(values).toEqual([id, '2026-10-01', '08:00', '17:05', 'duty_outside', 'Dinas luar', true, false])
  expect((await send('POST', '/api/attendance/admin/manual', { ...body, status: 'deleted' })).statusCode).toBe(400)
  expect((await send('POST', '/api/attendance/admin/manual', { ...body, first_in: '25:00' })).statusCode).toBe(400)
  const range = { employee_id: id, start_date: '2026-10-01', end_date: '2026-10-03', first_in: null, last_out: null, status: 'leave', reason: 'Cuti' }
  expect((await send('POST', '/api/attendance/admin/manual-range', range)).statusCode).toBe(200)
  expect((await send('POST', '/api/attendance/admin/manual-range', { ...range, end_date: '2026-09-30' })).statusCode).toBe(400)
})

it('bounds fingerprint import batches to the V17 size and normalized row shape', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  state.result = { inserted: 1, skipped_existing: 0, unmatched_employee: 0 }
  const row = { employee_no: 'DEV-001', fingerprint_no: '7', attendance_date: '2026-10-01', first_in: '07:58', last_out: '', status: 'present', source_note: 'Impor DEV' }
  expect((await send('POST', '/api/attendance/admin/import', { rows: [row] })).statusCode).toBe(200)
  const [, values] = business().find(([sql]) => sql.includes('import_attendance_fill_blanks('))
  expect(JSON.parse(values[0])).toEqual([row])
  expect((await send('POST', '/api/attendance/admin/import', { rows: Array(151).fill(row) })).statusCode).toBe(400)
  expect((await send('POST', '/api/attendance/admin/import', { rows: [{ ...row, employee_id: id }] })).statusCode).toBe(400)
})

it('routes shift, pattern, override and period actions to fixed V17 functions', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  state.result = id
  expect((await send('POST', '/api/attendance/admin/shifts', { code: 'PAGI', name: 'Pagi', start_time: '08:00', end_time: '17:00', late_tolerance_minutes: 10, break_minutes: 60 })).statusCode).toBe(200)
  expect((await send('PUT', `/api/attendance/admin/shifts/${id}`, { name: 'Pagi', start_time: '08:30', end_time: '17:30', late_tolerance_minutes: 10, break_minutes: 60, effective_from: '2026-10-01', recalculate_from: null, recalculate_to: null })).statusCode).toBe(200)
  expect((await send('POST', '/api/attendance/admin/weekly-patterns', { code: 'P1', name: 'Pola', description: null, days: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, shift_id: null, is_off: true })) })).statusCode).toBe(200)
  expect((await send('POST', '/api/attendance/admin/pattern-assignments', { employee_ids: [id], pattern_id: id, calendar_id: null, effective_from: '2026-10-01', effective_until: null })).statusCode).toBe(200)
  expect((await send('POST', '/api/attendance/admin/schedule-overrides', { employee_ids: [id], start_date: '2026-10-01', end_date: '2026-10-02', shift_id: null, is_off: true, reason: 'Tukar OFF' })).statusCode).toBe(200)
  expect((await send('POST', '/api/attendance/admin/periods', { period_month: '2026-11-01' })).statusCode).toBe(200)
  expect((await send('POST', '/api/attendance/admin/recalculate', { start: '2026-09-26', end: '2026-10-25' })).statusCode).toBe(200)
  const functions = business().map(([sql]) => /public\.([a-z_]+)\(/.exec(sql)[1])
  expect(functions).toEqual(['api_create_shift', 'update_shift_version', 'save_weekly_shift_pattern', 'assign_weekly_pattern',
    'create_schedule_override', 'open_monthly_operational_period', 'recalculate_attendance_after_schedule'])
  expect((await send('POST', '/api/attendance/admin/weekly-patterns', { code: 'P1', name: 'Pola', description: null, days: [] })).statusCode).toBe(400)
  expect((await send('POST', '/api/attendance/admin/periods', { period_month: '2026-11-15' })).statusCode).toBe(400)
  expect((await send('POST', '/api/attendance/admin/pattern-assignments', { employee_ids: [], pattern_id: id, calendar_id: null, effective_from: '2026-10-01', effective_until: null })).statusCode).toBe(400)
})

it('manages attendance points through HCGA-only fixed functions with bounded radius', async () => {
  const point = { id: null, code: 'KTR-JKT', name: 'Kantor Jakarta', work_location_id: id, latitude: -6.19, longitude: 106.77, radius_m: 150, is_active: true }
  expect((await send('GET', '/api/attendance/admin/geofences')).statusCode).toBe(403)
  expect((await send('POST', '/api/attendance/admin/geofences', point)).statusCode).toBe(403)
  expect(business()).toEqual([])
  state.viewer = { ...state.viewer, hcga: true }
  state.result = { geofences: [], locations: [{ id, active_employees: 3, active_geofences: 0 }] }
  expect((await send('GET', '/api/attendance/admin/geofences')).json().result.locations[0].active_geofences).toBe(0)
  expect((await send('GET', `/api/attendance/admin/geofences/${id}/history`)).statusCode).toBe(200)
  state.result = id
  expect((await send('POST', '/api/attendance/admin/geofences', point)).statusCode).toBe(200)
  const [sql, values] = business().find(([text]) => text.includes('upsert_geofence('))
  expect(sql).toContain('p_radius_m=>$7::integer')
  expect(values).toEqual([null, 'KTR-JKT', 'Kantor Jakarta', id, -6.19, 106.77, 150, true])
  expect(business().map(([text]) => /public\.([a-z_]+)\(/.exec(text)[1])).toEqual(['api_attendance_geofences', 'api_attendance_geofence_history', 'upsert_geofence'])
  for (const bad of [{ radius_m: 30 }, { radius_m: 1500 }, { latitude: 95 }, { code: null }, { work_location_id: 'x' }]) {
    expect((await send('POST', '/api/attendance/admin/geofences', { ...point, ...bad })).statusCode).toBe(400)
  }
})
