import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import pg from 'pg'
import dotenv from 'dotenv'
import { backendRoot, fixturePath, validateTarget, validateFixture } from './seed-dev.mjs'
import { pool } from '../src/database/pool.js'

dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
validateTarget({ nodeEnv: process.env.NODE_ENV, host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: 'postgres' })
assert.equal(process.env.DB_USER,'armada_app_dev')
assert.ok(!process.env.DATABASE_URL && process.argv.length === 2)
const fixture = JSON.parse(await readFile(fixturePath,'utf8')); validateFixture(fixture)
const password = process.env.DEV_SEED_ADMIN_PASSWORD ?? (await readFile(join(backendRoot,'database/private/admin-password.txt'),'utf8')).trim()
const admin = new pg.Client({ host: 'localhost', port: 5432, database: 'armada_ass_dev', user: 'postgres', password, connectionTimeoutMillis: 5000 })
let runtime
try {
  await admin.connect()
  const identity = (await admin.query('SELECT current_database() db,current_user usr,host(inet_server_addr()) host')).rows[0]
  assert.deepEqual([identity.db,identity.usr],['armada_ass_dev','postgres'])
  assert.ok(['127.0.0.1','::1'].includes(identity.host))
  const rows = await admin.query(`SELECT so.id order_id, ti.id target_id FROM public.fleet_service_orders so
    JOIN public.fleet_units u ON u.id=so.unit_id CROSS JOIN public.kpi_cycle_target_items ti
    JOIN public.kpi_cycle_reviews cr ON cr.id=ti.cycle_review_id JOIN public.employees e ON e.id=cr.employee_id
    WHERE u.plate_number LIKE 'DEV %' AND e.employee_no LIKE 'DEV-%' LIMIT 1`)
  assert.equal(rows.rowCount,1,'Synthetic Fleet and KPI evidence fixtures required')
  runtime = await pool.connect()
  await runtime.query('BEGIN')
  await runtime.query("SELECT set_config('app.user_id',$1,true)",[fixture.logins.find(x=>x.username==='dev.hcga').user_id])
  const id = (await runtime.query('SELECT public.record_service_kpi_evidence($1::uuid,$2::uuid) id',[rows.rows[0].order_id,rows.rows[0].target_id])).rows[0].id
  const evidence = (await runtime.query('SELECT public.get_kpi_evidence_entries($1::uuid) result',[rows.rows[0].target_id])).rows[0].result
  assert.ok(evidence.entries.some(row => row.id === id && row.status === 'Ya'))
  await runtime.query('ROLLBACK')
  console.log('Fleet KPI DEV regression: service evidence stored as Ya; transaction rolled back.')
} catch (error) {
  await runtime?.query('ROLLBACK').catch(() => {})
  console.error('Fleet KPI DEV regression failed:',error.message)
  process.exitCode = 1
} finally { runtime?.release(); await admin.end().catch(() => {}); await pool.end() }
