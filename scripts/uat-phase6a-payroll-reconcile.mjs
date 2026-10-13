// Phase 6A pre-UAT payroll reconciliation against the V17 payroll output kept in
// the local historical backup restore. Runs only on a disposable UAT clone of
// armada_ass_phase5_dev named in ASS_UAT_CLONE (R2 reopens and recalculates a
// paid run there). Prints counts, totals and mismatch tallies only: no names,
// identity numbers, bank data or record IDs.
//
//   R1  standalone read APIs (HCGA detail, PPh21, entity breakdown, Director
//       final, own payslips) == V17-stored payroll_employee_results
//   R2  reopen a paid run and recalculate through the standalone API, then
//       compare with the V17 figures captured before the reopen
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'
import dotenv from 'dotenv'
import { backendRoot, validateTarget, verifyTargetConfig } from './seed-dev.mjs'

dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
const config = verifyTargetConfig()
validateTarget(config)
assert.ok(config.allowUatClone, 'Run only against a named UAT clone of the historical restore')
assert.equal(process.env.DB_USER, 'armada_app_dev')
const { buildApp } = await import('../src/app.js')
const { pool } = await import('../src/database/pool.js')

const FIELDS = ['base_salary', 'attendance_allowance', 'fixed_allowance', 'meal_allowance', 'monthly_gross', 'prorated_gross',
  'gross_income', 'payable_days', 'attendance_deduction', 'bpjs_health_amount', 'bpjs_employment_amount', 'deposit_amount',
  'cash_advance', 'pph21_amount', 'total_deduction', 'net_pay', 'arrears_amount', 'unpaid_absence_days', 'late_occurrences',
  'chargeable_late_occurrences']
const num = value => Math.round(Number(value ?? 0) * 100) / 100
const sum = (rows, key) => num(rows.reduce((total, row) => total + num(row[key]), 0))

const app = buildApp(); app.log.level = 'silent'
await app.ready()
// Reference reads use the local admin role; the runtime role has no table access.
const admin = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: config.database, user: 'postgres',
  password: process.env.DEV_SEED_ADMIN_PASSWORD ?? (await readFile(join(backendRoot, 'database/private/admin-password.txt'), 'utf8')).trim() })
await admin.connect()
const sql = async (text, values = []) => (await admin.query(text, values)).rows
assert.deepEqual((await sql('SELECT current_database() AS n, current_user AS u'))[0], { n: config.database, u: 'postgres' })
const runs = await sql(`SELECT id::text, status, period_start::text, period_end::text, version_no FROM public.payroll_runs ORDER BY period_start`)
assert.equal(runs.length, 4, 'expected the four historical V17 payroll runs')
const hcga = (await sql(`SELECT u.user_id::text FROM public.app_users u JOIN public.user_roles r ON r.user_id=u.user_id
  WHERE r.role='function_admin' AND r.function_code='HCGA' AND u.status='active' AND (r.valid_until IS NULL OR r.valid_until>now()) LIMIT 1`))[0].user_id
const director = (await sql(`SELECT u.user_id::text FROM public.app_users u JOIN public.user_roles r ON r.user_id=u.user_id
  WHERE r.function_code='DIRECTOR' AND u.status='active' AND (r.valid_until IS NULL OR r.valid_until>now()) LIMIT 1`))[0].user_id
const token = user => app.jwt.sign({ sub: user })
async function call(method, url, user, payload) {
  const response = await app.inject({ method, url, headers: user ? { authorization: `Bearer ${token(user)}` } : {}, ...(payload === undefined ? {} : { payload }) })
  return { status: response.statusCode, body: response.headers['content-type']?.includes('json') ? response.json() : null }
}
function compare(label, expected, actual, report, expectValue = (row, field) => row[field]) {
  const byEmployee = new Map(actual.map(row => [row.employee_id, row]))
  let missing = 0
  for (const row of expected) {
    const other = byEmployee.get(row.employee_id)
    if (!other) { missing++; continue }
    for (const field of FIELDS) {
      if (!(field in other) || !(field in row)) continue
      report.compared++
      if (num(expectValue(row, field)) !== num(other[field])) { report.mismatches++; report.fields[field] = (report.fields[field] ?? 0) + 1 }
    }
  }
  report.missing_rows += missing
  report.extra_rows += Math.max(0, actual.length - (expected.length - missing))
  report.sources.add(label)
}

