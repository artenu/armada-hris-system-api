// Destructive only to its own temporary synthetic attachment in local DEV.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import dotenv from 'dotenv'
import { backendRoot, fixturePath, validateTarget, validateFixture } from './seed-dev.mjs'
import { buildApp } from '../src/app.js'
import { storage, signObjectLink, verifyObjectLink } from '../src/storage/storage.js'

dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
validateTarget({ nodeEnv: process.env.NODE_ENV, host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: 'postgres' })
assert.equal(process.env.DB_USER, 'armada_app_dev')
assert.notEqual(process.env.STORAGE_DRIVER, 'nas')
assert.ok(!process.env.DATABASE_URL)
const fixture = JSON.parse(await readFile(fixturePath, 'utf8')); validateFixture(fixture)
const finance = JSON.parse(await readFile(join(backendRoot, 'database/seeds/phase4-financial-fixtures.json'), 'utf8'))
const user = name => fixture.logins.find(x => x.username === name).user_id
const app = buildApp(); app.log.level = 'silent'
const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF')
let attachmentId = null, checks = 0
const token = name => app.jwt.sign({ sub: user(name) })
async function request(method, url, who, payload, headers = {}) {
  const response = await app.inject({ method, url, headers: { ...(who ? { authorization: `Bearer ${token(who)}` } : {}), ...headers }, ...(payload === undefined ? {} : { payload }) })
  return { status: response.statusCode, body: response.headers['content-type']?.includes('application/json') ? response.json() : response.body }
}
function check(ok, label) { assert.ok(ok, label); checks++ }
try {
  await app.ready()
  const health = await request('GET', '/health', null)
  check(health.status === 200 && health.body.database.status === 'ok' && health.body.storage.status === 'ok', 'database and storage health are separate and healthy')
  const workspace = await request('GET', '/api/payroll/workspace', 'dev.hcga')
  const targetRun = workspace.body.result.runs.find(x => x.period_start?.slice(0, 10) === finance.target_start)?.payroll_run_id
  assert.ok(targetRun, 'Synthetic target payroll period must exist')
  const base = `/api/payroll/runs/${targetRun}/accountability/attachments`
  const headers = { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent('phase5-test.pdf'), 'x-file-type': 'application/pdf' }
  check((await request('POST', base, null, pdf, headers)).status === 401, 'anonymous upload denied')
  check((await request('POST', base, 'dev.employee', pdf, headers)).status === 403, 'employee upload denied')
  check((await request('POST', base, 'dev.hcga', pdf, { ...headers, 'x-file-name': encodeURIComponent('../evil.pdf') })).status === 400, 'traversal name denied')
  check((await request('POST', base, 'dev.hcga', pdf, { ...headers, 'x-file-type': 'image/png' })).status === 400, 'MIME mismatch denied')
  check((await request('POST', base, 'dev.hcga', Buffer.alloc(10 * 1024 * 1024 + 1), headers)).status === 413, 'oversized upload denied')
  const uploaded = await request('POST', base, 'dev.hcga', pdf, headers)
  check(uploaded.status === 200 && Boolean(uploaded.body.id), 'HCGA upload accepted')
  attachmentId = uploaded.body.id
  const list = await request('GET', `/api/payroll/runs/${targetRun}/accountability`, 'dev.hcga')
  check(list.status === 200 && list.body.result.attachments.some(x => x.id === attachmentId), 'metadata linked to report')
  const ownLink = await request('POST', `${base}/${attachmentId}/link`, 'dev.hcga', {})
  check(ownLink.status === 200 && ownLink.body.url.includes('/api/files/'), 'HCGA signed link')
  const object = verifyObjectLink(new URL(ownLink.body.url).searchParams.get('token'))
  check(object?.bucket === 'payroll-accountability-files' && await storage.exists(object.bucket, object.path), 'uploaded object exists in local provider')
  const director = await request('POST', `${base}/${attachmentId}/link`, 'dev.director', {})
  check(director.status === 200, 'Director financial read')
  check((await request('POST', `${base}/${attachmentId}/link`, 'dev.employee', {})).status === 403, 'employee financial read denied')
  const other = await request('POST', `/api/payroll/runs/${finance.source_run_id}/accountability/attachments/${attachmentId}/link`, 'dev.hcga', {})
  check(other.status === 404, 'cross-report attachment denied')
  const file = await request('GET', new URL(ownLink.body.url).pathname + new URL(ownLink.body.url).search, null)
  check(file.status === 200 && file.body === pdf.toString(), 'signed file bytes match source')
  const expired = signObjectLink({ bucket: 'payroll-accountability-files', path: `${targetRun}/expired.pdf`, ttlSeconds: 1 }, 1000)
  check((await request('GET', `/api/files/expired.pdf?token=${expired}`, null)).status === 404, 'expired token denied')
  const removed = await request('DELETE', `${base}/${attachmentId}`, 'dev.hcga')
  check(removed.status === 200, 'HCGA deletion accepted')
  attachmentId = null
  check(!await storage.exists(object.bucket, object.path), 'deleted object removed from local provider')
  check((await request('POST', `${base}/${uploaded.body.id}/link`, 'dev.hcga', {})).status === 404, 'deleted metadata no longer linkable')
  console.log(`Phase 5 local storage E2E: ${checks} checks passed.`)
} finally {
  if (attachmentId) {
    // Leave the row intact on unexpected failure; a human can inspect it.
    console.error('Temporary attachment remains for inspection:', attachmentId)
  }
  await app.close()
}
