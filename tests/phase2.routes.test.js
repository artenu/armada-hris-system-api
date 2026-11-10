import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Real routes/controllers/transactions; only the pool client and identity are faked.
const db = vi.hoisted(() => ({ viewer: null, result: null, error: null, calls: [] }))
const user = vi.hoisted(() => ({ value: null }))
vi.mock('../src/database/pool.js', () => ({ pool: { end: async () => {}, query: async () => ({ rows: [] }), connect: async () => ({
  release() {},
  async query(sql, values) {
    db.calls.push([sql, values])
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) || sql.includes('set_config')) return { rows: [] }
    if (sql.includes('p2_viewer()')) return { rows: [{ result: db.viewer }] }
    if (db.error) throw db.error
    return { rows: [{ result: typeof db.result === 'function' ? db.result(sql, values) : db.result }] }
  }
}) } }))
vi.mock('../src/modules/auth/auth.service.js', async original => ({ ...await original(), getMe: vi.fn(async () => user.value) }))

const id = '00000000-0000-4000-8000-000000000001'
const other = '00000000-0000-4000-8000-000000000002'
const token = 'ab'.repeat(20)
const employee = { employee_id: id, hcga: false, director: false, super_admin: false }
const hcgaViewer = { employee_id: other, hcga: true, director: false, super_admin: false }
let app, tables, storageRoot
const previous = { secret: process.env.JWT_ACCESS_SECRET, root: process.env.STORAGE_LOCAL_ROOT }

beforeAll(async () => {
  storageRoot = mkdtempSync(join(tmpdir(), 'armada-storage-test-'))
  process.env.JWT_ACCESS_SECRET = 'phase2-test-only-jwt-secret-value-0123'
  process.env.STORAGE_LOCAL_ROOT = storageRoot
  const { buildApp } = await import('../src/app.js')
  tables = [
    ...(await import('../src/modules/recruitment/recruitment.routes.js')).recruitmentRouteTable,
    ...(await import('../src/modules/hcga/hcga.routes.js')).hcgaRouteTable,
    ...(await import('../src/modules/inventory/inventory.routes.js')).inventoryRouteTable,
    ...(await import('../src/modules/training/training.routes.js')).trainingRouteTable,
    ...(await import('../src/modules/travel/travel.routes.js')).travelRouteTable
  ]
  app = buildApp(); await app.ready()
})
afterAll(async () => {
  await app?.close(); rmSync(storageRoot, { recursive: true, force: true })
  for (const [key, value] of [['JWT_ACCESS_SECRET', previous.secret], ['STORAGE_LOCAL_ROOT', previous.root]]) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value
  }
})
beforeEach(() => {
  Object.assign(db, { viewer: employee, result: null, error: null, calls: [] })
  user.value = { id, employee_id: id, must_change_password: false, roles: [{ role: 'employee' }] }
})
const auth = () => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) })
const sqlCalls = () => db.calls.filter(([sql]) => !/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) && !sql.includes('set_config') && !sql.includes('p2_viewer'))
const path = url => url.replace(':id', id).replace(':employeeId', id).replace(':token', token).replace(':moduleKey', 'eq').replace(':kind', 'departments').replace(':level', 'provinces')

