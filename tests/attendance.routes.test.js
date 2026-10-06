import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
const attendance = vi.hoisted(() => vi.fn())
vi.mock('../src/modules/attendance/attendance.service.js', async importOriginal => ({ ...await importOriginal(), attendance }))
const id = '00000000-0000-4000-8000-000000000001'
let app
const previous = process.env.JWT_ACCESS_SECRET
beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'attendance-test-only-secret-32-characters'
  const { buildApp } = await import('../src/app.js')
  app = buildApp(); await app.ready()
})
beforeEach(() => { attendance.mockReset(); attendance.mockResolvedValue({ saved: true }) })
afterAll(async () => { await app?.close(); if (previous === undefined) delete process.env.JWT_ACCESS_SECRET; else process.env.JWT_ACCESS_SECRET = previous })
const headers = () => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) })
it.each(['today', 'history', 'check-in', 'check-out'])('requires JWT for %s', async action => {
  const result = await app.inject({ method: action.startsWith('check-') ? 'POST' : 'GET', url: '/api/me/attendance/' + action })
  expect(result.statusCode).toBe(401); expect(attendance).not.toHaveBeenCalled()
})
it('rejects another employee and uses only JWT identity on a valid request', async () => {
  const bad = await app.inject({ url: '/api/me/attendance/today?employee_id=another', headers: headers() })
  expect(bad.statusCode).toBe(400); expect(attendance).not.toHaveBeenCalled()
  const good = await app.inject({ url: '/api/me/attendance/today', headers: headers() })
  expect(good.statusCode).toBe(200); expect(attendance).toHaveBeenCalledWith(id, 'today', {})
})
it('accepts a validated check-in and rejects an employee override', async () => {
  const payload = { latitude: 0, longitude: 0, accuracy_m: 10, device_class: 'mobile' }
  expect((await app.inject({ method: 'POST', url: '/api/me/attendance/check-in', headers: headers(), payload })).statusCode).toBe(200)
  expect(attendance).toHaveBeenCalledWith(id, 'check-in', payload)
  expect((await app.inject({ method: 'POST', url: '/api/me/attendance/check-in', headers: headers(), payload: { ...payload, employee_id: id } })).statusCode).toBe(400)
})
it('does not expose unexpected SQL errors', async () => {
  attendance.mockRejectedValue(new Error('private SQL/password detail'))
  const result = await app.inject({ url: '/api/me/attendance/today', headers: headers() })
  expect(result.statusCode).toBe(500); expect(result.json()).toEqual({ error: 'ATTENDANCE_UNAVAILABLE' })
})
it('does not register HCGA correction or bulk processing endpoints', async () => {
  expect((await app.inject({ method: 'POST', url: '/api/attendance/process', headers: headers() })).statusCode).toBe(404)
})
