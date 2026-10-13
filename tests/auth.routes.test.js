import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import bcrypt from 'bcrypt'
import Fastify from 'fastify'
import { createHash, randomUUID } from 'node:crypto'

const userId = '00000000-0000-4000-8000-000000000001'
const sessions = vi.hoisted(() => new Map())
const repository = vi.hoisted(() => ({
  findAuthUserByEmail: vi.fn(), findAuthUserById: vi.fn(),
  withUserContext: vi.fn(async (_id, operation) => operation({})),
  withTransaction: vi.fn(async (operation) => operation({})),
  setUserContext: vi.fn(), findAppUser: vi.fn(), findActiveRoles: vi.fn(),
  insertRefreshSession: vi.fn(), lockRefreshSession: vi.fn(),
  revokeRefreshSession: vi.fn(), revokeRefreshSessionByHash: vi.fn(),
  updateAuthPassword: vi.fn(), completeRequiredPasswordChange: vi.fn(),
  revokeAllRefreshSessions: vi.fn()
}))
vi.mock('../src/modules/auth/auth.repository.js', () => repository)

const hash = (raw) => createHash('sha256').update(raw).digest('hex')
const cookie = (response) => response.headers['set-cookie'].split(';')[0]
const profile = () => ({ user_id: userId, email: 'example@example.test',
  status: 'active', must_change_password: true, mfa_required: false })
let app
const previousAuthEnv = Object.fromEntries(
  ['JWT_ACCESS_SECRET', 'JWT_ACCESS_TTL', 'REFRESH_TOKEN_TTL_DAYS', 'REFRESH_COOKIE_NAME']
    .map((name) => [name, process.env[name]])
)

beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'test-only-jwt-secret-32-characters-long'
  process.env.JWT_ACCESS_TTL = '15m'
  process.env.REFRESH_TOKEN_TTL_DAYS = '7'
  process.env.REFRESH_COOKIE_NAME = 'refresh_token'
  repository.findAuthUserByEmail.mockResolvedValue({
    id: userId, encrypted_password: await bcrypt.hash('test-password', 4),
    deleted_at: null, banned_until: null, is_anonymous: false
  })
  repository.findAuthUserById.mockResolvedValue({
    id: userId, deleted_at: null, banned_until: null, is_anonymous: false
  })
  repository.findAppUser.mockImplementation(async () => profile())
  repository.findActiveRoles.mockResolvedValue([{ role: 'employee' }])
  repository.insertRefreshSession.mockImplementation(async (_client, id, tokenHash, expiresAt) => {
    sessions.set(tokenHash, { id: randomUUID(), user_id: id,
      expires_at: expiresAt, revoked_at: null })
  })
  repository.lockRefreshSession.mockImplementation(async (_client, tokenHash) =>
    sessions.get(tokenHash) ?? null)
  repository.revokeRefreshSession.mockImplementation(async (_client, id) => {
    for (const session of sessions.values()) {
      if (session.id === id) session.revoked_at = new Date()
    }
  })
  repository.revokeRefreshSessionByHash.mockImplementation(async (tokenHash) => {
    const session = sessions.get(tokenHash)
    if (session && !session.revoked_at) session.revoked_at = new Date()
  })
  const { buildApp } = await import('../src/app.js')
  app = buildApp()
  await app.ready()
}, 30000)

