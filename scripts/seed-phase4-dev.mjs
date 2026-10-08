import pg from 'pg'
import dotenv from 'dotenv'
import { readFile, writeFile, unlink } from 'node:fs/promises'
import { randomInt } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateTarget } from './seed-dev.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
dotenv.config({ path: join(root, '.env'), quiet: true })
const fixture = JSON.parse(await readFile(join(root, 'database/seeds/phase4-financial-fixtures.json'), 'utf8'))
const config = { nodeEnv: process.env.NODE_ENV, host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: 'postgres' }
validateTarget(config)
if (process.argv.length !== 2 || process.env.DATABASE_URL) throw new Error('LOCAL_DEV_ONLY')
const password = process.env.DEV_SEED_ADMIN_PASSWORD ?? (await readFile(join(root, 'database/private/admin-password.txt'), 'utf8')).trim()
const client = new pg.Client({ host: config.host, port: Number(config.port), database: config.database, user: 'postgres', password, connectionTimeoutMillis: 5000 })
const pinPath = join(root, 'database/private/dev-payroll-pin.local.txt')
let createdPinFile = false
try {
  await client.connect()
  const identity = await client.query('SELECT current_database() db,current_user usr,inet_server_addr()::text host')
  if (identity.rows[0].db !== 'armada_ass_dev' || identity.rows[0].usr !== 'postgres' || !['127.0.0.1', '::1'].includes(identity.rows[0].host.split('/')[0])) throw new Error('LOCAL_DEV_ONLY')
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE')
  await client.query('SELECT pg_advisory_xact_lock(146099014)')
  const ids = fixture.employees.map(e => e.id)
  const existing = await client.query('SELECT id FROM public.employees WHERE id=ANY($1::uuid[])', [ids])
  if (existing.rowCount !== ids.length) throw new Error('BASE_DEV_FIXTURE_REQUIRED')
  const pre = await client.query('SELECT id,status,period_start::text,period_end::text FROM public.payroll_runs WHERE period_start=$1 AND period_end=$2', [fixture.source_start, fixture.source_end])
  if (pre.rowCount && (pre.rows[0].id !== fixture.source_run_id || pre.rows[0].status !== 'paid')) throw new Error('FIXTURE_CONFLICT')
  for (const e of fixture.employees) {
    const comp = await client.query('SELECT id,base_salary FROM public.employee_compensations WHERE employee_id=$1 AND effective_from=$2', [e.id, fixture.source_start])
    if (comp.rowCount && (comp.rows[0].id !== e.compensation_id || Number(comp.rows[0].base_salary) !== e.salary)) throw new Error('FIXTURE_CONFLICT')
    await client.query(`INSERT INTO public.employee_compensations(id,employee_id,base_gross,effective_from,note,base_salary,attendance_allowance,fixed_allowance,meal_allowance,bpjs_health_base,bpjs_employment_base,monthly_deposit)
      VALUES($1,$2,$3,$4,'DEV PHASE4 SYNTHETIC',$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(id) DO NOTHING`,
      [e.compensation_id,e.id,e.salary+e.attendance_allowance+e.fixed_allowance+e.meal_allowance,fixture.source_start,e.salary,e.attendance_allowance,e.fixed_allowance,e.meal_allowance,e.bpjs_health_base,e.bpjs_employment_base,e.deposit])
  }
  await client.query(`INSERT INTO public.payroll_runs(id,period_start,period_end,status,source_ref,workflow_step)
    VALUES($1,$2,$3,'paid','DEV PHASE4 SYNTHETIC SOURCE','validated') ON CONFLICT(id) DO NOTHING`,
    [fixture.source_run_id,fixture.source_start,fixture.source_end])
  for (const e of fixture.employees) {
    const gross = e.salary+e.attendance_allowance+e.fixed_allowance+e.meal_allowance
    const health = Math.round(e.bpjs_health_base*0.01)
    const employment = Math.round(e.bpjs_employment_base*0.02)
    const deductions = health+employment+e.deposit
    await client.query(`INSERT INTO public.payroll_employee_results(id,payroll_run_id,employee_id,company_id,base_salary,attendance_allowance,fixed_allowance,meal_allowance,monthly_gross,payable_days,standard_work_days,prorated_gross,gross_income,bpjs_health_amount,bpjs_employment_amount,deposit_amount,total_deduction,net_pay,source_employee_no)
      SELECT $1,$2,e.id,e.company_id,$3,$4,$5,$6,$7,$8,26,$9,$9,$10,$11,$12,$13,$14,e.employee_no FROM public.employees e WHERE e.id=$15 ON CONFLICT(id) DO NOTHING`,
      [e.result_id,fixture.source_run_id,e.salary,e.attendance_allowance,e.fixed_allowance,e.meal_allowance,gross,e.payable_days,Math.round(gross*e.payable_days/26),health,employment,e.deposit,deductions,Math.round(gross*e.payable_days/26)-deductions,e.id])
  }
  await client.query(`INSERT INTO public.attendance_periods(id,company_id,code,start_date,end_date,status)
    VALUES($1,$2,'DEV-P4-2026-10',$3,$4,'open') ON CONFLICT(id) DO NOTHING`,
    [fixture.target_period_id,fixture.company_id,fixture.target_start,fixture.target_end])
  const period = await client.query('SELECT id FROM public.attendance_periods WHERE company_id=$1 AND start_date=$2 AND end_date=$3', [fixture.company_id,fixture.target_start,fixture.target_end])
  if (period.rowCount !== 1 || period.rows[0].id !== fixture.target_period_id) throw new Error('FIXTURE_CONFLICT')
  await client.query(`INSERT INTO public.employee_deposit_balance_snapshots(id,employee_id,as_of_date,amount_per_period,effective_periods,balance,source_name,source_checksum,note)
    VALUES($1,$2,$3,125000,1,125000,'DEV PHASE4 SYNTHETIC','DEV-P4-001','Synthetic balance for recalculation parity') ON CONFLICT(id) DO NOTHING`,
    [fixture.deposit_snapshot_id,fixture.employees[0].id,fixture.deposit_snapshot_date])
  const pinState = await client.query('SELECT singleton FROM public.payroll_access_control')
  if (pinState.rowCount === 0) {
    const pin = String(randomInt(0, 1000000)).padStart(6, '0')
    await writeFile(pinPath, `LOCAL DEV PAYROLL PIN ONLY\n${pin}\n`, { flag: 'wx', mode: 0o600 })
    createdPinFile = true
    if (process.platform === 'win32') {
      const identity = execFileSync('whoami', [], { encoding: 'utf8' }).trim()
      execFileSync('icacls', [pinPath, '/inheritance:r', '/grant:r', identity + ':F'], { stdio: 'ignore' })
    }
    await client.query("INSERT INTO public.payroll_access_control(singleton,pin_hash) VALUES(true,extensions.crypt($1,extensions.gen_salt('bf',12)))", [pin])
  }
  await client.query('COMMIT')
  console.log('Phase 4 synthetic fixture ready in armada_ass_dev. Private PIN file:', pinPath)
} catch (error) {
  await client.query('ROLLBACK').catch(() => {})
  if (createdPinFile) await unlink(pinPath).catch(() => {})
  console.error('Phase 4 seed stopped:', error.message)
  process.exitCode = 1
} finally { await client.end() }
