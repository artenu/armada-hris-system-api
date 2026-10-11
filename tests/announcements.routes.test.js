import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ viewer: null, result: null, calls: [], fail: null, removed: [] }))
vi.mock('../src/storage/storage.js', async original => ({ ...await original(),
  storage: { put: async () => {}, remove: async (bucket, path) => { state.removed.push([bucket, path]) } } }))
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
  process.env.JWT_ACCESS_SECRET = 'announce-test-only-jwt-secret-value-0001'
  const { buildApp } = await import('../src/app.js')
  app = buildApp(); app.log.level = 'silent'; await app.ready()
})
afterAll(async () => { await app?.close() })
beforeEach(() => {
  state.viewer = { employee_id: id, hcga: false, director: false, super_admin: false, fleet_editor: false, fleet_view: false }
  state.result = null; state.calls = []; state.fail = null; state.removed = []
})
const headers = () => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) })
const send = (method, url, payload) => app.inject({ method, url, headers: headers(), payload })
const business = () => state.calls.filter(([sql]) => sql.startsWith('SELECT public.') && !sql.includes('p2_viewer'))

const create = { title: 'Libur', content: 'Kantor libur', type: 'announcement', target_type: 'all', target_id: null, important: false, published_at: null, expires_at: null }

it('publishes only for HCGA and lets every member read through V17 visibility', async () => {
  expect((await send('POST', '/api/announcements', create)).statusCode).toBe(403)
  expect((await send('GET', '/api/announcements/next-number?type=announcement')).statusCode).toBe(403)
  expect((await send('GET', '/api/me/announcements')).statusCode).toBe(200)
  expect((await send('POST', `/api/me/announcements/${id}/read`)).statusCode).toBe(200)
  expect(business().map(([sql]) => /public\.([a-z_0-9]+)\(/.exec(sql)[1])).toEqual(['get_my_announcements', 'mark_announcement_read'])
})

it('accepts attachments only as tokens issued for the announcement bucket and cleans up on failure', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  const { signObjectLink } = await import('../src/storage/storage.js')
  const token = signObjectLink({ bucket: 'announcement-files', path: '2026/abc-memo.pdf', fileName: 'memo.pdf', contentType: 'application/pdf', ttlSeconds: 60 })
  state.result = { id, document_no: '001/PENG/HCGA/X/2026' }
  expect((await send('POST', '/api/announcements', { ...create, target_type: 'company', target_id: id, attachment_token: token })).statusCode).toBe(200)
  const [, values] = business().find(([sql]) => sql.includes('create_announcement_v3('))
  expect(values.slice(8, 11)).toEqual(['2026/abc-memo.pdf', 'memo.pdf', 'application/pdf'])
  expect(values[4]).toBe(id)
  const foreign = signObjectLink({ bucket: 'employee-photos', path: 'x/photo.png', fileName: 'p.png', contentType: 'image/png', ttlSeconds: 60 })
  expect((await send('POST', '/api/announcements', { ...create, attachment_token: foreign })).statusCode).toBe(400)
  expect((await send('POST', '/api/announcements', { ...create, attachment_token: 'forged.token' })).statusCode).toBe(400)
  expect((await send('POST', '/api/announcements', { ...create, attachment_path: '2026/other.pdf' })).statusCode).toBe(400)
  state.fail = 'create_announcement_v3('
  expect((await send('POST', '/api/announcements', { ...create, content: '', attachment_token: token })).statusCode).toBe(422)
  expect(state.removed).toEqual([['announcement-files', '2026/abc-memo.pdf']])
})

it('signs attachment links only for announcements visible to the caller', async () => {
  state.result = [{ id, attachment_path: '2026/abc-memo.pdf', attachment_name: 'memo.pdf', attachment_mime: 'application/pdf' }]
  const ok = await send('GET', `/api/me/announcements/${id}/attachment-link`)
  expect(ok.statusCode).toBe(200)
  expect(ok.json().url).toContain('/api/files/memo.pdf?token=')
  expect((await send('GET', '/api/me/announcements/00000000-0000-4000-8000-000000000009/attachment-link')).statusCode).toBe(404)
})

it('validates upload type and size before storing', async () => {
  state.viewer = { ...state.viewer, hcga: true }
  const upload = (name, type, body = Buffer.from('%PDF')) => app.inject({ method: 'POST', url: '/api/announcements/attachments',
    headers: { ...headers(), 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-file-type': type }, payload: body })
  const ok = await upload('Memo HCGA.pdf', 'application/pdf')
  expect(ok.statusCode).toBe(200)
  expect(ok.json().attachment_token).toMatch(/\./)
  expect((await upload('memo.exe', 'application/pdf')).statusCode).toBe(400)
  expect((await upload('memo.pdf', 'image/png')).statusCode).toBe(400)
  expect((await upload('big.pdf', 'application/pdf', Buffer.alloc(10 * 1024 * 1024 + 1))).statusCode).toBe(413)
})