afterAll(async () => {
  await app?.close()
  for (const [name, value] of Object.entries(previousAuthEnv)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

let loginAddress = 30
const login = () => app.inject({ method: 'POST', url: '/api/auth/login',
  remoteAddress: `198.51.100.${loginAddress++}`,
  payload: { identifier: 'example@example.test', password: 'test-password' } })

it('logs in with a 15-minute JWT and stores only the refresh hash', async () => {
  const response = await login()
  expect(response.statusCode).toBe(200)
  const body = response.json()
  expect(body.user.must_change_password).toBe(true)
  expect(body.expires_in).toBe(900)
  expect(body).not.toHaveProperty('refresh_token')
  const claims = app.jwt.verify(body.access_token)
  expect(claims.sub).toBe(userId)
  expect(claims.exp - claims.iat).toBe(900)
  expect(response.headers['set-cookie']).toMatch(/HttpOnly/)
  expect(response.headers['set-cookie']).toMatch(/Path=\/api\/auth/)
  const raw = cookie(response).split('=')[1]
  expect(sessions.has(raw)).toBe(false)
  expect(sessions.has(hash(raw))).toBe(true)
})

it('rejects invalid login credentials', async () => {
  const response = await app.inject({ method: 'POST', url: '/api/auth/login',
    payload: { identifier: 'example@example.test', password: 'wrong' } })
  expect(response.statusCode).toBe(401)
  expect(response.json()).toEqual({ error: 'INVALID_CREDENTIALS' })
})

it('maps a username to the legacy internal email before lookup', async () => {
  const response = await app.inject({ method: 'POST', url: '/api/auth/login',
    remoteAddress: `198.51.100.${loginAddress++}`,
    payload: { identifier: '  Élodie---DOE  ', password: 'test-password' } })
  expect(response.statusCode).toBe(200)
  expect(repository.findAuthUserByEmail).toHaveBeenLastCalledWith('elodie.doe@auth.ass.armada.internal')
})

it('rejects malformed login identifiers before lookup', async () => {
  const before = repository.findAuthUserByEmail.mock.calls.length
  for (const identifier of ['...', 'name@@example.com']) {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login',
      remoteAddress: `198.51.100.${loginAddress++}`,
      payload: { identifier, password: 'test-password' } })
    expect(response.statusCode).toBe(400)
  }
  expect(repository.findAuthUserByEmail.mock.calls.length).toBe(before)
})

it('protects /me and uses the JWT subject, not a request user ID', async () => {
  const missing = await app.inject({ method: 'GET', url: '/api/auth/me' })
  expect(missing.statusCode).toBe(401)
  const signed = app.jwt.sign({ sub: userId }, { expiresIn: 900 })
  const response = await app.inject({ method: 'GET',
    url: '/api/auth/me?user_id=00000000-0000-4000-8000-000000000002',
    headers: { authorization: `Bearer ${signed}` } })
  expect(response.statusCode).toBe(200)
  expect(response.json().user).toMatchObject({ id: userId,
    must_change_password: true, mfa_required: false,
    roles: [{ role: 'employee' }] })
  expect(repository.withUserContext).toHaveBeenCalledWith(userId, expect.any(Function))
  expect(repository.findAppUser).toHaveBeenCalledWith(expect.anything(), userId)
  expect(JSON.stringify(response.json())).not.toContain('encrypted_password')
})

it('rejects refresh without a cookie', async () => {
  const response = await app.inject({ method: 'POST', url: '/api/auth/refresh' })
  expect(response.statusCode).toBe(401)
  expect(response.json()).toEqual({ error: 'UNAUTHORIZED' })
})

it('rotates refresh tokens and rejects reuse of the old token', async () => {
  const first = await login()
  const oldCookie = cookie(first)
  const oldRaw = oldCookie.split('=')[1]
  const response = await app.inject({ method: 'POST', url: '/api/auth/refresh',
    headers: { cookie: oldCookie } })
  expect(response.statusCode).toBe(200)
  expect(response.json().expires_in).toBe(900)
  expect(app.jwt.verify(response.json().access_token).sub).toBe(userId)
  expect(cookie(response)).not.toBe(oldCookie)
  expect(sessions.get(hash(oldRaw)).revoked_at).toBeInstanceOf(Date)
  expect(sessions.has(hash(cookie(response).split('=')[1]))).toBe(true)
  expect(repository.setUserContext).toHaveBeenCalledWith(expect.anything(), userId)
  const reused = await app.inject({ method: 'POST', url: '/api/auth/refresh',
    headers: { cookie: oldCookie } })
  expect(reused.statusCode).toBe(401)
})

it.each(['expired', 'revoked'])('rejects %s sessions', async (state) => {
  const raw = `${state}-test-token`
  sessions.set(hash(raw), { id: randomUUID(), user_id: userId,
    expires_at: new Date(Date.now() + (state === 'expired' ? -1000 : 60000)),
    revoked_at: state === 'revoked' ? new Date() : null })
  const response = await app.inject({ method: 'POST', url: '/api/auth/refresh',
    headers: { cookie: `refresh_token=${raw}` } })
  expect(response.statusCode).toBe(401)
})

it('logout revokes, clears the cookie, and remains safe when repeated', async () => {
  const initial = await login()
  const raw = cookie(initial).split('=')[1]
  const first = await app.inject({ method: 'POST', url: '/api/auth/logout',
    headers: { cookie: cookie(initial) } })
  expect(first.statusCode).toBe(204)
  expect(first.headers['set-cookie']).toMatch(/Expires=Thu, 01 Jan 1970/)
  expect(sessions.get(hash(raw)).revoked_at).toBeInstanceOf(Date)
  const repeated = await app.inject({ method: 'POST', url: '/api/auth/logout',
    headers: { cookie: cookie(initial) } })
  expect(repeated.statusCode).toBe(204)
  const missing = await app.inject({ method: 'POST', url: '/api/auth/logout' })
  expect(missing.statusCode).toBe(204)
})

it.each([['disabled', false], ['suspended', false], ['active', true]])
('blocks refresh for status=%s and MFA=%s', async (status, mfa) => {
  const initial = await login()
  repository.findAppUser.mockResolvedValueOnce({ ...profile(), status, mfa_required: mfa })
  const response = await app.inject({ method: 'POST', url: '/api/auth/refresh',
    headers: { cookie: cookie(initial) } })
  expect(response.statusCode).toBe(401)
  expect(sessions.get(hash(cookie(initial).split('=')[1])).revoked_at).toBeNull()
})

it('rate limits login attempts', async () => {
  const statuses = []
  for (let i = 0; i < 6; i++) {
    const response = await app.inject({ method: 'POST', url: '/api/auth/login',
      remoteAddress: '198.51.100.23',
      payload: { identifier: 'example@example.test', password: 'wrong' } })
    statuses.push(response.statusCode)
  }
  expect(statuses).toEqual([401, 401, 401, 401, 401, 429])
})

it('does not share the five-attempt login bucket between accounts behind one proxy', async () => {
  const attempt = identifier => app.inject({ method: 'POST', url: '/api/auth/login',
    remoteAddress: '127.0.0.1', headers: { 'x-forwarded-for': '198.51.100.41' },
    payload: { identifier, password: 'wrong' } })
  for (let i = 0; i < 5; i++) {
    expect((await attempt('first@example.test')).statusCode).toBe(401)
    expect((await attempt('second@example.test')).statusCode).toBe(401)
  }
  expect((await attempt('first@example.test')).json()).toEqual({ error: 'RATE_LIMITED' })
  expect((await attempt('second@example.test')).statusCode).toBe(429)
  expect((await attempt('third@example.test')).statusCode).toBe(401)
})

it('uses the same failure and limit responses for known and unknown accounts', async () => {
  const attempt = identifier => app.inject({ method: 'POST', url: '/api/auth/login',
    remoteAddress: '198.51.100.86', payload: { identifier, password: 'wrong' } })
  for (let i = 0; i < 5; i++) {
    repository.findAuthUserByEmail.mockResolvedValueOnce(null)
    expect((await attempt('unknown@example.test')).json()).toEqual({ error: 'INVALID_CREDENTIALS' })
    expect((await attempt('known@example.test')).json()).toEqual({ error: 'INVALID_CREDENTIALS' })
  }
  expect((await attempt('unknown@example.test')).json()).toEqual({ error: 'RATE_LIMITED' })
  expect((await attempt('known@example.test')).json()).toEqual({ error: 'RATE_LIMITED' })
})

it('ignores forged forwarded addresses from an untrusted direct client', async () => {
  const attempt = forwarded => app.inject({ method: 'POST', url: '/api/auth/login',
    remoteAddress: '198.51.100.85', headers: { 'x-forwarded-for': forwarded },
    payload: { identifier: 'forged@example.test', password: 'wrong' } })
  for (let i = 0; i < 5; i++) {
    expect((await attempt(`203.0.113.${i + 1}`)).statusCode).toBe(401)
  }
  expect((await attempt('203.0.113.99')).statusCode).toBe(429)
})

it('trusts only the immediate approved proxy and its nearest forwarded address', async () => {
  const { trustApprovedProxy } = await import('../src/app.js')
  const proxyApp = Fastify({ trustProxy: trustApprovedProxy(['127.0.0.1']) })
  proxyApp.get('/test-client-ip', request => ({ ip: request.ip }))
  try {
    await proxyApp.ready()
    const trusted = await proxyApp.inject({ url: '/test-client-ip', remoteAddress: '127.0.0.1',
      headers: { 'x-forwarded-for': '203.0.113.9, 198.51.100.42' } })
    expect(trusted.json()).toEqual({ ip: '198.51.100.42' })
    const untrusted = await proxyApp.inject({ url: '/test-client-ip', remoteAddress: '192.0.2.10',
      headers: { 'x-forwarded-for': '198.51.100.42' } })
    expect(untrusted.json()).toEqual({ ip: '192.0.2.10' })
  } finally {
    await proxyApp.close()
  }
})

const changePassword = (payload, token) => app.inject({
  method: 'POST', url: '/api/auth/change-required-password',
  headers: token ? { authorization: `Bearer ${token}` } : {}, payload
})

it('requires a verified access token for required password change', async () => {
  const response = await changePassword({ new_password: 'ValidPassword123!' })
  expect(response.statusCode).toBe(401)
  expect(repository.updateAuthPassword).not.toHaveBeenCalled()
})

it('rejects weak required passwords before database work', async () => {
  const token = app.jwt.sign({ sub: userId })
  for (const newPassword of ['weakpassword', 'ValidPassword123!' + 'x'.repeat(72)]) {
    const response = await changePassword({ new_password: newPassword }, token)
    expect(response.statusCode).toBe(400)
  }
  expect(repository.updateAuthPassword).not.toHaveBeenCalled()
})

it('clears the refresh cookie and issues no token after required password change', async () => {
  const token = app.jwt.sign({ sub: userId })
  const old = await login()
  const oldHash = hash(cookie(old).split('=')[1])
  repository.updateAuthPassword.mockResolvedValueOnce(1)
  repository.revokeAllRefreshSessions.mockImplementationOnce(async (_client, id) => {
    for (const session of sessions.values()) {
      if (session.user_id === id) session.revoked_at = new Date()
    }
  })

  const response = await changePassword({ new_password: 'ValidPassword123!' }, token)
  expect(response.statusCode).toBe(200)
  expect(response.json()).toEqual({ login_required: true })
  expect(response.json()).not.toHaveProperty('access_token')
  expect(response.headers['set-cookie']).toMatch(/Expires=Thu, 01 Jan 1970/)
  expect(repository.withUserContext).toHaveBeenCalledWith(userId, expect.any(Function))
  expect(repository.completeRequiredPasswordChange).toHaveBeenCalledOnce()
  expect(repository.revokeAllRefreshSessions).toHaveBeenCalledWith(expect.anything(), userId)
  expect(await bcrypt.compare('ValidPassword123!', repository.updateAuthPassword.mock.lastCall[2])).toBe(true)
  expect(sessions.get(oldHash).revoked_at).toBeInstanceOf(Date)
})
