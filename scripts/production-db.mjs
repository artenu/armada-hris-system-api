import pg from 'pg'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { baselineHashes, canonicalText, ledgerMatches, productionMigrations } from './production-migrations.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
const options = new Set(['--phase', '--host', '--port', '--cluster-id', '--database', '--user'])
const seen = new Set()
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (seen.has(arg) || (arg !== '--execute' && !options.has(arg))) throw new Error(`Duplicate or unknown option: ${arg}`)
  seen.add(arg)
  if (arg !== '--execute') {
    if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`Missing value for ${arg}`)
    i++
  }
}
const option = name => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] }
const phase = option('--phase') ?? 'plan'
const host = option('--host')
const port = Number(option('--port'))
const clusterId = option('--cluster-id')
const execute = args.includes('--execute')
const target = option('--database')

if (!['plan', 'bootstrap', 'migrate', 'verify'].includes(phase)) throw new Error('Invalid --phase')
if (phase !== 'plan' && (host !== '127.0.0.1' || !Number.isInteger(port) || port < 1 || port > 65535
  || !/^\d+$/.test(clusterId ?? '') || target !== 'armada_ass_prod' || option('--user') !== 'postgres')) {
  throw new Error('Explicit --host 127.0.0.1 --port --cluster-id --database armada_ass_prod --user postgres required')
}
if (['bootstrap', 'migrate'].includes(phase) && !execute) throw new Error('--execute required for writes')

const migrations = await productionMigrations()
const baselineSql = await readFile(`${root}database/baseline/000_full_schema.sql`, 'utf8')
const baseline = baselineHashes(baselineSql)
if (phase === 'plan') {
  console.log(JSON.stringify({ target: 'armada_ass_prod', runtimeRole: 'armada_app_prod',
    migrations: migrations.map(({ filename, sourceHash }) => ({ filename, sourceHash })) }, null, 2))
  process.exit(0)
}

const config = { host, port, user: 'postgres', password: process.env.PGPASSWORD,
  connectionTimeoutMillis: 5000, application_name: 'ass_production_migration' }
async function connect(database) {
  const client = new pg.Client({ ...config, database })
  await client.connect()
  try {
    const { rows: [identity] } = await client.query(`SELECT current_database() AS db, current_user AS role,
      host(inet_server_addr()) AS address, inet_server_port() AS port,
      (pg_control_system()).system_identifier::text AS cluster_id`)
    if (identity.db !== database || identity.role !== 'postgres' || identity.address !== host
      || identity.port !== port || identity.cluster_id !== clusterId) throw new Error('Database or cluster identity mismatch')
    return client
  } catch (error) { await client.end(); throw error }
}

// The baseline is executed from its canonical (LF) text so the result never depends on checkout line endings.
async function runPsql(sqlText) {
  const bin = process.env.PSQL_BIN || 'psql'
  await new Promise((resolve, reject) => {
    const child = spawn(bin, ['-X', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-h', host,
      '-p', String(port), '-U', 'postgres', '-d', target, '-f', '-'],
    { stdio: ['pipe', 'inherit', 'inherit'], env: process.env })
    child.stdin.end(sqlText)
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`psql failed with exit ${code}`)))
  })
}

async function bootstrap() {
  const admin = await connect('postgres')
  try {
    const { rows } = await admin.query('SELECT oid FROM pg_database WHERE datname=$1', [target])
    if (rows.length) {
      const existing = await connect(target)
      try { await assertBootstrap(existing) }
      finally { await existing.end() }
      console.log('Production schema already bootstrapped; no changes made')
      return
    }
    await admin.query(await readFile(`${root}database/baseline/000_cluster_roles.sql`, 'utf8'))
    await admin.query('CREATE DATABASE armada_ass_prod OWNER postgres TEMPLATE template0')
  } finally { await admin.end() }
  const db = await connect(target)
  await db.end()
  await runPsql(canonicalText(baselineSql))
  const runtime = await connect(target)
  try {
    await runtime.query(await readFile(`${root}database/bootstrap/002_production_runtime_role.sql`, 'utf8'))
    await runtime.query(`CREATE TABLE public.ass_database_bootstrap (
      singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
      baseline_sha256 text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())`)
    await runtime.query('REVOKE ALL ON public.ass_database_bootstrap FROM PUBLIC')
    await runtime.query('INSERT INTO public.ass_database_bootstrap(baseline_sha256) VALUES($1)', [baseline.recorded])
  }
  finally { await runtime.end() }
  console.log('Production schema bootstrapped; runtime password must be set interactively before application use')
}

