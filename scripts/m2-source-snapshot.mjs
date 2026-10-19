// M2 Phase A: transaction-consistent, read-only snapshot of the legacy Supabase
// database. One REPEATABLE READ READ ONLY transaction exports a snapshot; the
// inventory, exact row counts, storage object list and pg_dump all read that same
// snapshot. The dump streams through SHA-256 straight into gpg (AES-256), so no
// plaintext dump touches disk. Output files are written once and made read-only.
//
// Credentials come only from libpq environment (PGHOST, PGPORT, PGUSER, PGDATABASE,
// PGPASSFILE or PGSERVICE/PGSERVICEFILE, PGSSLMODE). They are never arguments or logged.
// Source mode accepts only the given project's direct host or session pooler:
//   db.<ref>.supabase.co:5432 user postgres | *.pooler.supabase.com:5432 user postgres.<ref>
// --rehearse-isolated <m2 db> exercises the same path against the isolated cluster.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import pg from 'pg'
import { digestFile, isolatedCluster, parseArgs, pgBin, qualified, workRoot } from './m2-lib.mjs'

const args = parseArgs(process.argv.slice(2), ['--work-root', '--project-ref', '--passphrase-file', '--write-freeze',
  '--rehearse-isolated', '--port', '--cluster-id'])
const root = await workRoot(args.value('--work-root'))
const ref = args.value('--project-ref') ?? ''
if (!/^[a-z0-9]{20}$/.test(ref)) throw new Error('--project-ref <20-character Supabase project ref> required')
const freeze = args.value('--write-freeze')
if (!['confirmed', 'not-confirmed'].includes(freeze)) throw new Error('--write-freeze confirmed|not-confirmed required')
const passphrase = args.value('--passphrase-file')
if (!passphrase || !(await stat(passphrase).catch(() => null))?.isFile()) throw new Error('--passphrase-file required')
const SCHEMAS = ['public', 'auth', 'storage', 'supabase_migrations']

let config, dumpEnv, mode
const rehearsal = args.value('--rehearse-isolated')
if (rehearsal) {
  const cluster = await isolatedCluster(root, { port: args.value('--port'), clusterId: args.value('--cluster-id') })
  await (await cluster.connect(rehearsal, { readOnly: true })).end()
  config = { host: '127.0.0.1', port: cluster.port, user: 'postgres', database: rehearsal, password: cluster.env.PGPASSWORD }
  dumpEnv = { ...cluster.env, PGDATABASE: rehearsal }
  mode = 'rehearsal-isolated'
} else {
  const host = (process.env.PGHOST ?? '').toLowerCase(), user = process.env.PGUSER ?? ''
  const port = Number(process.env.PGPORT ?? 5432)
  const direct = host === `db.${ref}.supabase.co` && user === 'postgres'
  const pooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host) && user === `postgres.${ref}`
  if (!(direct || pooler) || port !== 5432) {
    throw new Error('PGHOST/PGUSER must be this project\'s direct host or session pooler (port 5432); transaction pooling cannot share snapshots')
  }
  if (!['require', 'verify-ca', 'verify-full'].includes(process.env.PGSSLMODE ?? '')) throw new Error('PGSSLMODE=require|verify-full required')
  if (process.env.PGPASSWORD) throw new Error('Use PGPASSFILE or a service file, not PGPASSWORD')
  const ca = process.env.PGSSLROOTCERT ? await readFile(process.env.PGSSLROOTCERT, 'utf8') : undefined
  if (process.env.PGSSLMODE !== 'require' && !ca) throw new Error('PGSSLROOTCERT (Supabase CA) required for certificate verification')
  config = { host, port, user, database: process.env.PGDATABASE ?? 'postgres',
    ssl: { rejectUnauthorized: process.env.PGSSLMODE !== 'require', ca } }
  dumpEnv = { ...process.env }
  mode = 'supabase'
}
// Every session this tool opens is read-only at the server. The Supabase pooler
// (Supavisor) drops startup options, so the inspection session also sets it
// explicitly below; pg_dump always runs in its own READ ONLY transaction.
dumpEnv.PGOPTIONS = `${dumpEnv.PGOPTIONS ?? ''} -c default_transaction_read_only=on`.trim()

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const outDir = join(root, 'source', `${mode === 'supabase' ? ref : `rehearsal-${rehearsal}`}-${stamp}`)
if (await stat(outDir).catch(() => null)) throw new Error('Snapshot directory exists; never overwritten')
await mkdir(outDir, { recursive: true })
const files = []
async function writeOnce(name, data) {
  const path = join(outDir, name)
  await writeFile(path, typeof data === 'string' ? data : JSON.stringify(data, null, 2), { flag: 'wx' })
  files.push(path)
}

