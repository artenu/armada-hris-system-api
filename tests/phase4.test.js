import { beforeAll, beforeEach, afterAll, describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { payrollRouteTable } from '../src/modules/payroll/payroll.routes.js'
import { depositRouteTable } from '../src/modules/deposits/deposits.routes.js'

const db = vi.hoisted(() => ({ viewer: null, result: null, error: null, calls: [] }))
const user = vi.hoisted(() => ({ value: null }))
vi.mock('../src/database/pool.js', () => ({ pool: { end: async () => {}, query: async () => ({ rows: [] }), connect: async () => ({
  release() {}, async query(sql, values) {
    db.calls.push([sql, values])
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) || sql.includes('set_config')) return { rows: [] }
    if (sql.includes('p2_viewer()')) return { rows: [{ result: db.viewer }] }
    if (db.error) throw db.error
    return { rows: [{ result: db.result }] }
  }
}) } }))
vi.mock('../src/modules/auth/auth.service.js', async original => ({ ...await original(), getMe: vi.fn(async () => user.value) }))

const id = '00000000-0000-4000-8000-000000000001'
const other = '00000000-0000-4000-8000-000000000002'
const employee = { employee_id: id, hcga: false, director: false, super_admin: false, fleet_editor: false, fleet_view: false }
let app
const previous = process.env.JWT_ACCESS_SECRET
beforeAll(async () => {
  process.env.JWT_ACCESS_SECRET = 'phase4-test-only-jwt-secret-value-0123'
  const { buildApp } = await import('../src/app.js')
  app = buildApp(); app.log.level = 'silent'; await app.ready()
}, 30000)
afterAll(async () => { await app?.close(); if (previous === undefined) delete process.env.JWT_ACCESS_SECRET; else process.env.JWT_ACCESS_SECRET = previous })
beforeEach(() => {
  Object.assign(db, { viewer: employee, result: [], error: null, calls: [] })
  user.value = { id, employee_id: id, must_change_password: false, roles: [{ role: 'employee' }] }
})
const auth = () => ({ authorization: 'Bearer ' + app.jwt.sign({ sub: id }) })
const sqlCalls = () => db.calls.filter(([sql]) => sql.startsWith('SELECT public.') && !sql.includes('p2_viewer()'))

