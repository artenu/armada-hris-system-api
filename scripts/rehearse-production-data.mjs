// Import an archived Supabase snapshot into an isolated, disposable PostgreSQL 17
// cluster. Never accepts a production/staging database or their data directory.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcrypt'
import pg from 'pg'
import { baselineHashes, ledgerMatches, productionMigrations } from './production-migrations.mjs'
import { archiveRowCounts, archiveTables, cents, fileValues, objectKey, parseCsv } from './production-data-lib.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const privateRoot = await realpath(join(root, 'database/private'))
const args = process.argv.slice(2)
const allowed = new Set(['--phase', '--backup', '--schema-dump', '--schema-sha256', '--host',
  '--port', '--cluster-id', '--data-dir', '--storage-root', '--report', '--database'])
const options = new Map()
let apply = false
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (arg === '--apply') { if (apply) throw new Error('Duplicate --apply'); apply = true; continue }
  if (!allowed.has(arg) || options.has(arg) || !args[i + 1] || args[i + 1].startsWith('--')) {
    throw new Error(`Invalid option ${arg}`)
  }
  options.set(arg, args[++i])
}
const value = name => options.get(name)
const phase = value('--phase') ?? 'inspect'
if (!['inspect', 'import', 'reconcile'].includes(phase)) throw new Error('Invalid --phase')
if (phase === 'import' && !apply) throw new Error('--apply required for import')
if (phase !== 'import' && apply) throw new Error('--apply is only valid for import')
const backup = resolve(value('--backup') ?? '')
if (!isAbsolute(backup) || backup === resolve('.')) throw new Error('Explicit --backup required')

function inside(parent, child) {
  const part = relative(parent, child)
  return part && part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part)
}
async function hashFile(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
async function run(bin, cmdArgs, logPath) {
  const started = Date.now()
  const result = await new Promise((resolvePromise, reject) => {
    const child = spawn(bin, cmdArgs, { stdio: ['ignore', 'ignore', 'pipe'], env: process.env })
    let errors = ''
    child.stderr.on('data', chunk => { errors += chunk.toString().slice(0, 3000) })
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolvePromise({ seconds: (Date.now() - started) / 1000, errors })
      : reject(new Error(`${basename(bin)} failed (${code}): ${errors.slice(0, 500)}`)))
  })
  if (logPath) await writeFile(logPath, JSON.stringify({ command: basename(bin), seconds: result.seconds,
    stderr: result.errors.slice(0, 1000) }))
  return result.seconds
}

const archivePaths = {
  'database/public_full.backup': 'database/public_full.backup',
  'auth/auth_full.backup': 'auth/auth_full.backup',
  'storage/storage_metadata.backup': 'storage/storage_metadata.backup',
  'migration-history/supabase_migrations.backup': 'migration-history/supabase_migrations.backup'
}
const csvRows = parseCsv(await readFile(join(backup, 'backup_checksums.csv'), 'utf8'))
if (csvRows.length !== 4) throw new Error('Expected four archive checksums')
const archiveHashes = {}
for (const [key, path] of Object.entries(archivePaths)) {
  const row = csvRows.find(item => item.Path?.replaceAll('\\', '/').endsWith(key))
  if (!row || row.Algorithm !== 'SHA256') throw new Error(`Missing checksum for ${key}`)
  const actual = await hashFile(join(backup, path))
  if (actual.toUpperCase() !== row.Hash.toUpperCase()) throw new Error(`Archive checksum mismatch: ${key}`)
  archiveHashes[key] = actual
}
const expectedCounts = parseCsv(await readFile(join(backup, 'database/source_table_counts.csv'), 'utf8'))
if (expectedCounts.length !== 172 || expectedCounts.some(row => !/^[a-z0-9_]+$/.test(row.table_name)
  || !/^\d+$/.test(row.row_count))) throw new Error('Invalid public table count manifest')
