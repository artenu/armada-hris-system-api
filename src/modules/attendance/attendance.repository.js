export { withUserContext } from '../../database/transaction.js'

export async function today(client) {
  const { rows } = await client.query('SELECT public.get_my_today_attendance() AS result')
  return rows[0].result
}
export async function history(client, { start, end }) {
  const { rows } = await client.query('SELECT public.get_my_attendance_history($1::date,$2::date) AS result', [start, end])
  return rows[0].result
}
export async function punch(client, userId, action, input) {
  // Serialize even the first punch, for which the legacy row lock has no row.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', ['attendance:' + userId])
  const sql = action === 'check-in'
    ? 'SELECT public.employee_desktop_checkin($1,$2,$3,$4) AS result'
    : 'SELECT public.employee_desktop_checkout($1,$2,$3,$4) AS result'
  const { rows } = await client.query(sql, [input.latitude, input.longitude, input.accuracy_m, input.device_class])
  return rows[0].result
}
