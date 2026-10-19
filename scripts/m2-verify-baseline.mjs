// M2 Phase C input A: read-only verification of the 2026-10-02 Supabase baseline.
// Checks archive SHA-256, pg_restore --list, per-table archive row counts, the auth
// CSV, and every physical storage object against metadata. Writes only the report.
import { readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { archiveRowCounts, archiveTables, parseCsv } from './production-data-lib.mjs'
import { digestFile, inside, parseArgs, pgBin, repoRoot, run, workRoot } from './m2-lib.mjs'

const args = parseArgs(process.argv.slice(2), ['--backup', '--work-root'])
const backup = await realpath(args.value('--backup') ?? '')
const root = await workRoot(args.value('--work-root'))
if (inside(backup, root) || inside(root, backup)) throw new Error('Work root and backup must be separate')
const reportPath = join(root, 'reports', 'baseline-a-verification.json')
const countsPath = join(root, 'reports', 'baseline-a-expected-counts.json')
for (const path of [reportPath, countsPath]) {
  if (await stat(path).catch(() => null)) throw new Error(`${basename(path)} exists; never overwritten`)
}

const archives = {
  'database/public_full.backup': 'public',
  'auth/auth_full.backup': 'auth',
  'storage/storage_metadata.backup': 'storage',
  'migration-history/supabase_migrations.backup': 'supabase_migrations'
}
const failures = []
const report = { generated_at: new Date().toISOString(), backup, archives: {}, consistency: {} }

const expected = parseCsv(await readFile(join(backup, 'backup_checksums.csv'), 'utf8'))
const expectedCounts = {}
for (const [file, schema] of Object.entries(archives)) {
  const path = join(backup, ...file.split('/'))
  const row = expected.find(item => item.Path?.replaceAll('\\', '/').endsWith(file))
  const { sha256, bytes } = await digestFile(path)
  const list = await run(pgBin('pg_restore'), ['--list', path], { capture: true })
  const toc = list.stdout.split(/\r?\n/)
  const entries = toc.filter(line => line && !line.startsWith(';'))
  const created = /^; Archive created at (.+)$/m.exec(list.stdout)?.[1]
  const counts = await archiveRowCounts(path, schema)
  for (const [table, n] of counts) expectedCounts[`${schema}.${table}`] = n
  const item = {
    bytes, sha256, expected_sha256: row?.Hash?.toLowerCase() ?? null,
    sha256_match: row?.Algorithm === 'SHA256' && row.Hash.toLowerCase() === sha256,
    pg_restore_list_exit: list.code, pg_restore_list_stderr: list.stderr.length,
    toc_entries: entries.length, table_data_entries: entries.filter(line => / TABLE DATA /.test(line)).length,
    archive_created_at_local: created, source_server: /^;\s+Dumped from database version: (.+)$/m.exec(list.stdout)?.[1],
    tables: counts.size, rows: [...counts.values()].reduce((sum, n) => sum + n, 0)
  }
  report.archives[file] = item
  if (!item.sha256_match) failures.push(`CHECKSUM ${file}`)
  if (item.pg_restore_list_exit !== 0 || item.pg_restore_list_stderr) failures.push(`TOC ${file}`)
  if (item.table_data_entries !== counts.size) failures.push(`TABLE_DATA ${file}`)
}

const manifest = parseCsv(await readFile(join(backup, 'database', 'source_table_counts.csv'), 'utf8'))
report.public_manifest = { tables: manifest.length, mismatches: 0 }
for (const row of manifest) {
  if (expectedCounts[`public.${row.table_name}`] !== Number(row.row_count)) report.public_manifest.mismatches++
}
if (manifest.length !== Object.keys(expectedCounts).filter(key => key.startsWith('public.')).length
  || report.public_manifest.mismatches) failures.push('PUBLIC_COUNT_MANIFEST')

const authCsv = parseCsv(await readFile(join(backup, 'auth', 'auth_users_migration.csv'), 'utf8'))
const authDump = new Map(archiveTables(join(backup, 'auth', 'auth_full.backup'), 'auth', ['users'])
  .get('users').map(row => [row.id, row]))
report.auth = { csv_users: authCsv.length, archive_users: authDump.size,
  mismatches: authCsv.filter(row => authDump.get(row.id)?.email !== row.email
    || authDump.get(row.id)?.encrypted_password !== row.encrypted_password).length }
if (report.auth.csv_users !== report.auth.archive_users || report.auth.mismatches) failures.push('AUTH_CSV')

// Storage: every physical object against storage.objects metadata and the Phase 5 SHA-256 inventory.
const objectRoot = await realpath(join(backup, 'storage', 'objects'))
const metadata = new Map(archiveTables(join(backup, 'storage', 'storage_metadata.backup'), 'storage', ['objects'])
  .get('objects').map(row => [`${row.bucket_id}/${row.name}`, row]))
const inventory = JSON.parse(await readFile(join(repoRoot, 'armada-single-system-be', 'database', 'private',
  'phase5-backup-inventory.json'), 'utf8'))
const inventoryHash = new Map(inventory.entries.map(entry => [entry.key, entry.sha256]))
async function walk(path) {
  const files = []
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const full = join(path, entry.name)
    if (entry.isDirectory()) files.push(...await walk(full))
    else if (entry.isFile()) files.push(full)
    else throw new Error('Unexpected non-file object in baseline storage')
  }
  return files
}
const storage = { metadata_objects: metadata.size, physical_files: 0, thumbs_db_excluded: 0, bytes: 0,
  size_mismatches: 0, md5_mismatches: 0, etag_not_md5: 0, sha256_inventory_mismatches: 0,
  not_in_metadata: 0, metadata_without_file: 0, by_bucket: {} }
