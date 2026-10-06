import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { LoginError } from '../src/modules/auth/auth.service.js'

const userId = '00000000-0000-4000-8000-000000000001'
const getEmployees = vi.hoisted(() => vi.fn())
const getReferences = vi.hoisted(() => vi.fn())
vi.mock('../src/modules/employees/employees.service.js', () => ({ getEmployees, getReferences }))

let app
const previousSecret = process.env.JWT_ACCESS_SECRET
beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'employee-test-only-secret-32-characters-long'
  const { buildApp } = await import('../src/app.js')
  app = buildApp()
  await app.ready()
})
afterAll(async () => {
  await app?.close()
  if (previousSecret === undefined) delete process.env.JWT_ACCESS_SECRET
  else process.env.JWT_ACCESS_SECRET = previousSecret
})
beforeEach(() => {
  getEmployees.mockReset().mockResolvedValue({ items: [], total: 0, page: 1, page_size: 20 })
  getReferences.mockReset().mockResolvedValue({ items: [] })
})

it('requires authentication for directory and references', async () => {
  for (const url of ['/api/employees', '/api/reference/companies']) {
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401)
  }
  expect(getEmployees).not.toHaveBeenCalled()
  expect(getReferences).not.toHaveBeenCalled()
})

it('passes validated filters and pagination with the verified JWT subject', async () => {
  const token = app.jwt.sign({ sub: userId })
  const response = await app.inject({ method: 'GET',
    url: '/api/employees?search=Ivan&status=active&page=2&page_size=10',
    headers: { authorization: `Bearer ${token}` } })
  expect(response.statusCode).toBe(200)
  expect(getEmployees).toHaveBeenCalledWith(userId, {
    search: 'Ivan', status: 'active', page: 2, page_size: 10
  })
})

it('rejects arbitrary user IDs, malformed filters and unknown references', async () => {
  const token = app.jwt.sign({ sub: userId })
  const headers = { authorization: `Bearer ${token}` }
  for (const url of ['/api/employees?user_id=other', '/api/employees?page_size=500',
    '/api/employees?company_id=invalid']) {
    expect((await app.inject({ method: 'GET', url, headers })).statusCode).toBe(400)
  }
  expect((await app.inject({ method: 'GET', url: '/api/reference/secrets', headers })).statusCode).toBe(404)
  expect(getEmployees).not.toHaveBeenCalled()
})

it('returns 403 for unauthorized role and serves allowed reference kinds', async () => {
  const token = app.jwt.sign({ sub: userId })
  const headers = { authorization: `Bearer ${token}` }
  getEmployees.mockRejectedValueOnce(new LoginError(403, 'FORBIDDEN'))
  const denied = await app.inject({ method: 'GET', url: '/api/employees', headers })
  expect(denied.statusCode).toBe(403)
  expect(denied.json().error).toBe('FORBIDDEN')
  const reference = await app.inject({ method: 'GET', url: '/api/reference/positions', headers })
  expect(reference.statusCode).toBe(200)
  expect(getReferences).toHaveBeenCalledWith(userId, 'positions')
})
