import { expect, it, vi } from 'vitest'
import { attendance, attendanceError } from '../src/modules/attendance/attendance.service.js'
import { historySchema, punchSchema } from '../src/modules/attendance/attendance.schema.js'
import * as repository from '../src/modules/attendance/attendance.repository.js'
import { withUserContext } from '../src/database/transaction.js'
const testPool = vi.hoisted(() => ({ connect: vi.fn() }))
vi.mock('../src/database/pool.js', () => ({ pool: testPool }))

const id = '00000000-0000-4000-8000-000000000001'
const account = { employee_id: id, must_change_password: false }
const input = { latitude: 0, longitude: 0, accuracy_m: 10, device_class: 'desktop' }
const repo = () => ({ withUserContext: vi.fn(async (_id, fn) => fn({})),
  today: vi.fn(async () => ({ employee_id: id, date: '2026-10-06', first_in: null, last_out: null, status: null })),
  history: vi.fn(async () => [{ attendance_date: '2026-10-06', first_in: null, last_out: null, status: 'present', shift_name: 'DEV', bank_account_no: 'private', payable_day: 1 }]),
  punch: vi.fn(async () => ({ saved: true, time: '2026-10-06T01:00:00Z', location: 'DEV', status: 'present', late_minutes: 0, private: 'private' })) })

it('reads only own today/history in transaction context and projects safe fields', async () => {
  const db = repo()
  const result = await attendance(id, 'today', {}, db, async () => account)
  expect(db.withUserContext).toHaveBeenCalledWith(id, expect.any(Function))
  expect(result).toMatchObject({ date: '2026-10-06', timezone: 'Asia/Jakarta', shift_name: 'DEV' })
  expect(result).not.toHaveProperty('employee_id')
  const history = await attendance(id, 'history', { start: '2026-10-01', end: '2026-10-06' }, db, async () => account)
  expect(JSON.stringify(history)).not.toMatch(/bank_account|payable_day|private/)
  expect(db.history).toHaveBeenLastCalledWith({}, { start: '2026-10-01', end: '2026-10-06' })
})
it.each(['check-in', 'check-out'])('performs %s using verified identity and preserves the safe SQL result', async action => {
  const db = repo()
  const result = await attendance(id, action, input, db, async () => account)
  expect(db.punch).toHaveBeenCalledWith({}, id, action, input)
  expect(result.saved).toBe(true)
  expect(result).not.toHaveProperty('private')
})
it.each([
  ['Jam masuk hari ini sudah tercatat', 409, 'ALREADY_CHECKED_IN'],
  ['Jam pulang hari ini sudah tercatat', 409, 'ALREADY_CHECKED_OUT'],
  ['Jam masuk hari ini belum tersedia', 409, 'CHECK_IN_REQUIRED'],
  ['Periode absensi sudah dikunci', 409, 'ATTENDANCE_PERIOD_LOCKED'],
  ['Akurasi lokasi harus 350 meter atau lebih baik', 422, 'LOCATION_INACCURATE'],
  ['Titik absensi lokasi kerja belum diatur HCGA', 422, 'GEOFENCE_NOT_CONFIGURED'],
  ['Di luar radius lokasi kerja (120 meter dari batas 100 meter)', 422, 'OUTSIDE_GEOFENCE'],
])('maps legacy rule %s without leaking SQL details', async (message, statusCode, code) => {
  const db = repo()
  db.punch.mockRejectedValue(Object.assign(new Error(message), { code: 'P0001' }))
  await expect(attendance(id, 'check-in', input, db, async () => account)).rejects.toMatchObject({ statusCode, code })
})
it.each([
  [{ employee_id: null }, 'EMPLOYEE_NOT_LINKED', 422],
  [{ ...account, must_change_password: true }, 'PASSWORD_CHANGE_REQUIRED', 403]
])('blocks an unlinked/password-change account before accessing attendance', async (user, code, statusCode) => {
  const db = repo()
  await expect(attendance(id, 'today', {}, db, async () => user)).rejects.toMatchObject({ code, statusCode })
  expect(db.withUserContext).not.toHaveBeenCalled()
})
it('sanitizes an unexpected database error', () => {
  expect(attendanceError(Object.assign(new Error('SQL private detail'), { code: '42501' })))
    .toMatchObject({ code: 'ATTENDANCE_UNAVAILABLE', statusCode: 500 })
})
it('uses parameterized functions without any employee selector and serializes first punches', async () => {
  const client = { query: vi.fn(async () => ({ rows: [{ result: [] }] })) }
  await repository.history(client, { start: '2026-10-01', end: '2026-10-06' })
  expect(client.query).toHaveBeenCalledWith(expect.stringContaining('$1::date'), ['2026-10-01', '2026-10-06'])
  await repository.punch(client, id, 'check-out', input)
  expect(client.query).toHaveBeenCalledWith(expect.stringContaining('pg_advisory_xact_lock'), ['attendance:' + id])
  expect(client.query).toHaveBeenLastCalledWith(expect.stringContaining('employee_desktop_checkout($1,$2,$3,$4)'), [0, 0, 10, 'desktop'])
})
it('rolls back a failed attendance operation and releases the transaction-local context connection', async () => {
  const client = { query: vi.fn(async () => ({ rows: [] })), release: vi.fn() }
  testPool.connect.mockResolvedValue(client)
  await expect(withUserContext(id, async () => { throw new Error('Failed punch') })).rejects.toThrow('Failed punch')
  expect(client.query.mock.calls).toEqual([['BEGIN'], ["SELECT set_config('app.user_id', $1, true)", [id]], ['ROLLBACK']])
  expect(client.release).toHaveBeenCalledOnce()
})
it('validates real dates, legacy history bounds and rejects identity/location overrides', () => {
  expect(historySchema.safeParse({ start: '2026-02-30', end: '2026-03-01' }).success).toBe(false)
  expect(historySchema.safeParse({ start: '2026-01-01', end: '2026-04-04' }).success).toBe(false)
  expect(historySchema.safeParse({ start: '2026-10-06', end: '2026-10-01' }).success).toBe(false)
  expect(punchSchema.safeParse({ ...input, employee_id: id }).success).toBe(false)
  expect(punchSchema.safeParse({ ...input, latitude: 91 }).success).toBe(false)
  expect(punchSchema.safeParse({ ...input, accuracy_m: -1 }).success).toBe(false)
})
