// Local synthetic financial parity and API E2E. Run after seed-dev.mjs and
// seed-phase4-dev.mjs. Never connects to a production or Supabase endpoint.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import dotenv from 'dotenv'
import { backendRoot, credentialsPath, fixturePath, validateTarget, validateFixture, assertIgnoredCredentialPath } from './seed-dev.mjs'
import { buildApp } from '../src/app.js'
import { pool } from '../src/database/pool.js'

dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
validateTarget({ nodeEnv: process.env.NODE_ENV, host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: 'postgres' })
assert.equal(process.env.DB_USER, 'armada_app_dev')
assert.ok(!process.env.DATABASE_URL)
assertIgnoredCredentialPath()
const base = JSON.parse(await readFile(fixturePath, 'utf8')); validateFixture(base)
const finance = JSON.parse(await readFile(join(backendRoot, 'database/seeds/phase4-financial-fixtures.json'), 'utf8'))
const credentialLines = (await readFile(credentialsPath, 'utf8')).split(/\r?\n/)
const credential = name => credentialLines[credentialLines.indexOf(name) + 1]
const userId = name => base.logins.find(x => x.username === name).user_id
let stage = 'init'
const checks = []
const check = (label, value) => { assert.ok(value, `${stage}: ${label}`); checks.push(label) }
const app = buildApp()
app.log.level = 'silent'

