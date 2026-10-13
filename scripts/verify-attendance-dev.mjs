// Opt-in local integration verification. Never runs as part of npm test.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import dotenv from 'dotenv'
import pg from 'pg'
import { backendRoot, fixturePath, credentialsPath, validateTarget, verifyTargetConfig, validateFixture, assertIgnoredCredentialPath } from './seed-dev.mjs'

async function main() {
  assert.equal(process.argv.length, 2)
  dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
  assert.ok(!process.env.DATABASE_URL)
  validateTarget(verifyTargetConfig())
  assert.equal(process.env.DB_USER, 'armada_app_dev')
  assertIgnoredCredentialPath()
  const fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
  validateFixture(fixture)
  const lines = (await readFile(credentialsPath, 'utf8')).split(/\r?\n/)
  const passwords = new Map(fixture.logins.map(login => [login.username, lines[lines.indexOf(login.username) + 1]]))
  const client = new pg.Client({ host: 'localhost', port: 5432, database: process.env.DB_NAME,
    user: 'armada_app_dev', password: process.env.DB_PASSWORD })
  await client.connect()
  // Close on any early failure so a failed guard cannot leave the process hanging.
  const guard = async check => { try { return await check() } catch (error) { await client.end().catch(() => {}); throw error } }
  await guard(async () => {
  const identity = (await client.query('SELECT current_database() AS db,current_user AS role,host(inet_server_addr()) AS address')).rows[0]
  assert.ok(identity.db === process.env.DB_NAME && identity.role === 'armada_app_dev' && ['127.0.0.1','::1'].includes(identity.address))
  const rights = (await client.query(`SELECT
    has_function_privilege(current_user,'public.employee_desktop_checkin(numeric,numeric,numeric,text)','EXECUTE') AS employee,
    has_function_privilege(current_user,'public.process_attendance_range(date,date)','EXECUTE') AS bulk,
    has_function_privilege(current_user,'public.manual_attendance_range(uuid,date,date,time,time,public.attendance_day_status,text)','EXECUTE') AS correction,
    has_function_privilege(current_user,'public.resolve_employee_schedule(uuid,date)','EXECUTE') AS other_schedule,
    has_table_privilege(current_user,'public.attendance_daily','SELECT,INSERT,UPDATE,DELETE') AS daily,
    has_table_privilege(current_user,'public.payroll_runs','SELECT,INSERT,UPDATE,DELETE') AS payroll`)).rows[0]
  // Migration 023 grants manual_attendance_range for the HCGA date-range manual
  // entry; the function must still reject a non-HCGA caller.
  assert.ok(rights.employee && !rights.bulk && rights.correction && !rights.other_schedule && !rights.daily && !rights.payroll)
  const employeeLogin = fixture.logins.find(login => login.username === 'dev.employee')
  await client.query('BEGIN')
  try {
    await client.query("SELECT set_config('app.user_id',$1,true)", [employeeLogin.user_id])
    await assert.rejects(client.query("SELECT public.manual_attendance_range(public.my_employee_id(),current_date,current_date,'08:00','17:00','present','DEV denied range')"), /Akses ditolak/)
  } finally { await client.query('ROLLBACK') }
  })
  const hcgaId = fixture.logins.find(login => login.username === 'dev.hcga').user_id
  async function ownToday(userId) {
    await client.query('BEGIN')
    try {
      await client.query("SELECT set_config('app.user_id',$1,true)", [userId])
      return (await client.query('SELECT public.get_my_today_attendance() AS result')).rows[0].result
    } finally { await client.query('ROLLBACK') }
  }
  try {
    const before = await ownToday(hcgaId)
    await client.query('BEGIN')
    try {
      await client.query("SELECT set_config('app.user_id',$1,true)", [hcgaId])
      if (!before.first_in) await client.query("SELECT public.employee_desktop_checkin(0,0,10,'desktop')")
      // Deliberate failure proves a function's daily/raw-log writes are atomic.
      await assert.rejects(client.query('SELECT 1/0'))
    } finally { await client.query('ROLLBACK') }
    assert.deepEqual(await ownToday(hcgaId), before)
    assert.equal((await client.query("SELECT nullif(current_setting('app.user_id',true),'') AS context")).rows[0].context, null)
  } finally { await client.end() }

  const origin = process.env.DEV_API_BASE_URL ?? 'http://localhost:3001'
  assert.match(origin, /^http:\/\/localhost:30\d\d$/)
  async function request(path, token, payload) {
    const response = await fetch(origin + path, { method: payload ? 'POST' : 'GET',
      headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(payload ? { 'Content-Type': 'application/json' } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}) })
    const body = response.status === 204 ? null : await response.json()
    return { status: response.status, body }
  }
  const health = await request('/health')
  assert.equal(health.status, 200)
  assert.equal((await request('/api/me/attendance/today')).status, 401)
  const login = await request('/api/auth/login', null, { identifier: 'dev.employee', password: passwords.get('dev.employee') })
  assert.equal(login.status, 200)
  const token = login.body.access_token
  const location = { latitude: 0, longitude: 0, accuracy_m: 10, device_class: 'desktop' }
  try {
    assert.equal((await request('/api/me/profile', token)).status, 200)
    assert.equal((await request('/api/employees', token)).status, 403)
    assert.equal((await request('/api/me/attendance/today?employee_id=' + fixture.tables['public.employees'][1].id, token)).status, 400)
    assert.equal((await request('/api/me/attendance/check-in', token, { ...location, employee_id: fixture.tables['public.employees'][1].id })).status, 400)
    const initial = await request('/api/me/attendance/today', token)
    assert.equal(initial.status, 200)
    if (!initial.body.first_in) {
      assert.equal((await request('/api/me/attendance/check-out', token, location)).body.error, 'CHECK_IN_REQUIRED')
      assert.equal((await request('/api/me/attendance/check-in', token, { ...location, accuracy_m: 351 })).body.error, 'LOCATION_INACCURATE')
      assert.equal((await request('/api/me/attendance/check-in', token, { ...location, latitude: 1 })).body.error, 'OUTSIDE_GEOFENCE')
      assert.equal((await request('/api/me/attendance/check-in', token, location)).status, 200)
    }
    const checkedIn = await request('/api/me/attendance/today', token)
    assert.ok(checkedIn.body.first_in)
    assert.equal((await request('/api/me/attendance/check-in', token, location)).body.error, 'ALREADY_CHECKED_IN')
    if (!checkedIn.body.last_out) assert.equal((await request('/api/me/attendance/check-out', token, location)).status, 200)
    const checkedOut = await request('/api/me/attendance/today', token)
    assert.ok(checkedOut.body.last_out)
    assert.equal((await request('/api/me/attendance/check-out', token, location)).body.error, 'ALREADY_CHECKED_OUT')
    const history = await request('/api/me/attendance/history?start=' + checkedOut.body.date + '&end=' + checkedOut.body.date, token)
    assert.equal(history.status, 200)
    assert.equal(history.body.items.length, 1)
    assert.ok(history.body.items[0].first_in && history.body.items[0].last_out)
    assert.ok(!/employee_id|bank_|payable_day|encrypted_password|base_salary/.test(JSON.stringify(history.body)))
    const hcgaLogin = await request('/api/auth/login', null, { identifier: 'dev.hcga', password: passwords.get('dev.hcga') })
    assert.equal(hcgaLogin.status, 200)
    const ownHistory = await request('/api/me/attendance/history?start=' + checkedOut.body.date + '&end=' + checkedOut.body.date, hcgaLogin.body.access_token)
    assert.equal(ownHistory.status, 200)
    // HCGA self-service cannot see the employee's punched record.
    assert.ok(ownHistory.body.items.length === 0 || ownHistory.body.items[0].first_in !== history.body.items[0].first_in)
    await request('/api/auth/logout', hcgaLogin.body.access_token, {})
    assert.equal((await fetch(process.env.DEV_FRONTEND_URL ?? 'http://localhost:5173')).status, 200)
    console.log('Attendance DEV verification: PASS (API flow, duplicates, own-data isolation, runtime privileges, rollback/context, Profile/Directory regression, health/frontend).')
    console.log('Repeat-safe: existing synthetic employee punches are retained; no delete/reset or credential rotation.')
  } finally { await request('/api/auth/logout', token, {}) }
}
main().catch(error => { console.error('Attendance DEV verification: FAILED. No credentials or raw database errors are logged.'); if (process.env.VERIFY_DEBUG === '1') console.error(String(error?.message).slice(0, 300)); process.exitCode = 1 })