const archiveCounts = await archiveRowCounts(join(backup, 'database/public_full.backup'), 'public')
if (archiveCounts.size !== expectedCounts.length || expectedCounts.some(row =>
  archiveCounts.get(row.table_name) !== Number(row.row_count))) {
  throw new Error('Public table count manifest differs from checksummed archive')
}
const authRows = parseCsv(await readFile(join(backup, 'auth/auth_users_migration.csv'), 'utf8'))
const authColumns = ['id', 'email', 'encrypted_password', 'email_confirmed_at', 'phone',
  'phone_confirmed_at', 'last_sign_in_at', 'raw_app_meta_data', 'raw_user_meta_data',
  'created_at', 'updated_at', 'banned_until', 'deleted_at', 'is_anonymous']
if (authRows.length === 0 || authRows.some(row => authColumns.some(column => !(column in row)))) {
  throw new Error('Invalid auth export')
}
const authDump = archiveTables(join(backup, 'auth/auth_full.backup'), 'auth', ['users']).get('users')
const dumpedAuth = new Map(authDump.map(row => [row.id, row]))
if (dumpedAuth.size !== authRows.length || new Set(authRows.map(row => row.id)).size !== authRows.length) {
  throw new Error('Auth export identity count mismatch')
}
for (const row of authRows) {
  if (!/^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(row.encrypted_password)
    || !dumpedAuth.has(row.id)
    || dumpedAuth.get(row.id).email !== row.email
    || dumpedAuth.get(row.id).encrypted_password !== row.encrypted_password) {
    throw new Error('Auth CSV differs from checksummed auth archive or contains an unsupported hash')
  }
  bcrypt.getRounds(row.encrypted_password)
}
const inventory = JSON.parse(await readFile(join(root, 'database/private/phase5-backup-inventory.json'), 'utf8'))
if (inventory.summary.checksum_mismatches || inventory.summary.missing_count
  || inventory.summary.md5_mismatches || inventory.entries.length !== 162) {
  throw new Error('Phase 5 storage inventory failed')
}
const objectSource = await realpath(join(backup, 'storage/objects'))
for (const entry of inventory.entries) {
  const path = resolve(objectSource, entry.key)
  if (!inside(objectSource, path) || !entry.present || !/^[a-f0-9]{64}$/i.test(entry.sha256)) {
    throw new Error('Invalid storage manifest entry')
  }
  if (!inside(objectSource, await realpath(path))) throw new Error('Storage source escapes backup root')
}
if (phase === 'inspect') {
  console.log(JSON.stringify({ archives_checked: 4, public_tables: expectedCounts.length,
    public_rows: expectedCounts.reduce((sum, row) => sum + Number(row.row_count), 0),
    auth_users: authRows.length, auth_csv_matches_dump: true, historical_objects: inventory.entries.length,
    historical_bytes: inventory.entries.reduce((sum, entry) => sum + entry.size, 0),
    consistent_point_in_time: false, reason: 'separate public/auth/storage export times and no shared snapshot marker' }))
  process.exit(0)
}