describe('Phase 4 fixed financial API', () => {
  it('offers report periods through a fixed authorized V17 function and rejects unknown kinds', async () => {
    db.result = { available_periods: [{ run_id: id, period_start: '2026-09-01', period_end: '2026-09-30', status: 'paid' }], rows: [{ secret: 'not-returned' }] }
    const response = await app.inject({ method: 'GET', url: '/api/me/payroll/report-periods?kind=PPH21', headers: auth() })
    expect(response.statusCode).toBe(200)
    expect(response.json().items).toHaveLength(1)
    expect(JSON.stringify(response.json())).not.toContain('secret')
    expect(sqlCalls().at(-1)[0]).toBe('SELECT public.get_payroll_pph21_view(NULL::uuid) AS result')
    expect((await app.inject({ method: 'GET', url: '/api/me/payroll/report-periods?kind=OTHER', headers: auth() })).statusCode).toBe(400)
  })
  it('declares fixed functions and scoped routes, never a frontend-selected SQL function', () => {
    const all = [...payrollRouteTable, ...depositRouteTable]
    expect(all.length).toBeGreaterThan(35)
    expect(new Set(all.map(x => `${x.method} ${x.url}`)).size).toBe(all.length)
    expect(all.every(x => /^SELECT public\.[a-z0-9_]+\(/.test(x.sql) && !x.url.includes(':name'))).toBe(true)
    expect(all.every(x => ['self','member','hcga','director','view'].includes(x.access))).toBe(true)
  })

  it('requires JWT and blocks an ordinary employee from financial administration', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/payroll/workspace' })).statusCode).toBe(401)
    expect((await app.inject({ method: 'GET', url: '/api/payroll/workspace', headers: auth() })).statusCode).toBe(403)
    expect((await app.inject({ method: 'POST', url: '/api/deposits/loans', headers: auth(), payload: {} })).statusCode).toBe(403)
    expect(sqlCalls()).toHaveLength(0)
  })

  it('keeps employee slip lookup scoped to the SQL self-service function', async () => {
    db.result = [{ result_id: id }]
    const response = await app.inject({ method: 'GET', url: '/api/me/payroll/slips', headers: auth() })
    expect(response.statusCode).toBe(200)
    expect(response.json().result).toEqual(db.result)
    expect(sqlCalls().map(([sql]) => sql)).toEqual(['SELECT public.get_my_payslips() AS result'])
  })

  it('binds payroll ids and numeric values, with strict input validation', async () => {
    db.viewer = { ...employee, hcga: true }
    db.result = { updated: 1 }
    const response = await app.inject({ method: 'POST', url: '/api/payroll/adjustments', headers: auth(), payload: {
      run_id: id, employee_id: other, type: 'arrears', description: 'DEV test', amount: 125000
    } })
    expect(response.statusCode).toBe(200)
    expect(sqlCalls()[0][0]).toContain('public.set_payroll_income_adjustment(')
    expect(sqlCalls()[0][1]).toEqual([id, other, 'arrears', 'DEV test', 125000])
    const invalid = await app.inject({ method: 'POST', url: '/api/payroll/adjustments', headers: auth(), payload: { run_id: 'bad', employee_id: other, amount: 2, unknown: true } })
    expect(invalid.statusCode).toBe(400)
  })

  it('creates guided payroll for an explicit ARMADA or ARTHA group only', async () => {
    db.viewer = { ...employee, hcga: true }
    db.result = { target_run_id: id, payroll_group: 'ARTHA' }
    const response = await app.inject({ method: 'POST', url: '/api/payroll/runs', headers: auth(), payload: { start: '2026-11-26', end: '2026-12-25', group: 'ARTHA' } })
    expect(response.statusCode).toBe(200)
    expect(sqlCalls()[0][0]).toBe('SELECT public.create_guided_payroll(p_start=>$1::date,p_end=>$2::date,p_group=>$3::text) AS result')
    expect(sqlCalls()[0][1]).toEqual(['2026-11-26', '2026-12-25', 'ARTHA'])
    for (const group of [undefined, 'armada', 'OTHER']) {
      const invalid = await app.inject({ method: 'POST', url: '/api/payroll/runs', headers: auth(), payload: { start: '2026-11-26', end: '2026-12-25', group } })
      expect(invalid.statusCode).toBe(400)
    }
    expect(sqlCalls()).toHaveLength(1)
  })

  it('sets a direct deduction and a zero-pay note through fixed HCGA functions', async () => {
    db.viewer = { ...employee, hcga: true }
    db.result = { deleted: false, amount: 50000 }
    const saved = await app.inject({ method: 'PUT', url: `/api/payroll/runs/${id}/direct-deductions`, headers: auth(), payload: { employee_id: other, amount: 50000, note: 'Ganti rugi seragam' } })
    expect(saved.statusCode).toBe(200)
    expect(sqlCalls()[0][0]).toContain('public.set_payroll_direct_deduction(p_run_id=>$1::uuid,p_employee_id=>$2::uuid,p_amount=>$3::numeric,p_note=>$4::text)')
    expect(sqlCalls()[0][1]).toEqual([id, other, 50000, 'Ganti rugi seragam'])
    const removed = await app.inject({ method: 'PUT', url: `/api/payroll/runs/${id}/direct-deductions`, headers: auth(), payload: { employee_id: other, amount: 0 } })
    expect(removed.statusCode).toBe(200)
    expect((await app.inject({ method: 'PUT', url: `/api/payroll/runs/${id}/direct-deductions`, headers: auth(), payload: { employee_id: other, amount: -1, note: 'Tidak valid' } })).statusCode).toBe(400)
    const note = await app.inject({ method: 'PUT', url: `/api/payroll/results/${id}/zero-pay-note`, headers: auth(), payload: { note: 'Cuti di luar tanggungan' } })
    expect(note.statusCode).toBe(200)
    expect(sqlCalls().at(-1)[0]).toContain('public.set_payroll_zero_pay_note(p_result_id=>$1::uuid,p_note=>$2::text)')
    user.value.roles = [{ role: 'employee' }]
    db.viewer = employee
    expect((await app.inject({ method: 'PUT', url: `/api/payroll/runs/${id}/direct-deductions`, headers: auth(), payload: { employee_id: other, amount: 1, note: 'Bukan HCGA' } })).statusCode).toBe(403)
  })

  it('edits and cancels an employee loan through fixed HCGA functions', async () => {
    db.viewer = { ...employee, hcga: true }
    db.result = { id, affected_runs: [] }
    const edited = await app.inject({ method: 'PUT', url: `/api/deposits/loans/${id}`, headers: auth(), payload: {
      principal_amount: 400000, repayment_type: 'installment', installment_count: 4, installment_amount: 0, start_period: '2026-11-26', note: 'Koreksi nominal kasbon' } })
    expect(edited.statusCode).toBe(200)
    expect(sqlCalls()[0][0]).toBe('SELECT public.update_employee_loan(p_loan_id=>$1::uuid,p_principal_amount=>$2::numeric,p_repayment_type=>$3::text,p_installment_count=>$4::integer,p_installment_amount=>$5::numeric,p_start_period=>$6::date,p_note=>$7::text) AS result')
    expect(sqlCalls()[0][1]).toEqual([id, 400000, 'installment', 4, 0, '2026-11-26', 'Koreksi nominal kasbon'])
    expect((await app.inject({ method: 'PUT', url: `/api/deposits/loans/${id}`, headers: auth(), payload: {
      principal_amount: 400000, repayment_type: 'weekly', installment_count: 4, installment_amount: 0, start_period: '2026-11-26', note: 'Jenis salah' } })).statusCode).toBe(400)
    const cancelled = await app.inject({ method: 'POST', url: `/api/deposits/loans/${id}/cancel`, headers: auth(), payload: { reason: 'Salah input karyawan' } })
    expect(cancelled.statusCode).toBe(200)
    expect(sqlCalls().at(-1)[0]).toBe('SELECT public.cancel_employee_loan(p_loan_id=>$1::uuid,p_reason=>$2::text) AS result')
    expect((await app.inject({ method: 'POST', url: `/api/deposits/loans/${id}/cancel`, headers: auth(), payload: {} })).statusCode).toBe(400)
    db.viewer = employee
    expect((await app.inject({ method: 'POST', url: `/api/deposits/loans/${id}/cancel`, headers: auth(), payload: { reason: 'Bukan HCGA' } })).statusCode).toBe(403)
  })

  it('blocks password-change-required users before the SQL function', async () => {
    user.value.must_change_password = true
    const response = await app.inject({ method: 'GET', url: '/api/me/payroll/slips', headers: auth() })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toBe('PASSWORD_CHANGE_REQUIRED')
    expect(sqlCalls()).toHaveLength(0)
  })

  it('normalizes financial SQL errors and never returns raw PostgreSQL details', async () => {
    db.viewer = { ...employee, hcga: true }
    db.error = Object.assign(new Error('sensitive column constraint and amount'), { code: '23514', detail: 'secret payroll value' })
    const response = await app.inject({ method: 'POST', url: `/api/payroll/runs/${id}/calculate`, headers: auth() })
    expect(response.statusCode).toBe(422)
    expect(response.json()).toEqual({ error: 'INVALID_VALUE' })
    expect(response.body).not.toContain('secret')
  })
})

describe('Fleet KPI evidence regression', () => {
  it('stores affirmative service evidence using the constrained Ya value', () => {
    const migration = readFileSync(new URL('../database/migrations/010_service_kpi_evidence_status.sql', import.meta.url), 'utf8')
    expect(migration).toContain("'Ya',")
    expect(migration).not.toMatch(/\b'DONE'\s*,\s*coalesce/)
    expect(migration).toContain('record_service_kpi_evidence')
  })
})
