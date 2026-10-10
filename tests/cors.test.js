import { afterAll, beforeAll, expect, it } from 'vitest'

let app
beforeAll(async () => {
  const { buildApp } = await import('../src/app.js')
  app = buildApp()
  await app.ready()
})
afterAll(async () => { await app?.close() })

it('permits credentialed requests from the configured frontend origin', async () => {
  const origin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173'
  const response = await app.inject({ method: 'OPTIONS', url: '/api/auth/login',
    headers: { origin, 'access-control-request-method': 'POST' } })
  expect(response.statusCode).toBe(204)
  expect(response.headers['access-control-allow-origin']).toBe(origin)
  expect(response.headers['access-control-allow-credentials']).toBe('true')
  expect(response.headers['access-control-allow-origin']).not.toBe('*')
})

it.each([
  ['PUT', '/api/recruitment/interviews/00000000-0000-0000-0000-000000000000'],
  ['DELETE', '/api/payroll/runs/00000000-0000-0000-0000-000000000000/draft']
])('permits %s preflight for an existing route', async (method, url) => {
  const origin = process.env.FRONTEND_ORIGIN || 'http://localhost:5173'
  const response = await app.inject({ method: 'OPTIONS', url,
    headers: { origin, 'access-control-request-method': method } })
  expect(response.statusCode).toBe(204)
  expect(response.headers['access-control-allow-origin']).toBe(origin)
  expect(response.headers['access-control-allow-credentials']).toBe('true')
  expect(response.headers['access-control-allow-methods'].split(',').map((value) => value.trim())).toContain(method)
})

it('does not grant another origin access', async () => {
  for (const [method, url] of [
    ['PUT', '/api/recruitment/interviews/00000000-0000-0000-0000-000000000000'],
    ['DELETE', '/api/payroll/runs/00000000-0000-0000-0000-000000000000/draft']
  ]) {
    const response = await app.inject({ method: 'OPTIONS', url,
      headers: { origin: 'https://untrusted.example', 'access-control-request-method': method } })
    expect(response.headers['access-control-allow-origin']).not.toBe('https://untrusted.example')
  }
})