const client = new pg.Client({ ...config, application_name: 'ass_m2_snapshot', connectionTimeoutMillis: 15000,
  options: '-c default_transaction_read_only=on' })
await client.connect()
await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY')
const optional = async (sql, params) => {
  await client.query('SAVEPOINT m2_optional')
  try {
    const result = await client.query(sql, params)
    await client.query('RELEASE SAVEPOINT m2_optional')
    return result.rows
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT m2_optional')
    return { unavailable: error.code ?? error.message.slice(0, 80) }
  }
}
const manifest = { tool: 'm2-source-snapshot', mode, project_ref: ref, write_freeze: freeze, started_at: new Date().toISOString() }
let dumpResult
try {
  const { rows: [server] } = await client.query(`SELECT current_database() AS database, current_user AS role,
    current_setting('server_version') AS version, current_setting('server_version_num')::int AS version_num,
    current_setting('default_transaction_read_only') AS read_only, host(inet_server_addr()) AS address`)
  if (server.read_only !== 'on') throw new Error('Session is not read-only')
  if (server.version_num >= 180000) throw new Error('Source is newer than the pg_dump 17 toolchain; use matching tools')
  manifest.server = server

  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const { rows: [snap] } = await client.query(`SELECT pg_export_snapshot() AS id, now() AS snapshot_time,
    clock_timestamp() AS exported_at, pg_current_snapshot()::text AS xid_snapshot`)
  manifest.snapshot = { id: snap.id, snapshot_time: snap.snapshot_time, exported_at: snap.exported_at,
    xid_snapshot: snap.xid_snapshot, wal_lsn: await optional('SELECT pg_current_wal_lsn()::text AS lsn') }

  // Inventory, in the exported snapshot.
  manifest.inventory = {
    schemas: (await client.query(`SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%'
      AND nspname <> 'information_schema' ORDER BY 1`)).rows.map(r => r.nspname),
    extensions: (await client.query('SELECT extname, extversion FROM pg_extension ORDER BY 1')).rows,
    roles: (await client.query(`SELECT rolname, rolsuper, rolcanlogin, rolbypassrls, rolinherit FROM pg_roles
      WHERE rolname !~ '^pg_' ORDER BY 1`)).rows,
    migrations: await optional('SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version'),
    buckets: await optional(`SELECT id, name, public, file_size_limit, allowed_mime_types, created_at, updated_at
      FROM storage.buckets ORDER BY id`)
  }
  const { rows: tables } = await client.query(`SELECT n.nspname AS schema, c.relname AS table FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind = 'r' AND n.nspname = ANY($1) ORDER BY 1, 2`, [SCHEMAS])
  const counts = {}, latest = {}
  for (const { schema, table } of tables) {
    const name = `${schema}.${table}`
    const rows = await optional(`SELECT count(*)::bigint AS n FROM ${qualified(schema, table)}`)
    counts[name] = Array.isArray(rows) ? Number(rows[0].n) : rows
    const { rows: tsColumns } = await client.query(`SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass
      AND attname IN ('created_at','updated_at','inserted_at') AND NOT attisdropped`, [`${qualified(schema, table)}`])
    if (tsColumns.length && Array.isArray(rows)) {
      const [m] = await optional(`SELECT ${tsColumns.map(c => `max("${c.attname}")`).join(', ')} FROM ${qualified(schema, table)}`)
      latest[name] = m
    }
  }
  const unreadable = Object.entries(counts).filter(([, n]) => typeof n !== 'number')
  if (unreadable.length) throw new Error(`Tables not readable by this role: ${unreadable.map(([t]) => t).join(', ')}`)
  manifest.row_counts = counts
  manifest.latest_activity = latest
  await writeOnce('storage-objects.json', await optional(`SELECT bucket_id AS bucket, name, id, version, owner_id,
    metadata->>'size' AS size, metadata->>'eTag' AS etag, metadata->>'mimetype' AS mimetype,
    created_at, updated_at FROM storage.objects ORDER BY bucket_id, name`))

  // pg_dump reads the exported snapshot while this transaction stays open.
  const dumpName = 'source-db.dump.gpg'
  const dumpPath = join(outDir, dumpName)
  const dump = spawn(pgBin('pg_dump'), ['--snapshot', snap.id, '--format=custom', '--compress=6',
    ...SCHEMAS.flatMap(schema => ['--schema', schema]), '--no-password'], { env: dumpEnv, stdio: ['ignore', 'pipe', 'pipe'] })
  const gpg = spawn(process.env.GPG_BIN || 'gpg', ['--batch', '--pinentry-mode', 'loopback', '--passphrase-file', passphrase,
    '--symmetric', '--cipher-algo', 'AES256', '--s2k-digest-algo', 'SHA512', '--compress-algo', 'none',
    '--output', dumpPath], { stdio: ['pipe', 'ignore', 'pipe'] })
  const plain = createHash('sha256')
  let bytes = 0, dumpErr = '', gpgErr = ''
  dump.stderr.on('data', chunk => { dumpErr += chunk })
  gpg.stderr.on('data', chunk => { gpgErr += chunk })
  dump.stdout.on('data', chunk => { plain.update(chunk); bytes += chunk.length })
  const exited = proc => new Promise((resolve, reject) => { proc.on('error', reject); proc.on('exit', resolve) })
  const [dumpCode, gpgCode] = await Promise.all([exited(dump), exited(gpg), pipeline(dump.stdout, gpg.stdin)])
  if (dumpCode !== 0 || gpgCode !== 0) {
    await rm(dumpPath, { force: true })
    throw new Error(`pg_dump/gpg failed (${dumpCode}/${gpgCode}): ${dumpErr.slice(0, 400)} ${gpgErr.slice(0, 200)}`)
  }
  files.push(dumpPath)
  dumpResult = { file: dumpName, plaintext_bytes: bytes, plaintext_sha256: plain.digest('hex'),
    ciphertext_sha256: (await digestFile(dumpPath)).sha256, pg_dump_warnings: dumpErr.slice(0, 2000) }
  manifest.dump = dumpResult
  await client.query('COMMIT')
} catch (error) {
  await client.query('ROLLBACK').catch(() => {})
  await client.end()
  manifest.error = error.message
  await writeOnce('manifest-FAILED.json', manifest)
  throw error
}