async function history(client) {
  const { rows } = await client.query("SELECT to_regclass('public.ass_migration_history') AS name")
  if (!rows[0].name) return []
  return (await client.query('SELECT filename, source_sha256, execution_sha256 FROM public.ass_migration_history ORDER BY filename')).rows
}

async function assertBootstrap(client) {
  const { rows: [table] } = await client.query("SELECT to_regclass('public.ass_database_bootstrap') AS name")
  if (!table.name) throw new Error('Production bootstrap marker missing; untracked database refused')
  const { rows: [marker] } = await client.query('SELECT baseline_sha256 FROM public.ass_database_bootstrap WHERE singleton=true')
  if (!baseline.accepted.includes(marker?.baseline_sha256)) throw new Error('Production baseline checksum mismatch')
}

async function migrate() {
  const client = await connect(target)
  try {
    await assertBootstrap(client)
    const { rows: [baseline] } = await client.query("SELECT to_regclass('auth.users') IS NOT NULL AS ready")
    if (!baseline.ready) throw new Error('Baseline missing; bootstrap first')
    const { rows: [role] } = await client.query("SELECT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls AS safe FROM pg_roles WHERE rolname='armada_app_prod'")
    if (!role?.safe) throw new Error('Restricted production runtime role missing')
    await client.query(`CREATE TABLE IF NOT EXISTS public.ass_migration_history (
      filename text PRIMARY KEY, source_sha256 text NOT NULL, execution_sha256 text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now())`)
    await client.query('REVOKE ALL ON public.ass_migration_history FROM PUBLIC')
    const existing = new Map((await history(client)).map(row => [row.filename, row]))
    for (const migration of migrations) {
      const applied = existing.get(migration.filename)
      if (applied) {
        if (!ledgerMatches(migration, applied)) {
          throw new Error(`${migration.filename}: applied checksum differs from source`)
        }
        console.log(`SKIP ${migration.filename}`)
        continue
      }
      await client.query('BEGIN')
      try {
        await client.query(migration.sql)
        await client.query(`INSERT INTO public.ass_migration_history(filename,source_sha256,execution_sha256)
          VALUES($1,$2,$3)`, [migration.filename, migration.sourceHash, migration.executionHash])
        await client.query('COMMIT')
        console.log(`APPLY ${migration.filename}`)
      } catch (error) {
        await client.query('ROLLBACK')
        throw new Error(`${migration.filename}: ${error.message}`, { cause: error })
      }
    }
  } finally { await client.end() }
}

async function verify() {
  const client = await connect(target)
  try {
    await assertBootstrap(client)
    const applied = new Map((await history(client)).map(row => [row.filename, row]))
    const mismatched = migrations.filter(m => !ledgerMatches(m, applied.get(m.filename))).map(m => m.filename)
    const { rows: [rights] } = await client.query(`SELECT
      pg_has_role('armada_app_prod','authenticated','MEMBER') AS authenticated,
      (SELECT NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
        AND NOT rolbypassrls FROM pg_roles WHERE rolname='authenticated') AS authenticated_restricted,
      NOT EXISTS (SELECT 1 FROM pg_auth_members m
        JOIN pg_roles member ON member.oid=m.member
        JOIN pg_roles parent ON parent.oid=m.roleid
        WHERE member.rolname='armada_app_prod' AND parent.rolname<>'authenticated') AS isolated_membership,
      has_schema_privilege('armada_app_prod','public','USAGE') AS schema_usage,
      has_database_privilege('armada_app_prod','armada_ass_prod','CONNECT') AS connect,
      has_function_privilege('armada_app_prod','public.ops_requests(text,boolean,uuid)','EXECUTE') AS operations,
      (SELECT NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls
       FROM pg_roles WHERE rolname='armada_app_prod') AS restricted,
      to_regclass('public.service_requests_active_requester_idx') IS NOT NULL AS migration_033,
      to_regclass('public.ass_migration_history') IS NOT NULL AS history`)
    console.log(JSON.stringify({ applied: applied.size, expected: migrations.length, mismatched, rights }))
    if (mismatched.length || applied.size !== migrations.length || Object.values(rights).some(value => value !== true)) {
      throw new Error('Production migration verification failed')
    }
  } finally { await client.end() }
}

if (phase === 'bootstrap') await bootstrap()
if (phase === 'migrate') await migrate()
if (phase === 'verify') await verify()