describe('Phase 2 API boundary', () => {
  it('requires a JWT on every non-public route before any database access', async () => {
    const protectedRoutes = tables.filter(route => route.access !== 'public')
    expect(protectedRoutes.length).toBeGreaterThan(60)
    for (const route of [...protectedRoutes, { method: 'POST', url: '/api/training/sessions/:id/materials' }, { method: 'POST', url: '/api/me/travel/trips/:id/files' }]) {
      const response = await app.inject({ method: route.method, url: path(route.url) })
      expect(response.statusCode, route.method + ' ' + route.url).toBe(401)
    }
    expect(db.calls).toHaveLength(0)
  })

  it('exposes no generic RPC endpoint and declares an access level on every route', async () => {
    for (const url of ['/api/rpc/get_hcga_recruitment_workspace', '/api/recruitment/rpc/save_business_trip']) {
      expect((await app.inject({ method: 'POST', url, headers: auth(), payload: {} })).statusCode).toBe(404)
    }
    for (const route of tables) expect(['public', 'self', 'member', 'hcga', 'view', 'director']).toContain(route.access)
  })

  it('denies employees every HCGA/reviewer route without running workflow SQL', async () => {
    for (const route of tables.filter(route => ['hcga', 'view', 'director'].includes(route.access))) {
      db.calls = []
      const response = await app.inject({ method: route.method, url: path(route.url), headers: auth() })
      expect([400, 403], route.url).toContain(response.statusCode)
      expect(sqlCalls(), route.url).toHaveLength(0)
    }
  })

  it('passes validated input to fixed parameterized SQL inside the user context', async () => {
    db.viewer = hcgaViewer; db.result = other
    const body = { requester_employee_id: id, position_title: 'DEV Analyst', headcount: 1, employment_relationship: 'pkwtt', reason_type: 'penambahan' }
    const response = await app.inject({ method: 'PUT', url: '/api/recruitment/requisitions/' + id, headers: auth(), payload: body })
    expect(response.statusCode).toBe(200); expect(response.json()).toEqual({ id: other })
    expect(db.calls[1]).toEqual(["SELECT set_config('app.user_id', $1, true)", [id]])
    const [sql, values] = sqlCalls()[0]
    expect(sql).toMatch(/^SELECT public\.save_hcga_recruitment_requisition\(p_id=>\$1::uuid,/)
    expect(values.slice(0, 5)).toEqual([id, id, 'DEV Analyst', null, 1])
    expect(values).toHaveLength(19)
  })

  it('rejects unknown fields, body identities and malformed ids', async () => {
    db.viewer = hcgaViewer
    for (const request of [
      { method: 'POST', url: '/api/inventory/assets/' + id + '/assign', payload: { employee_id: id, current_employee_id: other } },
      { method: 'PUT', url: '/api/recruitment/candidates/' + id, payload: { id: other, candidate_name: 'DEV', position_level: 'staf', position_type: 'baru' } },
      { method: 'POST', url: '/api/me/travel/trips', payload: { trip_type: 'LOKAL', trip_date: '2026-10-06', out_time: '09:00', destination_local: 'DEV', needs_surat_tugas: false, entertain_planned: false, employee_id: other } },
      { method: 'DELETE', url: '/api/training/participants/not-a-uuid' },
      { method: 'GET', url: '/api/me/inventory?employee_id=' + other }
    ]) expect((await app.inject({ ...request, headers: auth() })).statusCode, request.url).toBe(400)
    expect(sqlCalls()).toHaveLength(0)
  })

  it('normalizes SQL errors: business messages pass through, raw database text never does', async () => {
    db.viewer = hcgaViewer
    const cases = [
      [Object.assign(new Error('Nominal Cash Advance minimum Rp 500.000'), { code: 'P0001' }), 422, { error: 'BUSINESS_RULE', message: 'Nominal Cash Advance minimum Rp 500.000' }],
      [Object.assign(new Error('Akses Dashboard Rekrutmen HCGA ditolak'), { code: 'P0001' }), 403, { error: 'FORBIDDEN', message: 'Akses Dashboard Rekrutmen HCGA ditolak' }],
      [Object.assign(new Error('OPS_NOT_FOUND'), { code: 'P0001' }), 404, { error: 'NOT_FOUND' }],
      [Object.assign(new Error('Pengajuan ini sudah diputuskan'), { code: 'P0001' }), 409, { error: 'STATE_CONFLICT', message: 'Pengajuan ini sudah diputuskan' }],
      [Object.assign(new Error('duplicate key value violates unique constraint "employees_employee_no_key"'), { code: '23505', detail: 'Key (employee_no)=(DEV-1)' }), 409, { error: 'DUPLICATE' }],
      [Object.assign(new Error('update or delete violates foreign key'), { code: '23503', detail: 'Key (id) is still referenced from table "x"' }), 409, { error: 'DATA_IN_USE' }],
      [Object.assign(new Error('connection to 10.0.0.1 password authentication failed'), { code: '28P01' }), 500, { error: 'RECRUITMENT_UNAVAILABLE' }]
    ]
    for (const [error, status, body] of cases) {
      db.error = error
      const response = await app.inject({ method: 'GET', url: '/api/recruitment/workspace', headers: auth() })
      expect(response.statusCode).toBe(status); expect(response.json()).toEqual(body)
    }
  })

  it('serves anonymous candidate links without user context and strips internal fields', async () => {
    expect((await app.inject({ url: '/api/public/candidate/self-fill/not-a-token' })).statusCode).toBe(400)
    db.result = { candidate_name: 'DEV Candidate', phone_no: null, draft: { id, candidate_id: other, filled_by: 'hcga', self_fill_expires_at: '2026-10-13', submitted_at: null, birth_place: 'DEV City', family_members: [] } }
    const response = await app.inject({ url: '/api/public/candidate/self-fill/' + token })
    expect(response.statusCode).toBe(200)
    const draft = response.json().draft
    expect(draft.birth_place).toBe('DEV City')
    for (const key of ['id', 'candidate_id', 'filled_by', 'self_fill_expires_at', 'submitted_at', 'self_fill_token']) expect(draft).not.toHaveProperty(key)
    expect(db.calls.some(([sql]) => sql.includes('set_config') || sql.includes('p2_viewer'))).toBe(false)
    expect(sqlCalls()[0]).toEqual(['SELECT public.get_candidate_self_fill_form($1::text) AS result', [token]])
  })

  it('returns only completion state after a candidate test submission, never scores', async () => {
    db.result = { done: false, next_module_key: 'gca', candidate_name: 'DEV Candidate', result: { overall: 80 } }
    const response = await app.inject({ method: 'POST', url: `/api/public/candidate/tests/${token}/modules/eq`, payload: { answers: { 'eq-1': 4, 'eq-2': 5 } } })
    expect(response.json()).toEqual({ done: false, next_module_key: 'gca' })
    expect(sqlCalls()[0][1]).toEqual([token, 'eq', JSON.stringify({ 'eq-1': 4, 'eq-2': 5 })])
    expect((await app.inject({ method: 'POST', url: `/api/public/candidate/tests/${token}/modules/eq`, payload: { answers: { 'eq-1': 4 }, candidate_id: id } })).statusCode).toBe(400)
  })

  it('accepts Pauli answer volume without raising other module limits', async () => {
    db.result = { done: true, next_module_key: null }
    const answers = Object.fromEntries(Array.from({ length: 1160 }, (_, i) => [`pauli-${Math.floor(i / 29)}-${i % 29}`, i % 10]))
    const pauli = await app.inject({ method: 'POST', url: `/api/public/candidate/tests/${token}/modules/pauli`, payload: { answers } })
    expect(pauli.statusCode).toBe(200)
    expect(JSON.parse(sqlCalls()[0][1][2])).toEqual(answers)

    db.calls = []
    const tooManyPauli = await app.inject({ method: 'POST', url: `/api/public/candidate/tests/${token}/modules/pauli`,
      payload: { answers: { ...answers, 'pauli-40-0': 1 } } })
    expect(tooManyPauli.statusCode).toBe(400)
    expect(sqlCalls()).toHaveLength(0)

    db.calls = []
    const otherAnswers = Object.fromEntries(Array.from({ length: 301 }, (_, i) => [`eq-${i + 1}`, 1]))
    const other = await app.inject({ method: 'POST', url: `/api/public/candidate/tests/${token}/modules/eq`, payload: { answers: otherAnswers } })
    expect(other.statusCode).toBe(400)
    expect(sqlCalls()).toHaveLength(0)
  })

  it('restricts interview scheduling and HR notes to HCGA and validates fixed SQL arguments', async () => {
    db.viewer = hcgaViewer
    const headers = auth()
    const schedule = await app.inject({ method: 'PUT', url: `/api/recruitment/candidates/${id}/interview-schedule`, headers,
      payload: { jenis: 'wawancara', date: '2026-11-12', time: '09:30', mode: 'online' } })
    expect(schedule.statusCode).toBe(200)
    expect(sqlCalls()[0]).toEqual([
      'SELECT public.set_hcga_recruitment_interview_schedule($1::uuid,$2::text,$3::date,$4::time,$5::text) AS result',
      [id, 'wawancara', '2026-11-12', '09:30', 'online']
    ])
    db.calls = []
    const outcome = await app.inject({ method: 'PUT', url: `/api/recruitment/candidates/${id}/interview-outcome`, headers, payload: { outcome: 'tidak_hadir' } })
    expect(outcome.statusCode).toBe(200)
    expect(sqlCalls()[0][1]).toEqual([id, 'tidak_hadir'])
    db.calls = []
    const notes = await app.inject({ method: 'PUT', url: `/api/recruitment/interviews/${id}/hr-notes`, headers, payload: { hr_notes: 'Hubungi lagi' } })
    expect(notes.statusCode).toBe(200)
    expect(sqlCalls()[0][1]).toEqual([id, 'Hubungi lagi'])
    db.calls = []
    const invalid = await app.inject({ method: 'PUT', url: `/api/recruitment/candidates/${id}/interview-schedule`, headers,
      payload: { jenis: 'wawancara', date: '2026-11-12', time: '25:30', mode: 'online' } })
    expect(invalid.statusCode).toBe(400)
    expect(sqlCalls()).toHaveLength(0)
    db.viewer = employee
    const forbidden = await app.inject({ method: 'PUT', url: `/api/recruitment/interviews/${id}/hr-notes`, headers, payload: { hr_notes: 'No' } })
    expect(forbidden.statusCode).toBe(403)
    expect(sqlCalls()).toHaveLength(0)
  })

  it('exposes the interview schedule to authorized viewers only', async () => {
    db.viewer = hcgaViewer
    db.result = [{ candidate_id: id, candidate_name: 'DEV', interview_date: '2026-11-12' }]
    const response = await app.inject({ method: 'GET', url: '/api/recruitment/interview-schedule', headers: auth() })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toEqual(db.result)
    expect(sqlCalls()[0][0]).toBe('SELECT public.get_hcga_recruitment_interview_schedule() AS result')
  })

  it('lets the director read the interview schedule but not change schedule, outcome or HR notes', async () => {
    db.viewer = { employee_id: other, hcga: false, director: true, super_admin: false }
    db.result = []
    const read = await app.inject({ method: 'GET', url: '/api/recruitment/interview-schedule', headers: auth() })
    expect(read.statusCode).toBe(200)
    db.calls = []
    const writes = [
      ['PUT', `/api/recruitment/candidates/${id}/interview-schedule`, { jenis: 'wawancara', date: '2026-11-12', time: '09:30', mode: 'online' }],
      ['PUT', `/api/recruitment/candidates/${id}/interview-outcome`, { outcome: 'selesai' }],
      ['PUT', `/api/recruitment/interviews/${id}/hr-notes`, { hr_notes: 'Catatan' }]
    ]
    for (const [method, url, payload] of writes) {
      const response = await app.inject({ method, url, headers: auth(), payload })
      expect(response.statusCode).toBe(403)
    }
    expect(sqlCalls()).toHaveLength(0)
  })

  it('limits the self inventory view to the caller even for HCGA', async () => {
    db.viewer = hcgaViewer
    db.result = { admin: true, me: { id: other }, employees: [{ id }], assets: [{ id }], handovers: [{ employee_id: id }], my_items: [{ asset_id: id }],
      receipts: [{ employee_id: id }, { employee_id: other }], return_receipts: [{ employee_id: id }] }
    const response = await app.inject({ url: '/api/me/inventory', headers: auth() })
    expect(response.json()).toEqual({ admin: false, me: { id: other }, employees: [], work_locations: [], assets: [], handovers: [],
      my_items: [{ asset_id: id }], receipts: [{ employee_id: other }], return_receipts: [] })
  })

  it('accepts LPJ documentation only from the same trip folder', async () => {
    const report = { activity_summary: 'DEV', documentation_photos: [`${other}/lpj/1_photo.jpg`], cost_items: [] }
    expect((await app.inject({ method: 'POST', url: `/api/me/travel/trips/${id}/report`, headers: auth(), payload: report })).statusCode).toBe(400)
    expect(sqlCalls()).toHaveLength(0)
    const response = await app.inject({ method: 'POST', url: `/api/me/travel/trips/${id}/report`, headers: auth(), payload: { ...report, documentation_photos: [`${id}/lpj/1_photo.jpg`] } })
    expect(response.statusCode).toBe(200)
    expect(JSON.parse(sqlCalls()[0][1][1]).documentation_photos).toEqual([`${id}/lpj/1_photo.jpg`])
  })
})

describe('Phase 2 storage boundary', () => {
  it('stores training uploads via Node, records metadata, and serves them through a signed link', async () => {
    db.viewer = hcgaViewer
    db.result = sql => sql.includes('record_training_material') ? other : { file_path: db.stored, file_name: 'Materi DEV.pdf', file_type: 'application/pdf' }
    const upload = await app.inject({ method: 'POST', url: `/api/training/sessions/${id}/materials`, payload: Buffer.from('%PDF-DEV'),
      headers: { ...auth(), 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent('Materi DEV.pdf'), 'x-file-type': 'application/pdf' } })
    expect(upload.statusCode).toBe(200); expect(upload.json()).toEqual({ id: other, file_name: 'Materi DEV.pdf' })
    const [, values] = sqlCalls().find(([sql]) => sql.includes('record_training_material'))
    expect(values[0]).toBe(id); expect(values[2]).toMatch(new RegExp(`^${id}/\\d+_Materi_DEV\\.pdf$`)); expect(values[4]).toBe(8)
    db.stored = values[2]
    const link = await app.inject({ method: 'POST', url: `/api/training/materials/${id}/link`, headers: auth() })
    const url = new URL(link.json().url)
    expect(url.pathname).toBe('/api/files/Materi_DEV.pdf')
    const file = await app.inject({ url: url.pathname + url.search })
    expect(file.statusCode).toBe(200); expect(file.body).toBe('%PDF-DEV'); expect(file.headers['content-type']).toBe('application/pdf')
    expect((await app.inject({ url: url.pathname + url.search.slice(0, -2) + 'xx' })).statusCode).toBe(404)
    expect((await app.inject({ url: url.pathname })).statusCode).toBe(404)
  })

  it('rejects unsupported material types and removes the object when metadata fails', async () => {
    db.viewer = hcgaViewer
    const headers = { ...auth(), 'content-type': 'application/octet-stream', 'x-file-name': 'run.exe' }
    expect((await app.inject({ method: 'POST', url: `/api/training/sessions/${id}/materials`, payload: Buffer.from('MZ'), headers })).statusCode).toBe(400)
    const before = readdirSync(join(storageRoot, 'training-materials', id)).length
    db.error = Object.assign(new Error('insert or update violates foreign key'), { code: '23503', detail: 'Key (session_id) is not present' })
    const response = await app.inject({ method: 'POST', url: `/api/training/sessions/${id}/materials`, payload: Buffer.from('%PDF'), headers: { ...headers, 'x-file-name': 'DEV.pdf' } })
    expect(response.statusCode).toBe(422); expect(response.json()).toEqual({ error: 'REFERENCE_INVALID' })
    expect(readdirSync(join(storageRoot, 'training-materials', id))).toHaveLength(before)
  })

  it('lets only the trip owner upload LPJ photos', async () => {
    db.result = { owner: false, reviewer: true }
    const headers = { ...auth(), 'content-type': 'application/octet-stream', 'x-file-name': 'foto.jpg', 'x-file-type': 'image/jpeg' }
    expect((await app.inject({ method: 'POST', url: `/api/me/travel/trips/${id}/files`, payload: Buffer.from([1]), headers })).statusCode).toBe(404)
    db.result = { owner: true, reviewer: false }
    const response = await app.inject({ method: 'POST', url: `/api/me/travel/trips/${id}/files`, payload: Buffer.from([1]), headers })
    expect(response.json().path).toMatch(new RegExp(`^${id}/lpj/\\d+_foto\\.jpg$`))
    expect((await app.inject({ method: 'POST', url: `/api/me/travel/trips/${id}/files`, payload: Buffer.from('<svg/>'), headers: { ...headers, 'x-file-type': 'image/svg+xml' } })).statusCode).toBe(400)
  })
})