// Drift after the snapshot: concurrent writes are measured, never silently ignored.
const { rows: [after] } = await client.query('SELECT now() AS checked_at')
const drift = {}
for (const name of Object.keys(manifest.row_counts)) {
  const [schema, table] = name.split('.')
  const { rows: [r] } = await client.query(`SELECT count(*)::bigint AS n FROM ${qualified(schema, table)}`)
  if (Number(r.n) !== manifest.row_counts[name]) drift[name] = { snapshot: manifest.row_counts[name], now: Number(r.n) }
}
await client.end()
manifest.post_snapshot_check = { checked_at: after.checked_at, tables_with_count_drift: drift }

// Validate the encrypted dump: decrypt to a pipe and list it with pg_restore.
const list = await new Promise((resolve, reject) => {
  const decrypt = spawn(process.env.GPG_BIN || 'gpg', ['--batch', '--pinentry-mode', 'loopback', '--passphrase-file',
    passphrase, '--decrypt', join(outDir, dumpResult.file)], { stdio: ['ignore', 'pipe', 'pipe'] })
  const restore = spawn(pgBin('pg_restore'), ['--list'], { stdio: ['pipe', 'pipe', 'pipe'] })
  const hash = createHash('sha256')
  let text = '', errors = ''
  // pg_restore --list stops after the TOC; keep hashing the whole decrypted stream.
  restore.stdin.on('error', error => { if (!['EPIPE', 'EOF'].includes(error.code)) reject(error) })
  decrypt.stdout.on('data', chunk => {
    hash.update(chunk)
    if (!restore.stdin.destroyed && !restore.stdin.writableEnded) restore.stdin.write(chunk)
  })
  decrypt.stdout.on('end', () => { if (!restore.stdin.destroyed) restore.stdin.end() })
  decrypt.stderr.on('data', chunk => { errors += chunk })
  restore.stdout.on('data', chunk => { text += chunk })
  restore.stderr.on('data', chunk => { errors += chunk })
  let pending = 2, codes = {}
  const done = name => code => { codes[name] = code; if (--pending === 0) resolve({ text, errors, codes, sha256: hash.digest('hex') }) }
  decrypt.on('exit', done('gpg')); restore.on('exit', done('pg_restore'))
  decrypt.on('error', reject); restore.on('error', reject)
})
const entries = list.text.split(/\r?\n/).filter(line => line && !line.startsWith(';'))
const dataTables = new Set(entries.filter(line => / TABLE DATA /.test(line)).map(line => {
  const parts = line.split(/\s+/); return `${parts[5]}.${parts[6]}`
}))
const missingData = Object.keys(manifest.row_counts).filter(name => !dataTables.has(name))
manifest.validation = { decrypt_exit: list.codes.gpg, pg_restore_list_exit: list.codes.pg_restore,
  decrypted_sha256_matches: list.sha256 === dumpResult.plaintext_sha256, toc_entries: entries.length,
  table_data_entries: dataTables.size, tables_without_data_entry: missingData,
  integrity_warning: /WARNING|not integrity protected/i.test(list.errors) }
