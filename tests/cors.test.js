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

it('does not grant another origin access', async () => {
  const response = await app.inject({ method: 'OPTIONS', url: '/api/auth/login',
    headers: { origin: 'https://untrusted.example', 'access-control-request-method': 'POST' } })
  expect(response.headers['access-control-allow-origin']).not.toBe('https://untrusted.example')
})