async function request(method, url, token, payload) {
  const res = await app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}` } : {}, ...(payload === undefined ? {} : { payload }) })
  return { status: res.statusCode, body: res.json() }
}
async function expect(status, method, url, token, payload) {
  const r = await request(method, url, token, payload)
  assert.equal(r.status, status, `${stage}: ${method} ${url} returned ${r.status}; ${r.body.error || ''}`)
  return r.body
}
const result = async (method, url, token, body) => (await expect(200, method, url, token, body)).result
async function direct(user, sql, values = []) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    await c.query("SELECT set_config('app.user_id',$1,true)", [user])
    const q = await c.query(sql, values)
    await c.query('ROLLBACK')
    return q.rows[0]?.result
  } catch (error) { await c.query('ROLLBACK').catch(() => {}); throw error }
  finally { c.release() }
}
async function directCalculation(user, runId) {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    await c.query("SELECT set_config('app.user_id',$1,true)", [user])
    const calc = (await c.query('SELECT public.calculate_payroll_workflow($1::uuid) result', [runId])).rows[0].result
    const detail = (await c.query('SELECT public.p4_payroll_detail($1::uuid) result', [runId])).rows[0].result
    await c.query('ROLLBACK')
    return { calc, detail }
  } catch (error) { await c.query('ROLLBACK').catch(() => {}); throw error }
  finally { c.release() }
}
const numeric = row => Object.fromEntries(['gross_income','total_deduction','net_pay','pph21_amount','bpjs_health_amount','bpjs_employment_amount','deposit_amount','cash_advance'].map(k => [k, Number(row[k] || 0)]))

try {
  await app.ready()
  stage = 'authentication and isolation'
  const login = async name => (await expect(200, 'POST', '/api/auth/login', null, { identifier: name, password: credential(name) })).access_token
  const employee = await login('dev.employee')
  const hcga = await login('dev.hcga')
  const director = await login('dev.director')
  await expect(401, 'GET', '/api/payroll/workspace')
  await expect(403, 'GET', '/api/payroll/workspace', employee)
  await expect(403, 'GET', '/api/deposits/refund-candidates', employee)
  await expect(403, 'GET', '/api/payroll/workspace', director)
  await expect(401, 'GET', '/api/payroll/workspace', app.jwt.sign({ sub: userId('dev.disabled') }))
  check('JWT, disabled account, and financial role boundaries', true)
  const ownSlips = await result('GET', '/api/me/payroll/slips', employee)
  check('employee payslip isolation', ownSlips.some(x => x.result_id === finance.employees[0].result_id) && ownSlips.every(x => x.result_id !== finance.employees[1].result_id && x.result_id !== finance.employees[2].result_id))
  await expect(403, 'GET', `/api/tax/runs/${finance.source_run_id}/pph21`, employee)
  check('ungranted employee cannot read company PPh21', true)
  stage = 'compensation PIN'
  const pin = (await readFile(join(backendRoot, 'database/private/dev-payroll-pin.local.txt'), 'utf8')).split(/\r?\n/)[1]
  const wrongPin = await request('POST', '/api/payroll/compensation/read', hcga, { employee_id: finance.employees[0].id, pin: '999999' === pin ? '000000' : '999999' })
  check('wrong payroll PIN cannot read compensation', wrongPin.status >= 400)
  await expect(403, 'POST', '/api/payroll/compensation/read', employee, { employee_id: finance.employees[1].id, pin })
  const compensation = await result('POST', '/api/payroll/compensation/read', hcga, { employee_id: finance.employees[0].id, pin })
  check('valid payroll PIN unlocks only requested synthetic compensation', compensation.length > 0 && compensation.every(x => x.employee_id === finance.employees[0].id))

  stage = 'deposit recalculation and synthetic loan'
  await result('PUT', `/api/deposits/accounts/${finance.employees[0].id}`, hcga, { amount_per_period: 125000, status: 'active', start_period: finance.target_start, note: 'DEV PHASE4 SYNTHETIC' })
  const depositSql = await direct(userId('dev.hcga'), 'SELECT public.apply_employee_deposit_recalculation($1::uuid,true) result', [finance.employees[0].id])
  const depositApi = await result('POST', `/api/deposits/accounts/${finance.employees[0].id}/recalculate`, hcga, { dry_run: true })
  check('deposit recalculation SQL/API numeric parity', JSON.stringify(depositApi) === JSON.stringify(depositSql))
  if (depositApi.applicable && Number(depositApi.delta) !== 0) {
    const applied = await result('POST', `/api/deposits/accounts/${finance.employees[0].id}/recalculate`, hcga, { dry_run: false })
    check('deposit adjustment applied by legacy SQL', applied.applied === true && Number(applied.expected_balance) === Number(depositApi.expected_balance))
  }
  let financialLedgers = await result('GET', '/api/payroll/financial-ledgers', hcga)
  if (!financialLedgers.loans.some(x => x.employee_no === 'DEV-EMP-001' && Number(x.principal_amount) === 500000)) {
    await result('POST', '/api/deposits/loans', hcga, { employee_id: finance.employees[0].id, principal_amount: 500000, repayment_type: 'installment', installment_count: 5, installment_amount: 100000, start_period: finance.target_start, note: 'DEV PHASE4 SYNTHETIC LOAN' })
    financialLedgers = await result('GET', '/api/payroll/financial-ledgers', hcga)
  }
  check('synthetic kasbon is visible in financial ledger', financialLedgers.loans.some(x => x.employee_no === 'DEV-EMP-001' && Number(x.principal_amount) === 500000))

  stage = 'workspace and draft'
  let workspace = await result('GET', '/api/payroll/workspace', hcga)
  check('HCGA sees synthetic source and draft', workspace.runs.some(x => x.payroll_run_id === finance.source_run_id))
  let draft = workspace.runs.find(x => x.period_start === finance.target_start && x.period_end === finance.target_end)
  assert.ok(draft)
  const runId = draft.payroll_run_id
  let detail = await result('GET', `/api/payroll/runs/${runId}/detail`, hcga)
  if (detail.details.length === 0) {
    const created = await result('POST', '/api/payroll/runs', hcga, { start: finance.target_start, end: finance.target_end })
    check('guided payroll copied paid synthetic source', created.target_run_id === runId)
    detail = await result('GET', `/api/payroll/runs/${runId}/detail`, hcga)
  }
  check('roster contains only synthetic employees', detail.details.length === finance.employees.length && detail.details.every(x => finance.employees.some(e => e.id === x.employee_id)))
  await expect(400, 'GET', '/api/payroll/runs/not-a-uuid/detail', hcga)

  if (detail.run.status === 'draft' || detail.run.status === 'revision') {
    stage = 'deposit and kasbon transition'
    await result('PUT', `/api/deposits/accounts/${finance.employees[0].id}`, hcga, { amount_per_period: 125000, status: 'active', start_period: finance.target_start, note: 'DEV PHASE4 SYNTHETIC' })
    const previewSql = await direct(userId('dev.hcga'), 'SELECT public.apply_employee_deposit_recalculation($1::uuid,true) result', [finance.employees[0].id])
    const previewApi = await result('POST', `/api/deposits/accounts/${finance.employees[0].id}/recalculate`, hcga, { dry_run: true })
    check('deposit recalculation preview SQL/API parity', JSON.stringify(previewApi) === JSON.stringify(previewSql))
    let ledgers = await result('GET', '/api/payroll/financial-ledgers', hcga)
    if (!ledgers.loans.some(x => x.employee_no === 'DEV-EMP-001' && Number(x.principal_amount) === 500000)) {
      await result('POST', '/api/deposits/loans', hcga, { employee_id: finance.employees[0].id, principal_amount: 500000, repayment_type: 'installment', installment_count: 5, installment_amount: 100000, start_period: finance.target_start, note: 'DEV PHASE4 SYNTHETIC LOAN' })
      ledgers = await result('GET', '/api/payroll/financial-ledgers', hcga)
    }
    check('synthetic loan appears in ledger', ledgers.loans.some(x => x.employee_no === 'DEV-EMP-001' && Number(x.principal_amount) === 500000))

    stage = 'payroll policy and roster'
    if (detail.run.workflow_step === 'copied') {
      await result('PUT', `/api/payroll/runs/${runId}/policy-choices`, hcga, { choices: detail.details.map(x => ({ result_id: x.id, pph_deducted: true, lateness_deducted: true, bpjs_health_deducted: true, bpjs_employment_deducted: true, deposit_deducted: true })) })
      detail = await result('GET', `/api/payroll/runs/${runId}/detail`, hcga)
    }
    const roster = await result('GET', `/api/payroll/runs/${runId}/roster-preview`, hcga)
    check('roster preview includes synthetic employees', roster.candidates?.length >= finance.employees.length)
    if (detail.run.workflow_step === 'policy_set') {
      await result('PUT', `/api/payroll/runs/${runId}/roster`, hcga, { included_employee_ids: finance.employees.map(x => x.id) })
      await result('POST', `/api/payroll/runs/${runId}/roster-checked`, hcga)
    }
    detail = await result('GET', `/api/payroll/runs/${runId}/detail`, hcga)
    check('roster checked before calculation', ['roster_checked','calculated','reviewing'].includes(detail.run.workflow_step))

    stage = 'direct SQL vs Node calculation'
    const sql = await directCalculation(userId('dev.hcga'), runId)
    const apiCalc = await result('POST', `/api/payroll/runs/${runId}/calculate`, hcga)
    const apiDetail = await result('GET', `/api/payroll/runs/${runId}/detail`, hcga)
    check('payroll calculation return parity', JSON.stringify(apiCalc) === JSON.stringify(sql.calc))
    const before = new Map(sql.detail.details.map(x => [x.employee_id, numeric(x)]))
    check('gross, deductions, net, PPh21, BPJS, deposit and kasbon parity for every employee', apiDetail.details.length === before.size && apiDetail.details.every(x => JSON.stringify(numeric(x)) === JSON.stringify(before.get(x.employee_id))))

    stage = 'tax, BPJS and report parity'
    const directTax = await direct(userId('dev.hcga'), 'SELECT public.get_payroll_pph21_view($1::uuid) result', [runId])
    const apiTax = await result('GET', `/api/tax/runs/${runId}/pph21`, hcga)
    check('PPh21 report SQL/API numeric parity', JSON.stringify(apiTax.rows.map(x => [x.employee_no,Number(x.gross_income),Number(x.pph21_amount)])) === JSON.stringify(directTax.rows.map(x => [x.employee_no,Number(x.gross_income),Number(x.pph21_amount)])))
    const directBpjs = await direct(userId('dev.hcga'), 'SELECT public.recalculate_payroll_bpjs($1::uuid) result', [runId])
    const apiBpjs = await result('POST', `/api/payroll/runs/${runId}/recalculate-bpjs`, hcga)
    check('BPJS recalculation SQL/API parity', JSON.stringify(apiBpjs) === JSON.stringify(directBpjs))
    const directEntity = await direct(userId('dev.hcga'), 'SELECT public.get_payroll_entity_breakdown($1::uuid) result', [runId])
    const apiEntity = await result('GET', `/api/payroll/runs/${runId}/entity-breakdown`, hcga)
    check('entity totals including employer BPJS SQL/API parity', JSON.stringify(apiEntity.rows) === JSON.stringify(directEntity.rows))

    stage = 'review and finalization'
    for (const row of apiDetail.details) await result('POST', '/api/payroll/result-reviews', hcga, { result_id: row.id, reviewed: true })
    await result('POST', `/api/payroll/runs/${runId}/validate`, hcga)
    await result('POST', `/api/payroll/runs/${runId}/status`, hcga, { status: 'approved' })
    const approvedSlip = await result('GET', '/api/me/payroll/slips', employee)
    check('employee sees approved own slip', approvedSlip.some(x => x.payroll_run_id === runId) && approvedSlip.every(x => x.result_id !== finance.employees[1].result_id))
    await result('POST', `/api/payroll/runs/${runId}/status`, hcga, { status: 'paid' })
    const denied = await request('POST', `/api/payroll/runs/${runId}/calculate`, hcga)
    check('finalized payroll cannot be recalculated', denied.status >= 400)
  }

  stage = 'director and final state'
  const final = await result('GET', '/api/payroll/director/final', director)
  check('director sees paid synthetic payroll', final.some(x => x.payroll_run_id === runId))
  stage = 'accountability metadata'
  const savedReport = await result('PUT', `/api/payroll/runs/${runId}/accountability`, hcga, { payload: { uraian: 'DEV PHASE4 SYNTHETIC REPORT', prepared_by_name: 'DEV HCGA', prepared_by_title: 'DEV Payroll Reviewer', approved_by_name: 'DEV Director', approved_by_title: 'DEV Approver' } })
  const directorReport = await result('GET', `/api/payroll/runs/${runId}/accountability`, director)
  check('HCGA report metadata is visible to director', directorReport.report?.id === savedReport.id && directorReport.report?.uraian === 'DEV PHASE4 SYNTHETIC REPORT')
  stage = 'explicit employee report grant'
  await result('POST','/api/payroll/report-grants',hcga,{ employee_id: finance.employees[0].id, view_type: 'PPH21', grant: true })
  try {
    const granted = await result('GET',`/api/tax/runs/${runId}/pph21`,employee)
    check('explicit grant permits approved PPh21 report', granted.run_id === runId && Array.isArray(granted.rows))
    const selfAccess = await result('GET','/api/me/payroll/report-access',employee)
    check('employee report menu access reflects grant', selfAccess.includes('PPH21'))
  } finally {
    await result('POST','/api/payroll/report-grants',hcga,{ employee_id: finance.employees[0].id, view_type: 'PPH21', grant: false })
  }
  const revoked = await request('GET',`/api/tax/runs/${runId}/pph21`,employee)
  check('revoking grant removes PPh21 visibility', revoked.status === 403)
  const slips = await result('GET', '/api/me/payroll/slips', employee)
  const finalDetail = await result('GET', `/api/payroll/runs/${runId}/detail`, hcga)
  const ownResultIds = new Set([finance.employees[0].result_id, ...finalDetail.details.filter(x => x.employee_id === finance.employees[0].id).map(x => x.id)])
  check('employee sees own paid slip only', slips.some(x => x.payroll_run_id === runId) && slips.every(x => ownResultIds.has(x.result_id)))
  console.log(`Phase 4 DEV E2E: ${checks.length} checks passed in armada_ass_dev.`)
} catch (error) {
  console.error(`Phase 4 DEV E2E failed at ${stage}: ${error.message}`)
  process.exitCode = 1
} finally { await app.close() }