manifest.final_synchronized_snapshot = freeze === 'confirmed' && !Object.keys(drift).length
manifest.consistency_note = manifest.final_synchronized_snapshot
  ? 'single exported MVCC snapshot under a confirmed write freeze with no post-snapshot drift'
  : 'single exported MVCC snapshot (transaction-consistent); NOT a final synchronized snapshot: '
    + (freeze !== 'confirmed' ? 'write freeze not confirmed' : 'writes detected after the snapshot')
manifest.result = list.codes.gpg === 0 && list.codes.pg_restore === 0 && manifest.validation.decrypted_sha256_matches
  && !missingData.length && !manifest.validation.integrity_warning ? 'PASS' : 'FAIL'
manifest.finished_at = new Date().toISOString()
await writeOnce('manifest.json', manifest)
const sums = []
for (const path of files) sums.push(`${(await digestFile(path)).sha256}  ${basename(path)}`)
await writeOnce('SHA256SUMS', `${sums.join('\n')}\n`)
for (const path of files) await chmod(path, 0o444)
console.log(JSON.stringify({ result: manifest.result, out: outDir, snapshot: manifest.snapshot,
  final_synchronized_snapshot: manifest.final_synchronized_snapshot, consistency_note: manifest.consistency_note,
  tables: Object.keys(manifest.row_counts).length, rows: Object.values(manifest.row_counts).reduce((s, n) => s + n, 0),
  dump: { ...dumpResult, pg_dump_warnings: dumpResult.pg_dump_warnings.length }, validation: manifest.validation,
  drift: manifest.post_snapshot_check.tables_with_count_drift }, null, 1))
if (manifest.result !== 'PASS') process.exitCode = 1