const seen = new Set()
for (const file of await walk(objectRoot)) {
  const key = relative(objectRoot, file).split(sep).join('/')
  if (basename(key).toLowerCase() === 'thumbs.db') { storage.thumbs_db_excluded++; continue }
  storage.physical_files++
  seen.add(key)
  const digest = await digestFile(file, ['sha256', 'md5'])
  storage.bytes += digest.bytes
  const bucket = storage.by_bucket[key.split('/')[0]] ??= { objects: 0, bytes: 0 }
  bucket.objects++
  bucket.bytes += digest.bytes
  const meta = metadata.get(key)
  if (!meta) { storage.not_in_metadata++; continue }
  const info = meta.metadata ? JSON.parse(meta.metadata) : {}
  if (Number(info.size ?? info.contentLength) !== digest.bytes) storage.size_mismatches++
  const etag = String(info.eTag ?? '').replace(/^"|"$/g, '').toLowerCase()
  if (!/^[a-f0-9]{32}$/.test(etag)) storage.etag_not_md5++
  else if (etag !== digest.md5) storage.md5_mismatches++
  if (inventoryHash.get(key) !== digest.sha256) storage.sha256_inventory_mismatches++
}
storage.metadata_without_file = [...metadata.keys()].filter(key => !seen.has(key)).length
report.storage = storage
if (storage.size_mismatches || storage.md5_mismatches || storage.sha256_inventory_mismatches
  || storage.not_in_metadata || storage.metadata_without_file || storage.physical_files !== inventory.entries.length) {
  failures.push('STORAGE_OBJECTS')
}

const times = Object.values(report.archives).map(item => item.archive_created_at_local).sort()
report.consistency = {
  point_in_time_consistent: false,
  reason: 'public, auth, storage and migration-history were dumped by separate pg_dump runs with no shared snapshot',
  first_archive_local: times[0], last_archive_local: times.at(-1),
  assumed_source_timezone: 'Asia/Jakarta (+07:00), from the dumping workstation clock'
}
report.failures = failures
report.result = failures.length ? 'FAIL' : 'PASS'
await writeFile(countsPath, JSON.stringify(expectedCounts, null, 2), { flag: 'wx' })
await writeFile(reportPath, JSON.stringify(report, null, 2), { flag: 'wx' })
console.log(JSON.stringify({ result: report.result, failures, archives: Object.fromEntries(Object.entries(report.archives)
  .map(([file, item]) => [file, { sha256_match: item.sha256_match, toc_entries: item.toc_entries, tables: item.tables,
    rows: item.rows, created: item.archive_created_at_local }])), public_manifest: report.public_manifest,
  auth: report.auth, storage: { ...storage, by_bucket: undefined }, consistency: report.consistency }, null, 1))
if (failures.length) process.exitCode = 1
