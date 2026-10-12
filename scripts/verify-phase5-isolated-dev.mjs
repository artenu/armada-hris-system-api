// Historical metadata -> authorized link -> copied bytes on the isolated DEV API.
// Requires the local Phase 5 server on 3007 and ignored private credentials.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import pg from 'pg'

const root = fileURLToPath(new URL('../', import.meta.url))
dotenv.config({ path: join(root, '.env'), quiet: true })
assert.deepEqual(process.argv.slice(2), ['--isolated-dev'])
const origin = 'http://localhost:3007'
const inventory = JSON.parse(await readFile(join(root, 'database/private/phase5-backup-inventory.json')))
const reconciliation = JSON.parse(await readFile(join(root, 'database/private/phase5-business-reconciliation.json')))
const credentials = JSON.parse(await readFile(join(root, 'database/private/phase5-browser-credentials.json')))
const objects = new Map(inventory.entries.map(entry => [entry.key, entry]))
assert.equal(reconciliation.summary.missing_references, 0)
const health = await (await fetch(origin + '/health')).json()
assert.equal(health.database.name, 'armada_ass_phase5_dev')
assert.equal(health.database.user, 'armada_app_dev')
assert.equal(health.storage.status, 'ok')

async function login(account) {
  const response = await fetch(origin + '/api/auth/login', { method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier: credentials[account].email, password: credentials[account].password }) })
  assert.equal(response.status, 200, `${account} login`)
  return (await response.json()).access_token
}
const admin = await login('admin')
const director = await login('director')
const employee = await login('employee')
async function api(method, path, token, body) {
  const response = await fetch(origin + path, { method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: response.status, data: await response.json() }
}
async function bytes(link, key, disposition) {
  assert.equal(typeof link?.url, 'string', `${key} link missing`)
  const response = await fetch(link.url)
  assert.equal(response.status, 200, `${key} file response`)
  assert.match(response.headers.get('content-disposition'), new RegExp(`^${disposition}`))
  const data = Buffer.from(await response.arrayBuffer())
  assert.equal(data.length, objects.get(key).size)
  assert.equal(createHash('sha256').update(data).digest('hex'), objects.get(key).sha256)
}
function sample(table) {
  const ref = reconciliation.references.find(item => item.table === table && item.present)
  assert.ok(ref, `Missing ${table} historical reference`)
  return ref
}
const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432),
  database: 'armada_ass_phase5_dev', user: 'postgres',
  password: process.env.DEV_SEED_ADMIN_PASSWORD ??
    (await readFile(join(root, 'database/private/admin-password.txt'), 'utf8')).trim() })
await db.connect()
const identity = (await db.query('SELECT current_database() AS name, current_user AS role')).rows[0]
assert.deepEqual(identity, { name: 'armada_ass_phase5_dev', role: 'postgres' })
let checks = 0
try {
  const photo = sample('employees')
  const photoUrl = `/api/employees/${photo.record_id}/photo-link`
  assert.equal((await api('GET', photoUrl, null)).status, 401); checks++
  const photoLink = await api('GET', photoUrl, admin)
  assert.equal(photoLink.status, 200); await bytes(photoLink.data, photo.key, 'inline'); checks++

  const training = sample('training_materials')
  const trainingUrl = `/api/training/materials/${training.record_id}/link`
  const trainingLink = await api('POST', trainingUrl, admin)
  assert.equal(trainingLink.status, 200); await bytes(trainingLink.data, training.key, 'inline'); checks++
  const employeeTraining = await api('POST', trainingUrl, employee)
  assert.equal(employeeTraining.status, 200); await bytes(employeeTraining.data, training.key, 'inline'); checks++

  const office = sample('office_vehicle_usages')
  const officeUrl = '/api/office-vehicles/photos/link'
  const officeLink = await api('POST', officeUrl, admin, { path: office.value })
  assert.equal(officeLink.status, 200); await bytes(officeLink.data, office.key, 'inline'); checks++

  const payroll = sample('payroll_accountability_attachments')
  const run = (await db.query(`SELECT r.payroll_run_id FROM public.payroll_accountability_attachments a
    JOIN public.payroll_accountability_reports r ON r.id = a.report_id WHERE a.id = $1`,
  [payroll.record_id])).rows[0]?.payroll_run_id
  assert.ok(run)
  const payrollUrl = `/api/payroll/runs/${run}/accountability/attachments/${payroll.record_id}/link`
  assert.equal((await api('POST', payrollUrl, null, {})).status, 401); checks++
  assert.equal((await api('POST', payrollUrl, employee, {})).status, 403); checks++
  const payrollPreview = await api('POST', payrollUrl, admin, {})
  assert.equal(payrollPreview.status, 200); await bytes(payrollPreview.data, payroll.key, 'inline'); checks++
  const payrollDownload = await api('POST', payrollUrl, director, { download: true })
  assert.equal(payrollDownload.status, 200); await bytes(payrollDownload.data, payroll.key, 'attachment'); checks++
  const historicalAttachments = (await db.query(`SELECT a.id, r.payroll_run_id FROM public.payroll_accountability_attachments a
    JOIN public.payroll_accountability_reports r ON r.id = a.report_id`)).rows
  const linkFailures = []
  for (const row of historicalAttachments) {
    const path = `/api/payroll/runs/${row.payroll_run_id}/accountability/attachments/${row.id}/link`
    const response = await api('POST', path, admin, {})
    if (response.status !== 200) linkFailures.push(response.status)
  }
  assert.equal(linkFailures.length, 0, `Historical attachment link failures: ${JSON.stringify(linkFailures)}`)
  checks += historicalAttachments.length

  const absent = await fetch(origin + '/api/files/unsigned.pdf')
  assert.equal(absent.status, 404); checks++
  console.log(JSON.stringify({ database: health.database.name, business_references: reconciliation.summary.total_references,
    matched: reconciliation.summary.matched_references, historical_route_checks: checks,
    sample_buckets: 4, payroll_attachment_links: historicalAttachments.length, browser: 'pending' }))
} finally { await db.end() }