const result = { database: config.database, v17_reference: 'payroll_employee_results restored from the V17 backup (local, read-only source)', runs: [] }
const r1 = { compared: 0, mismatches: 0, missing_rows: 0, extra_rows: 0, fields: {}, sources: new Set() }
const r1View = { compared: 0, mismatches: 0, missing_rows: 0, extra_rows: 0, fields: {}, sources: new Set() }
// V17 payroll_admin_detail display rules (view restored from the V17 backup): a
// result that is neither approved nor reviewed shows net 0, and an applied HCGA
// manual payment decision replaces net pay and the derived total deduction.
const decisions = new Map((await sql(`SELECT x.id::text, d.approved, v.reviewed, d.manual_net_pay FROM public.payroll_employee_results x
  LEFT JOIN public.payroll_payment_decisions d ON d.payroll_result_id=x.id LEFT JOIN public.payroll_result_reviews v ON v.payroll_result_id=x.id`)).map(row => [row.id, row]))
function v17View(row, field) {
  const d = decisions.get(row.id) ?? {}
  const accepted = d.approved ?? d.reviewed ?? false
  if (field === 'net_pay') return !accepted ? 0 : d.manual_net_pay != null ? num(d.manual_net_pay) : row.net_pay
  if (field === 'total_deduction') return accepted && d.manual_net_pay != null ? Math.max(num(num(row.gross_income) - num(d.manual_net_pay)), 0) : row.total_deduction
  return row[field]
}
const payslip = { checked: 0, not_listed: 0, value_mismatch: 0, fields: {}, http_errors: 0, mfa_required_accounts_excluded: 0 }
const totals = []
try {
  // ---- R1: read parity ---------------------------------------------------
  for (const run of runs) {
    const stored = await sql(`SELECT * FROM public.payroll_employee_results WHERE payroll_run_id=$1`, [run.id])
    const detail = await call('GET', `/api/payroll/runs/${run.id}/detail`, hcga)
    assert.equal(detail.status, 200)
    compare('hcga_detail', stored, detail.body.result.details, r1)
    compare('hcga_detail', stored, detail.body.result.details, r1View, v17View)
    const pph = await call('GET', `/api/tax/runs/${run.id}/pph21`, hcga)
    assert.equal(pph.status, 200)
    const pphRows = pph.body.result.rows
    const entity = await call('GET', `/api/payroll/runs/${run.id}/entity-breakdown`, hcga)
    assert.equal(entity.status, 200)
    const entityRows = entity.body.result.rows
    const line = { period: `${run.period_start}..${run.period_end}`, status: run.status, version: run.version_no, employees: stored.length,
      v17: { gross: sum(stored, 'gross_income'), pph21: sum(stored, 'pph21_amount'), deductions: sum(stored, 'total_deduction'), net: sum(stored, 'net_pay') },
      api: { detail_rows: detail.body.result.details.length, detail_net: sum(detail.body.result.details, 'net_pay'),
        pph21_rows: pphRows.length, pph21_gross: sum(pphRows, 'gross_income'), pph21_total: sum(pphRows, 'pph21_amount'),
        entity_employees: entityRows.reduce((t, row) => t + Number(row.jumlah_karyawan), 0), entity_gross: sum(entityRows, 'total_bruto'),
        entity_deductions: sum(entityRows, 'total_potongan'), entity_net: sum(entityRows, 'total_netto'), entity_pph21: sum(entityRows, 'pph21') } }
    line.match = { detail_net: line.api.detail_net === line.v17.net, pph21_rows: line.api.pph21_rows === stored.length,
      pph21_gross: line.api.pph21_gross === line.v17.gross, pph21_total: line.api.pph21_total === line.v17.pph21,
      entity_employees: line.api.entity_employees === stored.length, entity_gross: line.api.entity_gross === line.v17.gross,
      entity_deductions: line.api.entity_deductions === line.v17.deductions, entity_net: line.api.entity_net === line.v17.net,
      entity_pph21: line.api.entity_pph21 === line.v17.pph21 }
    totals.push(line)

    // Own payslips: every linked active account with a result in this run.
    const owners = await sql(`SELECT u.user_id::text, x.* FROM public.payroll_employee_results x JOIN public.app_users u ON u.employee_id=x.employee_id
      WHERE x.payroll_run_id=$1 AND u.status='active' AND NOT u.must_change_password AND NOT u.mfa_required`, [run.id])
    // Standalone login refuses mfa_required accounts (403 MFA_REQUIRED) until MFA is audited.
    payslip.mfa_required_accounts_excluded += Number((await sql(`SELECT count(*) AS n FROM public.payroll_employee_results x JOIN public.app_users u ON u.employee_id=x.employee_id
      WHERE x.payroll_run_id=$1 AND u.status='active' AND u.mfa_required`, [run.id]))[0].n)
    for (const owner of owners) {
      const slips = await call('GET', '/api/me/payroll/slips', owner.user_id)
      if (slips.status !== 200) { payslip.http_errors++; payslip.http_status = { ...payslip.http_status, [`${slips.status} ${slips.body?.error ?? ''}`]: (payslip.http_status?.[`${slips.status} ${slips.body?.error ?? ''}`] ?? 0) + 1 }; continue }
      const slip = (Array.isArray(slips.body.result) ? slips.body.result : slips.body.result?.slips ?? [])
        .find(item => (item.payroll_run_id ?? item.run_id) === run.id)
      payslip.checked++
      if (!slip) { payslip.not_listed++; continue }
      const wrong = ['gross_income', 'pph21_amount', 'net_pay'].filter(field => field in slip && num(slip[field]) !== num(owner[field]))
      if (wrong.length) payslip.value_mismatch++
      for (const field of wrong) payslip.fields[field] = (payslip.fields[field] ?? 0) + 1
    }
  }
  const final = await call('GET', '/api/payroll/director/final', director)
  assert.equal(final.status, 200)
  const finalRuns = Array.isArray(final.body.result) ? final.body.result : []
  result.director_final = { runs: finalRuns.length,
    employee_counts_match: finalRuns.every(item => {
      const line = totals.find(t => t.period.startsWith(String(item.period_start ?? '').slice(0, 10)))
      return !line || item.companies.reduce((t, c) => t + Number(c.employee_count), 0) === line.employees
    }) }

  // Authorization on the same reads.
  const employee = (await sql(`SELECT u.user_id::text FROM public.app_users u JOIN public.user_roles r ON r.user_id=u.user_id
    WHERE u.status='active' AND NOT u.must_change_password AND u.employee_id IS NOT NULL
    GROUP BY u.user_id HAVING bool_and(r.role='employee') LIMIT 1`))[0].user_id
  result.authorization = {
    employee_detail: (await call('GET', `/api/payroll/runs/${runs[3].id}/detail`, employee)).status,
    employee_director_final: (await call('GET', '/api/payroll/director/final', employee)).status,
    director_hcga_detail: (await call('GET', `/api/payroll/runs/${runs[3].id}/detail`, director)).status,
    anonymous_detail: (await call('GET', `/api/payroll/runs/${runs[3].id}/detail`, null)).status }

  result.r1_read_parity = { raw_vs_stored_results: { ...r1, sources: undefined },
    vs_v17_view_rules: { ...r1View, sources: undefined }, payslips: payslip }
  result.runs = totals

  // ---- R2: recompute the latest paid run ----------------------------------
  const latest = runs[runs.length - 1]
  const before = await sql(`SELECT * FROM public.payroll_employee_results WHERE payroll_run_id=$1`, [latest.id])
  const r2 = { period: `${latest.period_start}..${latest.period_end}`, employees_v17: before.length, steps: {} }
  r2.steps.reopen = (await call('POST', `/api/payroll/runs/${latest.id}/reopen-paid`, hcga, { reason: 'Phase 6A pre-UAT recompute on disposable clone' })).status
  const calc = await call('POST', `/api/payroll/runs/${latest.id}/calculate`, hcga, {})
  r2.steps.calculate = calc.status
  if (calc.status !== 200) r2.calculate_error = calc.body?.error ?? null
  if (calc.status !== 200) r2.calculate_message_present = Boolean(calc.body?.message)
  const after = await sql(`SELECT * FROM public.payroll_employee_results WHERE payroll_run_id=$1`, [latest.id])
  const diff = { compared: 0, mismatches: 0, missing_rows: 0, extra_rows: 0, fields: {}, sources: new Set() }
  compare('recalculated', before, after, diff)
  r2.employees_recalculated = after.length
  r2.comparison = { ...diff, sources: undefined }
  r2.totals = { v17_net: sum(before, 'net_pay'), recalculated_net: sum(after, 'net_pay'), v17_pph21: sum(before, 'pph21_amount'),
    recalculated_pph21: sum(after, 'pph21_amount'), v17_gross: sum(before, 'gross_income'), recalculated_gross: sum(after, 'gross_income') }
  result.r2_recompute = r2
  console.log(JSON.stringify(result, null, 1))
} finally {
  await app.close(); await pool.end().catch(() => {}); await admin.end()
}
