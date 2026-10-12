// Read-only audit of a relocated historical storage backup. Detailed paths stay private.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const backendRoot = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
assert.equal(args.length, 2, 'Use --backup <absolute local backup root>')
assert.equal(args[0], '--backup')
const backup = await realpath(args[1])
const objectRoot = join(backup, 'storage', 'objects')
const reportPath = join(backendRoot, 'database', 'private', 'phase5-backup-inventory.json')
assert.ok(!reportPath.startsWith(backup + sep), 'Report must stay outside the immutable backup')

async function digest(path, algorithm) {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

const checksums = (await readFile(join(backup, 'backup_checksums.csv'), 'utf8')).trim().split(/\r?\n/).slice(1).map(line => {
  const fields = [...line.matchAll(/"([^"]*)"/g)].map(match => match[1])
  assert.equal(fields.length, 3, 'Malformed checksum CSV')
  assert.equal(fields[0], 'SHA256')
  const parts = fields[2].split(/[\\/]/)
  const path = join(backup, ...parts.slice(-2))
  return { file: parts.slice(-2).join('/'), path, expected: fields[1].toLowerCase() }
})
assert.deepEqual(checksums.map(x => x.file).sort(), [
  'auth/auth_full.backup', 'database/public_full.backup',
  'migration-history/supabase_migrations.backup', 'storage/storage_metadata.backup'
].sort(), 'Unexpected backup checksum coverage')
const checksumResults = []
for (const item of checksums) {
  const actual = await digest(item.path, 'sha256')
  checksumResults.push({ file: item.file, expected: item.expected, actual, match: actual === item.expected })
}

const manifestBytes = await readFile(join(backup, 'storage', 'storage_files_source.txt'))
const manifestText = manifestBytes[0] === 0xff && manifestBytes[1] === 0xfe
  ? manifestBytes.subarray(2).toString('utf16le') : manifestBytes.toString('utf8')
const manifest = manifestText.split(/\r?\n/).map(x => x.trim().replaceAll('\\', '/')).filter(Boolean)
assert.equal(new Set(manifest).size, manifest.length, 'Duplicate path in source manifest')
for (const key of manifest) assert.ok(!key.startsWith('/') && !key.split('/').some(x => !x || x === '.' || x === '..'), 'Unsafe manifest path')

const restore = spawnSync(process.env.PG_RESTORE || 'pg_restore',
  ['--data-only', '--table=objects', '--schema=storage', '-f', '-', join(backup, 'storage', 'storage_metadata.backup')],
  { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
assert.equal(restore.status, 0, `pg_restore failed: ${restore.stderr?.slice(0, 400)}`)
const lines = restore.stdout.split(/\r?\n/)
const start = lines.findIndex(line => line.startsWith('COPY storage.objects '))
assert.ok(start >= 0, 'Missing storage.objects COPY data')
const end = lines.indexOf('\\.', start + 1)
assert.ok(end > start, 'Unterminated storage.objects COPY data')
function decodeCopy(value) {
  if (value === '\\N') return null
  return value.replace(/\\([\\tnr])/g, (_, char) => ({ t: '\t', n: '\n', r: '\r', '\\': '\\' })[char])
}
const metadata = new Map()
for (const line of lines.slice(start + 1, end)) {
  const fields = line.split('\t').map(decodeCopy)
  const key = `${fields[1]}/${fields[2]}`
  assert.ok(!metadata.has(key), 'Duplicate storage metadata key')
  metadata.set(key, fields[7] ? JSON.parse(fields[7]) : null)
}

async function walk(path) {
  const result = []
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const full = join(path, entry.name)
    if (entry.isSymbolicLink()) result.push({ path: full, type: 'symlink' })
    else if (entry.isDirectory()) result.push(...await walk(full))
    else if (entry.isFile()) result.push({ path: full, type: 'file' })
    else result.push({ path: full, type: 'other' })
  }
  return result
}
const physical = new Map((await walk(objectRoot)).map(item => [relative(objectRoot, item.path).split(sep).join('/'), item]))
const listed = new Set(manifest)
const entries = []
const byBucket = {}
for (const key of manifest) {
  const file = physical.get(key)
  const meta = metadata.get(key)
  const item = { key, bucket: key.split('/')[0], present: file?.type === 'file', metadata_present: metadata.has(key) }
  if (item.present) {
    const info = await stat(file.path)
    item.size = info.size
    item.sha256 = await digest(file.path, 'sha256')
    item.md5 = await digest(file.path, 'md5')
    item.metadata_size = Number(meta?.size ?? meta?.contentLength)
    const etag = String(meta?.eTag ?? '').replace(/^"|"$/g, '').toLowerCase()
    item.metadata_md5 = /^[a-f0-9]{32}$/.test(etag) ? etag : null
    item.size_match = item.metadata_size === item.size
    item.md5_match = item.metadata_md5 === item.md5
    const bucket = byBucket[item.bucket] ??= { count: 0, bytes: 0 }
    bucket.count++
    bucket.bytes += item.size
  }
  entries.push(item)
}
const unlisted = [...physical.keys()].filter(key => !listed.has(key))
const metadataOnly = [...metadata.keys()].filter(key => !listed.has(key))
const summary = {
  checksum_files: checksumResults.length,
  checksum_mismatches: checksumResults.filter(x => !x.match).length,
  manifest_count: manifest.length,
  metadata_count: metadata.size,
  present_count: entries.filter(x => x.present).length,
  missing_count: entries.filter(x => !x.present).length,
  metadata_missing_count: entries.filter(x => !x.metadata_present).length,
  metadata_only_count: metadataOnly.length,
  unlisted_count: unlisted.length,
  unlisted_thumbs_count: unlisted.filter(x => basename(x).toLowerCase() === 'thumbs.db').length,
  size_mismatches: entries.filter(x => x.present && !x.size_match).length,
  md5_mismatches: entries.filter(x => x.present && !x.md5_match).length,
  by_bucket: byBucket
}
await mkdir(dirname(reportPath), { recursive: true })
await writeFile(reportPath, JSON.stringify({ generated_at: new Date().toISOString(), backup, summary,
  checksums: checksumResults, entries, unlisted, metadata_only: metadataOnly }, null, 2))
console.log(JSON.stringify(summary))
if (summary.checksum_mismatches || summary.missing_count || summary.metadata_missing_count || summary.metadata_only_count ||
  summary.size_mismatches || summary.md5_mismatches || summary.unlisted_count !== summary.unlisted_thumbs_count) process.exitCode = 1