const host = value('--host'), port = Number(value('--port')), clusterId = value('--cluster-id')
if (host !== '127.0.0.1' || !Number.isInteger(port) || port < 55443 || port > 65535
  || !/^\d+$/.test(clusterId ?? '') || !value('--data-dir')) {
  throw new Error('Explicit isolated loopback cluster, port >= 55443, ID and --data-dir required')
}
const dataDir = await realpath(value('--data-dir'))
if (!inside(privateRoot, dataDir)) throw new Error('Cluster data directory must be under database/private')
const storageRoot = resolve(value('--storage-root') ?? '')
if (!value('--storage-root') || !inside(privateRoot, storageRoot) || inside(objectSource, storageRoot)) {
  throw new Error('Isolated --storage-root under database/private required')
}
const reportPath = resolve(value('--report') ?? join(privateRoot, 'production-data-rehearsal-report.json'))
if (!inside(privateRoot, reportPath)) throw new Error('Report must stay under database/private')
const reportDirectory = await realpath(dirname(reportPath))
if (reportDirectory !== privateRoot && !inside(privateRoot, reportDirectory)) {
  throw new Error('Report directory escapes private root')
}
const existingReport = await realpath(reportPath).catch(error => {
  if (error.code === 'ENOENT') return null
  throw error
})
if (existingReport && !inside(privateRoot, existingReport)) throw new Error('Report file escapes private root')
const database = value('--database') ?? 'armada_ass_data_rehearsal'
if (database !== 'armada_ass_data_rehearsal'
  && !(phase === 'reconcile' && database === 'armada_ass_data_restore')) {
  throw new Error('Only isolated rehearsal and restore databases are allowed')
}
const config = { host, port, user: 'postgres', password: process.env.PGPASSWORD,
  connectionTimeoutMillis: 5000, application_name: 'ass_data_rehearsal' }
async function connect(name) {
  const client = new pg.Client({ ...config, database: name })
  await client.connect()
  try {
    const { rows: [identity] } = await client.query(`SELECT current_database() AS db, current_user AS role,
      host(inet_server_addr()) AS address, inet_server_port() AS port,
      (pg_control_system()).system_identifier::text AS cluster_id,
      current_setting('data_directory') AS data_dir`)
    const actualDir = await realpath(identity.data_dir)
    if (identity.db !== name || identity.role !== 'postgres' || identity.address !== host
      || identity.port !== port || identity.cluster_id !== clusterId
      || actualDir.toLowerCase() !== dataDir.toLowerCase()) throw new Error('Isolated cluster identity mismatch')
    return client
  } catch (error) { await client.end(); throw error }
}

async function targetCounts(db) {
  const sql = expectedCounts.map(row => `SELECT '${row.table_name}' AS table_name, count(*)::int AS row_count
    FROM public."${row.table_name}"`).join(' UNION ALL ')
  const { rows } = await db.query(sql)
  return new Map(rows.map(row => [row.table_name, Number(row.row_count)]))
}
function countDiff(actual) {
  return expectedCounts.filter(row => actual.get(row.table_name) !== Number(row.row_count))
}

