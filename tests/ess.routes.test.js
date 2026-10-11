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
  process.env.JWT_ACCESS_SECRET = 'ess-test-only-jwt-secret-value-00000001'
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


it('aggregates set-returning notifications and scopes ESS reads to the caller', async () => {
  state.result = [{ id: 1, title: 'Tugas baru' }]
  expect((await send('GET', '/api/me/notifications')).json().result).toEqual([{ id: 1, title: 'Tugas baru' }])
  expect(state.calls.some(([sql]) => sql.includes('FROM public.get_my_notifications() n'))).toBe(true)
  for (const url of ['/api/me/notifications/read', '/api/me/notifications/read-requests']) expect((await send('POST', url)).statusCode).toBe(200)
  expect((await send('GET', '/api/me/birthdays-today')).statusCode).toBe(200)
  expect((await send('GET', `/api/employees/${id}/photo-link`)).statusCode).toBe(403)
})

it('validates preferences and greeting before calling V17 functions', async () => {
  expect((await send('PUT', '/api/me/portal-preferences', { theme: 'neon', compact_mode: false })).statusCode).toBe(400)
  expect((await send('PUT', '/api/me/portal-preferences', { theme: 'ocean', compact_mode: true })).statusCode).toBe(200)
  expect((await send('PUT', '/api/me/preferred-name', { preferred_name: 'Dev' })).statusCode).toBe(200)
  expect(business().map(([sql, values]) => [/public\.([a-z_]+)\(/.exec(sql)[1], values])).toEqual([['save_my_ess_preferences', ['ocean', true]], ['api_set_my_preferred_name', ['Dev']]])
})

it('reads a chat thread then marks it read, and bounds message bodies', async () => {
  state.result = [{ id, body: 'Halo' }]
  expect((await send('GET', `/api/me/chat/${id}/messages`)).json().result[0].body).toBe('Halo')
  expect(business().map(([sql]) => /public\.([a-z_]+)\(/.exec(sql)[1])).toEqual(['get_my_chat_messages', 'mark_my_chat_read'])
  expect((await send('POST', `/api/me/chat/${id}/messages`, { body: ' ' })).statusCode).toBe(400)
  expect((await send('POST', `/api/me/chat/${id}/messages`, { body: 'x'.repeat(2001) })).statusCode).toBe(400)
  expect((await send('POST', `/api/me/chat/${id}/messages`, { body: 'Selamat ulang tahun' })).statusCode).toBe(200)
})

it('replaces the profile photo at the V17 path and keeps the previous file until the swap', async () => {
  const upload = (type, name = 'foto.png', body = Buffer.from('png')) => app.inject({ method: 'POST', url: '/api/me/profile-photo',
    headers: { ...headers(), 'content-type': 'application/octet-stream', 'x-file-name': name, 'x-file-type': type }, payload: body })
  state.existing = [`${id}/profile.png`]
  const response = await upload('image/png')
  expect(response.statusCode).toBe(200)
  expect(response.json().path).toBe(`${id}/profile.png`)
  const [put, backup, swap, cleanup] = state.ops
  expect(put[0]).toBe('put'); expect(put[1]).toMatch(new RegExp(`^${id}/upload-.+\.png$`))
  expect(backup[0]).toBe('move'); expect(backup[1]).toBe(`${id}/profile.png`)
  expect(swap).toEqual(['move', put[1], `${id}/profile.png`])
  expect(cleanup).toEqual(['remove', backup[2]])
  expect(business().some(([sql, values]) => sql.includes('save_my_profile_photo_path(') && values[0] === `${id}/profile.png`)).toBe(true)
  expect((await upload('image/gif', 'foto.gif')).statusCode).toBe(400)
  expect((await upload('image/png', 'foto.png', Buffer.alloc(2 * 1024 * 1024 + 1))).statusCode).toBe(413)
})

it('returns an empty photo link when no photo object exists', async () => {
  state.result = `${id}/profile.png`
  expect((await send('GET', '/api/me/profile-photo-link')).json()).toEqual({ url: null })
  state.existing = [`${id}/profile.png`]
  expect((await send('GET', '/api/me/profile-photo-link')).json().url).toContain('/api/files/profile.png?token=')
})

it('records presence through the heartbeat and lists coworkers with last activity', async () => {
  expect((await app.inject({ method: 'POST', url: '/api/me/presence' })).statusCode).toBe(401)
  expect((await send('POST', '/api/me/presence')).statusCode).toBe(200)
  state.result = [{ employee_id: id, last_seen_at: '2026-10-11T10:00:00Z', online: true }]
  expect((await send('GET', '/api/me/chat/coworkers')).json().result[0].online).toBe(true)
  expect(business().map(([sql]) => /public\.([a-z_]+)\(/.exec(sql)[1])).toEqual(['api_touch_presence', 'api_my_chat_coworkers'])
})
