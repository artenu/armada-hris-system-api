import { getMe, LoginError } from '../auth/auth.service.js'
import * as repository from './attendance.repository.js'

const fields = ['attendance_date', 'first_in', 'last_out', 'status', 'late_minutes',
  'early_leave_minutes', 'worked_minutes', 'shift_name', 'work_location', 'calculation_note', 'is_corrected']
const historyItem = row => Object.fromEntries(fields.map(key => [key, row[key] ?? null]))
const legacyErrors = new Map([
  ['Jam masuk hari ini sudah tercatat', [409, 'ALREADY_CHECKED_IN']],
  ['Jam pulang hari ini sudah tercatat', [409, 'ALREADY_CHECKED_OUT']],
  ['Jam masuk hari ini belum tersedia', [409, 'CHECK_IN_REQUIRED']],
  ['Periode absensi sudah dikunci', [409, 'ATTENDANCE_PERIOD_LOCKED']],
  ['Akurasi lokasi harus 350 meter atau lebih baik', [422, 'LOCATION_INACCURATE']],
  ['Titik absensi lokasi kerja belum diatur HCGA', [422, 'GEOFENCE_NOT_CONFIGURED']]
])
export function attendanceError(error) {
  if (error instanceof LoginError) return error
  if (error.code === 'P0001') {
    const mapped = legacyErrors.get(error.message)
    if (mapped) return new LoginError(...mapped)
    if (/^Di luar radius lokasi kerja \(\d+ meter dari batas \d+ meter\)$/.test(error.message)) return new LoginError(422, 'OUTSIDE_GEOFENCE')
    if (error.message.startsWith('Akun belum terhubung')) return new LoginError(422, 'EMPLOYEE_NOT_LINKED')
  }
  return new LoginError(500, 'ATTENDANCE_UNAVAILABLE')
}

export async function attendance(userId, action, input, repo = repository, authorize = getMe) {
  const user = await authorize(userId)
  if (user.must_change_password) throw new LoginError(403, 'PASSWORD_CHANGE_REQUIRED')
  if (!user.employee_id) throw new LoginError(422, 'EMPLOYEE_NOT_LINKED')
  try {
    return await repo.withUserContext(userId, async client => {
      if (action === 'history') return { items: (await repo.history(client, input)).map(historyItem) }
      if (action === 'today') {
        const row = await repo.today(client)
        const records = await repo.history(client, { start: row.date, end: row.date })
        return { date: row.date, timezone: 'Asia/Jakarta', first_in: row.first_in,
          last_out: row.last_out, status: row.status, shift_name: records[0]?.shift_name ?? null }
      }
      const result = await repo.punch(client, userId, action, input)
      return { saved: result.saved, time: result.time, distance_m: result.distance_m,
        radius_m: result.radius_m, location: result.location,
        ...(action === 'check-in' ? { status: result.status, late_minutes: result.late_minutes } : {}) }
    })
  } catch (error) { throw attendanceError(error) }
}
