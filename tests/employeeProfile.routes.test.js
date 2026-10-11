import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ viewer: null, result: null, calls: [], fail: null, ops: [], existing: [] }))
vi.mock('../src/storage/storage.js', async original => ({ ...await original(),
  storage: { put: async (b, p) => { state.ops.push(['put', p]) }, remove: async (b, p) => { state.ops.push(['remove', p]) },
    exists: async (b, p) => state.existing.includes(p), move: async (b, from, to) => { state.ops.push(['move', from, to]) } } }))
vi.mock('../src/database/pool.js', () => ({ pool: { end: async () => {}, connect: async () => ({
  release() {}, async query(sql, values) {
    state.calls.push([sql, values])
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) || sql.includes('set_config')) return { rows: [] }
    if (sql.includes('p2_viewer()')) return { rows: [{ result: state.viewer }] }
    if (state.fail && sql.includes(state.fail)) { const error = new Error('Judul dan isi atau lampiran wajib diisi'); error.code = 'P0001'; throw error }
    return { rows: [{ result: state.result }] }
  }
}) } }))
vi.mock('../src/modules/auth/auth.service.js', async original => ({ ...await original(),
  getMe: vi.fn(async () => ({ employee_id: '00000000-0000-4000-8000-000000000001', must_change_password: false })) }))

const id = '00000000-0000-4000-8000-000000000001'
let app
beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'employee-profile-test-jwt-secret-value01'
  const { buildApp } = await import('../src/app.js')
  app = buildApp(); app.log.level = 'silent'; await app.ready()
})
afterAll(async () => { await app?.close() })
beforeEach(() => {
  state.viewer = { employee_id: id, hcga: false, director: false, super_admin: false, fleet_editor: false, fleet_view: false }
  state.result = null; state.calls = []; state.fail = null; state.ops = []; state.existing = []
})
const headers = () => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) })
const send = (method, url, payload) => app.inject({ method, url, headers: headers(), payload })
const business = () => state.calls.filter(([sql]) => sql.startsWith('SELECT public.') && !sql.includes('p2_viewer'))
const payload = { full_name: 'Dev Person', company_id: id, position_id: id, work_location_id: null, employment_type_id: null, ptkp_code: 'TK/0',
  join_date: '2026-01-05', work_email: null, status: 'active', inactive_date: null, personal_email: null, mobile_phone: '0812', birth_place: 'Jakarta',
  birth_date: '1995-02-03', gender: 'female', marital_status: 'single', id_number: '3170000000000001', npwp_number: null, bpjs_health: null,
  bpjs_employment: null, bank_name: 'BANK DEV', bank_account_no: '123456', bank_account_name: 'DEV', address: null, emergency_contact_name: null,
  emergency_contact_phone: null, contract_start: null, contract_end: null }
const address = { street_address: 'Jl. Dev', province_code: '31', city_code: '3171', district_code: '317101', village_code: '3171011001', postal_code: '10110', same_as_ktp: false }

it('keeps the full profile, photo and exclusion routes HCGA-only before SQL', async () => {
  for (const [method, url, body] of [['GET', `/api/employees/${id}/full-profile`], ['PUT', `/api/employees/${id}/full-profile`, { payload, ktp: address, domicile: address }],
    ['PUT', `/api/employees/${id}/hr-program-exclusion`, { enabled: true, reason: 'Freelance' }], ['GET', '/api/employees/regions?level=provinces']]) {
    expect((await send(method, url, body)).statusCode).toBe(403)
  }
  expect(business()).toEqual([])
})

it('saves profile and both addresses as one V17 bundle, or uses the V17 deactivation path', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  state.result = { profile: { id }, addresses: [{}, {}] }
  expect((await send('PUT', `/api/employees/${id}/full-profile`, { payload, ktp: address, domicile: { ...address, same_as_ktp: true } })).statusCode).toBe(200)
  const [bundleSql, values] = business()[0]
  expect(bundleSql).toContain('save_employee_profile_bundle(')
  expect(JSON.parse(values[2]).address_type).toBe('ktp'); expect(JSON.parse(values[3]).address_type).toBe('domicile')
  expect((await send('PUT', `/api/employees/${id}/full-profile`, { payload: { ...payload, status: 'inactive', inactive_date: '2026-10-25' }, ktp: null, domicile: null })).statusCode).toBe(200)
  expect(business()[1][0]).toContain('save_employee_full_profile(')
  expect((await send('PUT', `/api/employees/${id}/full-profile`, { payload, ktp: null, domicile: null })).statusCode).toBe(400)
  expect((await send('PUT', `/api/employees/${id}/full-profile`, { payload: { ...payload, status: 'inactive' }, ktp: null, domicile: null })).statusCode).toBe(400)
  expect((await send('PUT', `/api/employees/${id}/full-profile`, { payload: { ...payload, base_salary: 1 }, ktp: address, domicile: address })).statusCode).toBe(400)
  expect((await send('PUT', `/api/employees/${id}/full-profile`, { payload: { ...payload, npwp_number: '12-3' }, ktp: address, domicile: address })).statusCode).toBe(400)
})

it('stores HCGA photo uploads at the V17 path and records it through the narrow function', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  state.result = `${id}/profile-1.png`
  const response = await app.inject({ method: 'POST', url: `/api/employees/${id}/photo`, payload: Buffer.from('png'),
    headers: { ...headers(), 'content-type': 'application/octet-stream', 'x-file-name': 'foto.png', 'x-file-type': 'image/png' } })
  expect(response.statusCode).toBe(200)
  expect(state.ops[0][0]).toBe('put'); expect(state.ops[0][1]).toMatch(new RegExp('^' + id + '/profile-[0-9]+[.]png$'))
  expect(business().some(([sql, values]) => sql.includes('api_set_employee_photo_path(') && values[1] === state.ops[0][1])).toBe(true)
  expect((await app.inject({ method: 'POST', url: `/api/employees/${id}/photo`, payload: Buffer.from('x'),
    headers: { ...headers(), 'content-type': 'application/octet-stream', 'x-file-name': 'foto.svg', 'x-file-type': 'image/svg+xml' } })).statusCode).toBe(400)
})
