// One synthetic inactive-employee refund cycle. Restores the DEV employee's
// active state in finally; the financial ledger remains as audit history.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'
import dotenv from 'dotenv'
import { backendRoot, fixturePath, validateTarget, validateFixture } from './seed-dev.mjs'
import { buildApp } from '../src/app.js'

dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
validateTarget({ nodeEnv: process.env.NODE_ENV, host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: 'postgres' })
assert.equal(process.env.DB_USER, 'armada_app_dev')
assert.ok(!process.env.DATABASE_URL && process.argv.length === 2)
const f = JSON.parse(await readFile(fixturePath, 'utf8')); validateFixture(f)
const employeeId = f.tables['public.employees'][2].id
const hcgaId = f.logins.find(x => x.username === 'dev.hcga').user_id
const ordinaryId = f.logins.find(x => x.username === 'dev.employee').user_id
const linkedUserId = f.logins.find(x => x.username === 'dev.director').user_id
const password = process.env.DEV_SEED_ADMIN_PASSWORD ?? (await readFile(join(backendRoot, 'database/private/admin-password.txt'), 'utf8')).trim()
const admin = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME, user: 'postgres', password, connectionTimeoutMillis: 5000 })
const app = buildApp(); app.log.level = 'silent'
let changedStatus = false
let checks = 0
const contributionId = 'f4000000-0000-4000-8000-000000000004'
try {
  await admin.connect(); await app.ready()
  const identity = (await admin.query('SELECT current_database() db,current_user usr,inet_server_addr()::text host')).rows[0]
  assert.equal(identity.db, 'armada_ass_dev'); assert.equal(identity.usr, 'postgres')
  assert.ok(['127.0.0.1','::1'].includes(identity.host.split('/')[0]))
  const employee = (await admin.query('SELECT status,inactive_date FROM public.employees WHERE id=$1', [employeeId])).rows[0]
  assert.equal(employee.status, 'active'); assert.equal(employee.inactive_date, null)
  const hcga = app.jwt.sign({ sub: hcgaId }), ordinary = app.jwt.sign({ sub: ordinaryId })
  async function request(method, url, token, payload) {
    const r = await app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload === undefined ? {} : { payload }) })
    return { status: r.statusCode, body: r.json() }
  }
  async function result(method, url, token, payload) {
    const r = await request(method,url,token,payload)
    assert.equal(r.status,200,`${method} ${url}: ${r.status} ${r.body.error || ''}`)
    return r.body.result
  }
  const current = (await admin.query('SELECT status FROM public.employee_deposit_accounts WHERE employee_id=$1', [employeeId])).rows[0]
  if (current?.status === 'refunded') {
    const ledger = await result('GET','/api/payroll/financial-ledgers',hcga)
    assert.ok(ledger.deposit_transactions.some(x => x.employee_no === 'DEV-EMP-003' && x.transaction_type === 'refund'))
    console.log('Phase 4 DEV refund E2E: already verified; settled ledger retained.')
  } else {
    await result('PUT',`/api/deposits/accounts/${employeeId}`,hcga,{ amount_per_period: 0, status: 'active', start_period: '2026-09-26', note: 'DEV PHASE4 SYNTHETIC REFUND' })
    await admin.query(`INSERT INTO public.employee_deposit_ledger(id,employee_id,transaction_date,transaction_type,amount,note)
      VALUES($1,$2,current_date,'contribution',250000,'DEV PHASE4 SYNTHETIC REFUND') ON CONFLICT(id) DO NOTHING`,[contributionId,employeeId])
    await admin.query("UPDATE public.employees SET status='inactive',inactive_date=current_date WHERE id=$1 AND status='active'",[employeeId])
    changedStatus = true
    const candidates = await result('GET','/api/deposits/refund-candidates',hcga)
    assert.ok(candidates.ready.some(x => x.employee_id === employeeId && Number(x.balance) === 250000)); checks++
    assert.equal((await request('POST',`/api/deposits/accounts/${employeeId}/refund-request`,ordinary)).status,403); checks++
    const requested = await result('POST',`/api/deposits/accounts/${employeeId}/refund-request`,hcga)
    assert.equal(Number(requested.balance),250000); checks++
    const pending = await result('GET','/api/deposits/refund-candidates',hcga)
    assert.ok(pending.pending_finance.some(x => x.employee_id === employeeId)); checks++
    const paid = await result('POST',`/api/deposits/accounts/${employeeId}/refund-paid`,hcga)
    assert.equal(Number(paid.refunded_amount),250000); checks++
    const state = (await admin.query('SELECT status FROM public.employee_deposit_accounts WHERE employee_id=$1',[employeeId])).rows[0]
    assert.equal(state.status,'refunded'); checks++
    console.log(`Phase 4 DEV refund E2E: ${checks} checks passed in armada_ass_dev.`)
  }
} catch (error) {
  console.error('Phase 4 DEV refund E2E failed:', error.message)
  process.exitCode = 1
} finally {
  if (changedStatus) await admin.query("UPDATE public.employees SET status='active',inactive_date=NULL WHERE id=$1",[employeeId]).catch(() => { process.exitCode = 1 })
  await admin.query("UPDATE public.app_users SET status='active' WHERE user_id=$1 AND employee_id=$2",[linkedUserId,employeeId]).catch(() => { process.exitCode = 1 })
  await app.close().catch(() => {})
  await admin.end().catch(() => {})
}
