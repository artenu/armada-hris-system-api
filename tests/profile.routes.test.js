import { afterAll, beforeAll, expect, it, vi } from 'vitest'

const userId = '00000000-0000-4000-8000-000000000001'
const otherId = '00000000-0000-4000-8000-000000000099'
const getProfile = vi.hoisted(() => vi.fn())
vi.mock('../src/modules/profile/profile.service.js', () => ({ getProfile }))

let app
const previousSecret = process.env.JWT_ACCESS_SECRET
beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'profile-test-only-secret-32-characters-long'
  getProfile.mockResolvedValue({ account: { user_id: userId,
    email: 'person@example.test', status: 'active', roles: [{ role: 'employee' }] },
    employee: null, addresses: [] })
  const { buildApp } = await import('../src/app.js')
  app = buildApp()
  await app.ready()
})
afterAll(async () => {
  await app?.close()
  if (previousSecret === undefined) delete process.env.JWT_ACCESS_SECRET
  else process.env.JWT_ACCESS_SECRET = previousSecret
})

it('requires a bearer token', async () => {
  const response = await app.inject({ method: 'GET', url: '/api/me/profile' })
  expect(response.statusCode).toBe(401)
  expect(getProfile).not.toHaveBeenCalled()
})

it('uses only the verified JWT subject and ignores another user_id', async () => {
  const token = app.jwt.sign({ sub: userId })
  const response = await app.inject({ method: 'GET',
    url: `/api/me/profile?user_id=${otherId}`,
    headers: { authorization: `Bearer ${token}` } })
  expect(response.statusCode).toBe(200)
  expect(getProfile).toHaveBeenCalledWith(userId)
  expect(response.json().employee).toBeNull()
  expect(response.json().account.user_id).toBe(userId)
})
