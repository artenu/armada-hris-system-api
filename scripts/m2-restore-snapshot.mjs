// M2: restore a snapshot into a NEW m2_* database on the isolated cluster and prove
// every table's row count. Never drops, truncates, or reuses an existing database.
//   --kind supabase    Supabase-format archives (baseline A or fresh source B)
//   --kind production  pg_dump -Fc of armada_ass_prod handed over by the server admin (C)
// Encrypted (.gpg) inputs are decrypted to <work root>/tmp, hash-checked, and removed after restore.
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { archiveCopyCounts, digestFile, isolatedCluster, parseArgs, pgBin, run, tableCounts,
  workRoot } from './m2-lib.mjs'

const args = parseArgs(process.argv.slice(2), ['--work-root', '--port', '--cluster-id', '--database', '--kind',
  '--archives', '--expected-counts', '--passphrase-file', '--sha256'])
const root = await workRoot(args.value('--work-root'))
const cluster = await isolatedCluster(root, { port: args.value('--port'), clusterId: args.value('--cluster-id') })
const database = args.value('--database')
const kind = args.value('--kind')
if (!['supabase', 'production'].includes(kind)) throw new Error('--kind supabase|production required')
const archives = (args.value('--archives') ?? '').split(';').filter(Boolean)
if (!archives.length) throw new Error('--archives "<path>[;<path>...]" required (restore order)')
const pins = (args.value('--sha256') ?? '').split(';').filter(Boolean).map(x => x.toLowerCase())
if (pins.length && pins.length !== archives.length) throw new Error('--sha256 must pin every archive or none')
const logDir = join(root, 'reports')
const reportPath = join(logDir, `restore-${database}.json`)
if (await stat(reportPath).catch(() => null)) throw new Error(`${basename(reportPath)} exists; never overwritten`)

const tmp = join(root, 'tmp')
await mkdir(tmp, { recursive: true })
const plain = []
for (const [index, archive] of archives.entries()) {
  if (!archive.toLowerCase().endsWith('.gpg')) {
    const { sha256 } = await digestFile(archive)
    if (pins[index] && pins[index] !== sha256) throw new Error(`SHA-256 pin mismatch: ${basename(archive)}`)
    plain.push({ path: archive, sha256, temporary: false })
    continue
  }
  const passphrase = args.value('--passphrase-file')
  if (!passphrase) throw new Error('--passphrase-file required for .gpg input')
  const output = join(tmp, `${database}-${index}-${basename(archive, '.gpg')}`)
  const result = await run(process.env.GPG_BIN || 'gpg', ['--batch', '--pinentry-mode', 'loopback',
    '--passphrase-file', passphrase, '--output', output, '--decrypt', archive])
  if (result.code !== 0 || /WARNING|not integrity protected/i.test(result.stderr)) {
    await rm(output, { force: true })
    throw new Error(`gpg decrypt failed or lacked integrity protection: ${basename(archive)}`)
  }
  const { sha256 } = await digestFile(output)
  if (!pins[index] || pins[index] !== sha256) {
    await rm(output, { force: true })
    throw new Error(`Decrypted ${basename(archive)} must match its pinned plaintext SHA-256`)
  }
  plain.push({ path: output, sha256, temporary: true })
}

let expected = {}
let expectedSource = 'archive COPY blocks'
if (args.value('--expected-counts')) {
  const parsed = JSON.parse(await readFile(args.value('--expected-counts'), 'utf8'))
  expected = parsed.row_counts ?? parsed // m2-source-snapshot manifest or a flat {table: rows} map
  expectedSource = basename(args.value('--expected-counts'))
} else {
  for (const item of plain) Object.assign(expected, await archiveCopyCounts(item.path))
}

await cluster.createDatabase(database)
const admin = await cluster.connect('postgres')
try {
  // Compatibility roles exist only inside this disposable cluster, never as LOGIN roles.
  const roles = kind === 'supabase'
    ? ['anon', 'authenticated', 'service_role', 'authenticator', 'supabase_admin', 'supabase_auth_admin',
      'supabase_storage_admin', 'dashboard_user']
    : ['anon', 'authenticated', 'armada_app_prod', 'armada_app_dev']
  for (const role of roles) {
    await admin.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${role}') THEN
      CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS; END IF; END $$`)
  }
  await admin.query(`REVOKE ALL ON DATABASE "${database}" FROM PUBLIC`)
} finally { await admin.end() }

const db = await cluster.connect(database)
const steps = []
try {
  if (kind === 'supabase') {
    await db.query('CREATE SCHEMA extensions')
    for (const extension of ['btree_gist', 'pg_trgm', 'pgcrypto', 'uuid-ossp']) {
      await db.query(`CREATE EXTENSION "${extension}" WITH SCHEMA extensions`)
    }
  }
  for (const item of plain) {
    // Supabase archives reference platform objects that do not exist here (pg_net,
    // vault, owners); those DDL errors are logged and data completeness is proven
    // below by exact row counts. Production dumps must restore without any error.
    const restoreArgs = kind === 'production'
      ? ['--single-transaction', '--exit-on-error', '--no-owner']
      : ['--no-owner', '--no-privileges']
    const started = Date.now()
    const result = await run(pgBin('pg_restore'), [...restoreArgs, '-d', database, item.path],
      { env: cluster.env, maxStderr: 200000 })
    const errors = result.stderr.split(/\r?\n/).filter(line => /pg_restore: error:/.test(line))
    steps.push({ archive: basename(item.path), sha256: item.sha256, exit: result.code,
      seconds: (Date.now() - started) / 1000, ddl_errors: errors.length,
      error_samples: [...new Set(errors.map(line => line.replace(/"[^"]*"/g, '"…"').slice(0, 160)))].slice(0, 25) })
    if (kind === 'production' && result.code !== 0) throw new Error(`Production restore failed: ${errors[0] ?? result.stderr.slice(0, 300)}`)
  }
} finally {
  for (const item of plain) if (item.temporary) await rm(item.path, { force: true })
}

const schemas = [...new Set(Object.keys(expected).map(key => key.split('.')[0]))]
const actual = await tableCounts(db, schemas)
await db.end()
const mismatches = Object.entries(expected).filter(([table, n]) => actual[table] !== n)
  .map(([table, n]) => ({ table, expected: n, actual: actual[table] ?? null }))
const report = { generated_at: new Date().toISOString(), database, kind, cluster_id: cluster.clusterId,
  expected_source: expectedSource, steps, tables_expected: Object.keys(expected).length,
  rows_expected: Object.values(expected).reduce((sum, n) => sum + n, 0),
  rows_restored: Object.keys(expected).reduce((sum, table) => sum + (actual[table] ?? 0), 0),
  count_mismatches: mismatches, result: mismatches.length ? 'FAIL' : 'PASS' }
await writeFile(reportPath, JSON.stringify(report, null, 2), { flag: 'wx' })
console.log(JSON.stringify({ ...report, steps: report.steps.map(s => ({ ...s, error_samples: s.error_samples.slice(0, 8) })) }, null, 1))
if (mismatches.length) process.exitCode = 1