const startedAt = Date.now()
if (phase === 'import') {
  const schemaDump = value('--schema-dump') && resolve(value('--schema-dump'))
  const expectedSchemaHash = value('--schema-sha256')?.toLowerCase()
  if (!schemaDump || !/^[a-f0-9]{64}$/.test(expectedSchemaHash ?? '')
    || await hashFile(schemaDump) !== expectedSchemaHash
    || !inside(privateRoot, await realpath(schemaDump))) throw new Error('Pinned private schema dump required')
  const maintenance = await connect('postgres')
  try {
    await maintenance.query(await readFile(join(root, 'database/baseline/000_cluster_roles.sql'), 'utf8'))
    await maintenance.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='armada_app_prod') THEN
        CREATE ROLE armada_app_prod LOGIN INHERIT NOSUPERUSER NOCREATEDB
          NOCREATEROLE NOREPLICATION NOBYPASSRLS;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='armada_app_prod'
        AND rolcanlogin AND rolinherit AND NOT rolsuper AND NOT rolcreatedb
        AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls) THEN
        RAISE EXCEPTION 'Unsafe rehearsal runtime role';
      END IF;
    END $$`)
    const { rows } = await maintenance.query('SELECT 1 FROM pg_database WHERE datname=$1', [database])
    if (!rows.length) await maintenance.query('CREATE DATABASE armada_ass_data_rehearsal OWNER postgres TEMPLATE template0')
  } finally { await maintenance.end() }
}
const db = await connect(database)
try {
  if (phase === 'import') {
    const { rows: [schema] } = await db.query("SELECT to_regclass('public.ass_migration_history') AS name")
    if (!schema.name) {
      const { rows: [existing] } = await db.query(`SELECT count(*)::int AS n FROM pg_class c
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('auth','public') AND c.relkind='r'`)
      if (existing.n > 1) throw new Error('Untracked nonempty schema refused')
      const seconds = await run(process.env.PG_RESTORE_BIN || 'pg_restore',
        ['--single-transaction', '--exit-on-error', '--no-owner', '-h', host, '-p', String(port),
          '-U', 'postgres', '-d', database, value('--schema-dump')], `${reportPath}.schema-restore.log`)
      console.log(JSON.stringify({ step: 'schema_restore', seconds }))
    }
    await db.query('REVOKE ALL ON DATABASE armada_ass_data_rehearsal FROM PUBLIC')
    await db.query('GRANT CONNECT ON DATABASE armada_ass_data_rehearsal TO armada_app_prod')
    await db.query('GRANT authenticated TO armada_app_prod')
    await db.query('GRANT USAGE ON SCHEMA public, auth, app_context, extensions TO armada_app_prod')
  }
  const baseline = baselineHashes(await readFile(join(root, 'database/baseline/000_full_schema.sql'), 'utf8'))
  const { rows: [marker] } = await db.query('SELECT baseline_sha256 FROM public.ass_database_bootstrap WHERE singleton=true')
  if (!baseline.accepted.includes(marker?.baseline_sha256)) throw new Error('Schema baseline marker mismatch')
  const history = (await db.query('SELECT filename,source_sha256,execution_sha256 FROM public.ass_migration_history')).rows
  const migrations = await productionMigrations()
  const historyMap = new Map(history.map(row => [row.filename, row]))
  // The pinned rehearsal schema carries 001-033; later repository migrations are not part of it.
  if (historyMap.size < 33 || migrations.slice(0, historyMap.size).some(file => !ledgerMatches(file, historyMap.get(file.filename)))) {
    throw new Error('Schema migration ledger differs from 001-033')
  }

  if (phase === 'import') {
    let counts = await targetCounts(db)
    const differences = countDiff(counts)
    if (differences.length) {
      if ([...counts.values()].some(count => count !== 0)) throw new Error('Partially populated public schema refused')
      const seconds = await run(process.env.PG_RESTORE_BIN || 'pg_restore',
        ['--data-only', '--schema=public', '--single-transaction', '--exit-on-error',
          '--disable-triggers', '--no-owner', '-h', host, '-p', String(port), '-U', 'postgres',
          '-d', database, join(backup, 'database/public_full.backup')],
        `${reportPath}.public-restore.log`)
      console.log(JSON.stringify({ step: 'public_import', seconds }))
      counts = await targetCounts(db)
    }
    if (countDiff(counts).length) throw new Error('Public table row-count reconciliation failed')

    const { rows: [authCount] } = await db.query('SELECT count(*)::int AS n FROM auth.users')
    if (authCount.n === 0) {
      await db.query('BEGIN')
      try {
        for (const row of authRows) {
          const fields = authColumns.map(column => row[column] === '' ? null
            : column === 'is_anonymous' ? row[column] === 'true' : row[column])
          await db.query(`INSERT INTO auth.users (${authColumns.join(',')})
            VALUES (${authColumns.map((_, index) => `$${index + 1}`).join(',')})`, fields)
        }
        await db.query('COMMIT')
        console.log(JSON.stringify({ step: 'auth_import', users: authRows.length }))
      } catch (error) { await db.query('ROLLBACK'); throw error }
    } else if (authCount.n !== authRows.length) throw new Error('Partial auth import refused')

    await mkdir(storageRoot, { recursive: true })
    if (!inside(privateRoot, await realpath(storageRoot))) throw new Error('Storage destination escapes private root')
    let copied = 0, verified = 0
    for (const entry of inventory.entries) {
      const source = resolve(objectSource, entry.key)
      const destination = resolve(storageRoot, entry.key)
      if (!inside(storageRoot, destination) || await hashFile(source) !== entry.sha256) {
        throw new Error('Source object path/hash mismatch')
      }
      await mkdir(resolve(destination, '..'), { recursive: true })
      if (!inside(storageRoot, await realpath(dirname(destination)))) {
        throw new Error('Storage destination parent escapes isolated root')
      }
      const existing = await lstat(destination).catch(error => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (existing) {
        if (!existing.isFile() || existing.isSymbolicLink()
          || await hashFile(destination) !== entry.sha256) {
          throw new Error('Conflicting destination object')
        }
        verified++
      } else {
        await copyFile(source, destination)
        if (await hashFile(destination) !== entry.sha256) throw new Error('Copied object hash mismatch')
        copied++
      }
    }
    console.log(JSON.stringify({ step: 'file_import', copied, verified, objects: inventory.entries.length }))
  }

  // Detailed reconciliation follows below. The report contains counts and
  // constraint names only; identities, password hashes, and paths stay private.
  const report = { database, cluster_id: clusterId, archive_sha256: archiveHashes,
    public_tables: expectedCounts.length, public_rows_expected: expectedCounts.reduce((sum, row) => sum + Number(row.row_count), 0) }
  const failures = []
  const counts = await targetCounts(db)
  report.public_count_mismatches = countDiff(counts).length
  if (report.public_count_mismatches) failures.push('PUBLIC_ROW_COUNTS')

  const { rows: targetAuth } = await db.query('SELECT id::text,email,encrypted_password FROM auth.users')
  const targetAuthMap = new Map(targetAuth.map(row => [row.id, row]))
  report.auth = { expected: authRows.length, actual: targetAuth.length, identity_hash_mismatches: 0,
    unsupported_hashes: 0, app_user_orphans: 0, role_orphans: 0, employee_links_missing: 0 }
  for (const source of authRows) {
    const target = targetAuthMap.get(source.id)
    if (!target || target.email !== source.email || target.encrypted_password !== source.encrypted_password) {
      report.auth.identity_hash_mismatches++
    }
    try { bcrypt.getRounds(source.encrypted_password) } catch { report.auth.unsupported_hashes++ }
  }
  const { rows: [authLinks] } = await db.query(`SELECT
    (SELECT count(*)::int FROM public.app_users a LEFT JOIN auth.users u ON u.id=a.user_id
      WHERE u.id IS NULL) AS app_user_orphans,
    (SELECT count(*)::int FROM public.user_roles r LEFT JOIN public.app_users a ON a.user_id=r.user_id
      WHERE a.user_id IS NULL) AS role_orphans,
    (SELECT count(*)::int FROM public.app_users a LEFT JOIN public.employees e ON e.id=a.employee_id
      WHERE a.employee_id IS NOT NULL AND e.id IS NULL) AS employee_links_missing,
    (SELECT count(*)::int FROM public.app_users WHERE mfa_required) AS mfa_required,
    (SELECT count(*)::int FROM public.app_users WHERE must_change_password) AS first_login_password_change,
    (SELECT count(*)::int FROM public.app_users WHERE status='invited') AS invited`)
  Object.assign(report.auth, authLinks)
  if (report.auth.expected !== report.auth.actual || report.auth.identity_hash_mismatches
    || report.auth.unsupported_hashes || report.auth.app_user_orphans || report.auth.role_orphans
    || report.auth.employee_links_missing) failures.push('AUTH_IDENTITIES')

  const selected = ['app_users', 'user_roles', 'employees', 'attendance_daily', 'service_requests',
    'payroll_runs', 'payroll_employee_results', 'employee_leave_balances', 'leave_ledger',
    'hcga_recruitment_candidates']
  const sourceTables = archiveTables(join(backup, 'database/public_full.backup'), 'public', selected)
  const keyColumn = { app_users: 'user_id' }
  report.business_key_mismatches = {}
  for (const table of selected) {
    const column = keyColumn[table] ?? 'id'
    const key = row => table === 'employee_leave_balances'
      ? `${row.employee_id}:${row.leave_year}` : String(row[column])
    const sourceKeys = new Set(sourceTables.get(table).map(key))
    const targetQuery = table === 'employee_leave_balances'
      ? 'SELECT employee_id::text,leave_year::text FROM public.employee_leave_balances'
      : `SELECT "${column}"::text FROM public."${table}"`
    const targetRows = (await db.query(targetQuery)).rows
    const targetKeys = new Set(targetRows.map(key))
    const missing = [...sourceKeys].filter(item => !targetKeys.has(item)).length
    const extra = [...targetKeys].filter(item => !sourceKeys.has(item)).length
    report.business_key_mismatches[table] = { missing, extra }
    if (missing || extra || sourceKeys.size !== sourceTables.get(table).length
      || targetKeys.size !== targetRows.length) failures.push(`BUSINESS_KEYS_${table}`)
  }

  const moneyFields = ['gross_income', 'pph21_amount', 'net_pay', 'total_deduction']
  const sourcePayroll = new Map()
  for (const row of sourceTables.get('payroll_employee_results')) {
    const sums = sourcePayroll.get(row.payroll_run_id) ?? Object.fromEntries(moneyFields.map(field => [field, 0n]))
    for (const field of moneyFields) sums[field] += cents(row[field])
    sourcePayroll.set(row.payroll_run_id, sums)
  }
  const { rows: targetPayroll } = await db.query(`SELECT payroll_run_id::text,
    sum(gross_income)::text AS gross_income,sum(pph21_amount)::text AS pph21_amount,
    sum(net_pay)::text AS net_pay,sum(total_deduction)::text AS total_deduction
    FROM public.payroll_employee_results GROUP BY payroll_run_id`)
  const targetPayrollMap = new Map(targetPayroll.map(row => [row.payroll_run_id, row]))
  report.payroll = { runs: sourcePayroll.size, results: sourceTables.get('payroll_employee_results').length,
    run_total_mismatches: 0 }
  for (const [id, sums] of sourcePayroll) {
    const target = targetPayrollMap.get(id)
    if (!target || moneyFields.some(field => sums[field] !== cents(target[field]))) {
      report.payroll.run_total_mismatches++
    }
  }
  report.payroll.run_total_mismatches += [...targetPayrollMap.keys()].filter(id => !sourcePayroll.has(id)).length
  if (report.payroll.run_total_mismatches) failures.push('PAYROLL_TOTALS')

  const balanceFields = ['opening_balance', 'earned', 'carried_forward', 'used', 'reserved']
  const sourceBalances = new Map(sourceTables.get('employee_leave_balances').map(row =>
    [`${row.employee_id}:${row.leave_year}`, balanceFields.map(field => cents(row[field]).toString())]))
  const { rows: targetBalances } = await db.query(`SELECT employee_id::text,leave_year,
    opening_balance::text,earned::text,carried_forward::text,used::text,reserved::text
    FROM public.employee_leave_balances`)
  const targetBalancesMap = new Map(targetBalances.map(row =>
    [`${row.employee_id}:${row.leave_year}`, balanceFields.map(field => cents(row[field]).toString())]))
  report.leave = { balance_rows: sourceBalances.size, balance_mismatches: 0 }
  for (const [key, source] of sourceBalances) {
    if (JSON.stringify(source) !== JSON.stringify(targetBalancesMap.get(key))) report.leave.balance_mismatches++
  }
  report.leave.balance_mismatches += [...targetBalancesMap.keys()].filter(key => !sourceBalances.has(key)).length
  const { rows: [leaveChecks] } = await db.query(`SELECT
    (SELECT count(*)::int FROM (SELECT request_id FROM public.leave_ledger
      WHERE transaction_type='used' AND request_id IS NOT NULL GROUP BY request_id HAVING count(*)>1) x)
      AS duplicate_used_requests,
    (SELECT count(*)::int FROM public.employee_leave_balances
      WHERE opening_balance+earned+carried_forward-used-reserved<0) AS negative_available,
    (SELECT count(*)::int FROM public.service_requests a JOIN public.service_requests b
      ON a.id<b.id AND a.requester_id=b.requester_id
      JOIN public.request_types ta ON ta.id=a.request_type_id AND ta.code='LEAVE'
      JOIN public.request_types tb ON tb.id=b.request_type_id AND tb.code='LEAVE'
      WHERE a.status IN ('submitted','in_review','approved')
        AND b.status IN ('submitted','in_review','approved')
        AND daterange((a.payload->>'start_date')::date,(a.payload->>'end_date')::date,'[]')
          && daterange((b.payload->>'start_date')::date,(b.payload->>'end_date')::date,'[]'))
      AS active_interval_overlaps,
    (SELECT count(*)::int FROM (SELECT employee_id,attendance_date FROM public.attendance_daily
      GROUP BY employee_id,attendance_date HAVING count(*)>1) x) AS duplicate_attendance_days`)
  Object.assign(report.leave, leaveChecks)
  if (report.leave.balance_mismatches || report.leave.duplicate_used_requests
    || report.leave.negative_available || report.leave.active_interval_overlaps) failures.push('LEAVE_INTEGRITY')
  if (report.leave.duplicate_attendance_days) failures.push('ATTENDANCE_DUPLICATES')

  const quote = value => `"${value.replaceAll('"', '""')}"`
  const { rows: foreignKeys } = await db.query(`SELECT c.conname, cn.nspname AS child_schema,
    ct.relname AS child_table, pn.nspname AS parent_schema, pt.relname AS parent_table,
    ARRAY(SELECT a.attname FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum,ord)
      JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum ORDER BY k.ord)::text[] AS child_columns,
    ARRAY(SELECT a.attname FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum,ord)
      JOIN pg_attribute a ON a.attrelid=c.confrelid AND a.attnum=k.attnum ORDER BY k.ord)::text[] AS parent_columns
    FROM pg_constraint c JOIN pg_class ct ON ct.oid=c.conrelid
    JOIN pg_namespace cn ON cn.oid=ct.relnamespace
    JOIN pg_class pt ON pt.oid=c.confrelid JOIN pg_namespace pn ON pn.oid=pt.relnamespace
    WHERE c.contype='f' AND cn.nspname IN ('public','auth')`)
  report.foreign_keys = { checked: foreignKeys.length, broken_constraints: [] }
  for (const fk of foreignKeys) {
    const child = `${quote(fk.child_schema)}.${quote(fk.child_table)}`
    const parent = `${quote(fk.parent_schema)}.${quote(fk.parent_table)}`
    const join = fk.child_columns.map((column, index) =>
      `c.${quote(column)}=p.${quote(fk.parent_columns[index])}`).join(' AND ')
    const present = fk.child_columns.map(column => `c.${quote(column)} IS NOT NULL`).join(' AND ')
    const { rows: [check] } = await db.query(`SELECT count(*)::int AS n FROM ${child} c
      WHERE ${present} AND NOT EXISTS (SELECT 1 FROM ${parent} p WHERE ${join})`)
    if (check.n) report.foreign_keys.broken_constraints.push({ constraint: fk.conname, count: check.n })
  }
  if (report.foreign_keys.broken_constraints.length) failures.push('FOREIGN_KEYS')

  const fileSpecs = {
    employees: { profile_photo_path: 'employee-photos' },
    employee_change_history: { old_data: 'employee-photos', new_data: 'employee-photos' },
    app_users: { avatar_path: 'employee-avatars' },
    announcements: { attachment_path: 'announcement-files' },
    payroll_accountability_attachments: { file_path: 'payroll-accountability-files' },
    training_materials: { file_path: 'training-materials' },
    dinas_reports: { documentation_photos: 'dinas-files' },
    fleet_asset_documents: { file_path: 'fleet-asset-docs' },
    office_vehicles: { photo_url: 'office-vehicle-photos', stnk_photo: 'office-vehicle-photos' },
    office_vehicle_usages: { fuel_purchase_photo: 'office-vehicle-photos',
      body_photos_start: 'office-vehicle-photos', body_photos_end: 'office-vehicle-photos',
      checklist_start: 'office-vehicle-photos', checklist_end: 'office-vehicle-photos' }
  }
  const targetRefs = []
  for (const [table, columns] of Object.entries(fileSpecs)) {
    const names = Object.keys(columns)
    const { rows } = await db.query(`SELECT ${names.map(quote).join(',')} FROM public.${quote(table)}`)
    for (const row of rows) for (const [column, bucket] of Object.entries(columns)) {
      for (const path of fileValues(row[column])) targetRefs.push(objectKey(bucket, path))
    }
  }
  const sourceReferenceReport = JSON.parse(await readFile(join(root,
    'database/private/phase5-business-reconciliation.json'), 'utf8'))
  const sourceRefs = sourceReferenceReport.references.map(row => row.key)
  const multiset = paths => {
    const counts = new Map()
    for (const path of paths) counts.set(path, (counts.get(path) ?? 0) + 1)
    return counts
  }
  const sourceRefCounts = multiset(sourceRefs), targetRefCounts = multiset(targetRefs)
  const referenceMismatches = new Set([...sourceRefCounts.keys(), ...targetRefCounts.keys()])
  for (const key of [...referenceMismatches]) {
    if (sourceRefCounts.get(key) === targetRefCounts.get(key)) referenceMismatches.delete(key)
  }
  const copiedObjects = new Set(inventory.entries.map(entry => entry.key))
  if (!inside(privateRoot, await realpath(storageRoot))) throw new Error('Storage root escapes private directory')
  report.files = { source_references: sourceRefs.length, target_references: targetRefs.length,
    source_target_reference_mismatches: referenceMismatches.size,
    missing_referenced_objects: [...targetRefCounts.keys()].filter(key => !copiedObjects.has(key)).length,
    unreferenced_objects: inventory.entries.filter(entry => !targetRefCounts.has(entry.key)).length,
    objects_checked: inventory.entries.length, missing_copies: 0, copy_hash_mismatches: 0 }
  for (const entry of inventory.entries) {
    const path = resolve(storageRoot, entry.key)
    const info = await lstat(path).catch(error => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!info?.isFile() || info.isSymbolicLink() || !inside(storageRoot, await realpath(path))) {
      report.files.missing_copies++
    }
    else if (info.size !== entry.size || await hashFile(path) !== entry.sha256) report.files.copy_hash_mismatches++
  }
  if (report.files.source_target_reference_mismatches || report.files.missing_referenced_objects
    || report.files.missing_copies || report.files.copy_hash_mismatches) failures.push('ATTACHMENTS')

  report.snapshot = { consistent_point_in_time: false,
    reason: 'public, auth and storage archives were exported at different times without one snapshot identifier',
    historical_only: true }
  report.failures = failures
  report.duration_seconds = Number(((Date.now() - startedAt) / 1000).toFixed(2))
  await writeFile(reportPath, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ phase, database, duration_seconds: report.duration_seconds,
    public_tables: report.public_tables, public_rows: report.public_rows_expected,
    public_count_mismatches: report.public_count_mismatches, auth: report.auth,
    business_key_mismatches: Object.values(report.business_key_mismatches).filter(item => item.missing || item.extra).length,
    payroll: report.payroll, leave: report.leave, foreign_keys: report.foreign_keys,
    files: report.files, consistent_point_in_time: false, failures }))
  if (failures.length) process.exitCode = 1
} finally { await db.end() }
