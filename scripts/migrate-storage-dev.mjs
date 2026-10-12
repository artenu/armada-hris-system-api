// Opt-in migration from an existing LOCAL backup directory. Never contacts
// Supabase or a NAS. The private report includes object names and is ignored.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { access, copyFile, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import pg from 'pg'

const root = fileURLToPath(new URL('../', import.meta.url))
dotenv.config({ path: join(root, '.env'), quiet: true })
const args = process.argv.slice(2)
const sourceArg = args[args.indexOf('--source') + 1]
const apply = args.includes('--apply')
assert.ok(args.length === (apply ? 3 : 2) && args[0] === '--source' && sourceArg, 'Use --source <local backup root> [--apply]')
assert.equal(process.env.DB_NAME, 'armada_ass_dev')
assert.ok(['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST))
assert.equal(process.env.DB_USER, 'armada_app_dev')
assert.notEqual(process.env.NODE_ENV, 'production')
assert.ok(!process.env.DATABASE_URL)
assert.notEqual(process.env.STORAGE_DRIVER, 'nas', 'Never migrate directly to NAS')
const source = await realpath(sourceArg)
const destination = resolve(root, process.env.STORAGE_LOCAL_ROOT || 'storage')
assert.ok(isAbsolute(source) && source !== destination && !destination.startsWith(source + sep) && !source.startsWith(destination + sep), 'Source and destination must be separate')
const { BUCKETS, assertObjectPath } = await import('../src/storage/storage.js')
const password = process.env.DEV_SEED_ADMIN_PASSWORD ?? (await readFile(join(root, 'database/private/admin-password.txt'), 'utf8')).trim()
const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432), database: 'armada_ass_dev', user: 'postgres', password, connectionTimeoutMillis: 5000 })

async function checksum(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}
async function walk(path, parts = []) {
  const result = []
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) { result.push({ path: [...parts, entry.name].join('/'), error: 'SYMLINK' }); continue }
    if (entry.isDirectory()) result.push(...await walk(join(path, entry.name), [...parts, entry.name]))
    else if (entry.isFile()) result.push({ path: [...parts, entry.name].join('/') })
  }
  return result
}
async function sourceInventory() {
  const scanned = await walk(source)
  let bytes
  try { bytes = await readFile(join(dirname(source), 'storage_files_source.txt')) }
  catch (error) { if (error?.code === 'ENOENT') return { scanned, ignored: [] }; throw error }
  const content = bytes[0] === 0xff && bytes[1] === 0xfe
    ? bytes.subarray(2).toString('utf16le') : bytes.toString('utf8')
  const paths = content.split(/\r?\n/).map(x => x.trim().replaceAll('\\', '/')).filter(Boolean)
  assert.equal(new Set(paths).size, paths.length, 'Duplicate source manifest path')
  const listed = new Set(paths)
  const actual = new Set(scanned.map(x => x.path))
  assert.ok(paths.every(x => actual.has(x)), 'Source manifest contains missing objects')
  const ignored = scanned.filter(x => !listed.has(x.path))
  assert.ok(ignored.every(x => !x.error && x.path.split('/').at(-1).toLowerCase() === 'thumbs.db'),
    'Source contains unexpected unlisted objects')
  return { scanned: scanned.filter(x => listed.has(x.path)), ignored: ignored.map(x => x.path) }
}
function key(bucket, path) { return `${bucket}/${path}` }
function reference(bucket, value, record, map) {
  if (typeof value !== 'string' || !value.trim()) return
  let path = value.trim().replaceAll('\\', '/')
  if (path.startsWith(bucket + '/')) path = path.slice(bucket.length + 1)
  try { assertObjectPath(bucket, path) } catch { map.invalid.push({ bucket, value, record }); return }
  const id = key(bucket, path)
  if (!map.files.has(id)) map.files.set(id, [])
  map.files.get(id).push(record)
}
function jsonFilePaths(value) {
  if (Array.isArray(value)) return value.flatMap(jsonFilePaths)
  if (value && typeof value === 'object') return Object.values(value).flatMap(jsonFilePaths)
  if (typeof value !== 'string') return []
  return /\/.+\.[A-Za-z0-9]{2,5}$/.test(value.trim()) ? [value] : []
}
async function databaseReferences() {
  const map = { files: new Map(), invalid: [] }
  const specs = [
    ['employee-photos', 'employees', 'profile_photo_path'],
    ['employee-avatars', 'app_users', 'avatar_path', 'user_id'],
    ['announcement-files', 'announcements', 'attachment_path'],
    ['payroll-accountability-files', 'payroll_accountability_attachments', 'file_path'],
    ['training-materials', 'training_materials', 'file_path'],
    ['fleet-asset-docs', 'fleet_asset_documents', 'file_path'],
    ['office-vehicle-photos', 'office_vehicles', 'stnk_photo'],
    ['office-vehicle-photos', 'office_vehicles', 'photo_url'],
    ['office-vehicle-photos', 'office_vehicle_usages', 'fuel_purchase_photo']
  ]
  for (const [bucket, table, column, idColumn = 'id'] of specs) {
    const rows = (await db.query(`SELECT ${idColumn}::text AS id, ${column} AS path FROM public.${table} WHERE ${column} IS NOT NULL`)).rows
    for (const row of rows) reference(bucket, row.path, `${table}:${row.id}`, map)
  }
  for (const [bucket, table, column] of [
    ['dinas-files', 'dinas_reports', 'documentation_photos'],
    ['office-vehicle-photos', 'office_vehicle_usages', 'body_photos_start'],
    ['office-vehicle-photos', 'office_vehicle_usages', 'body_photos_end'],
    ['office-vehicle-photos', 'office_vehicle_usages', 'checklist_start'],
    ['office-vehicle-photos', 'office_vehicle_usages', 'checklist_end']
  ]) {
    const rows = (await db.query(`SELECT id::text, ${column} AS paths FROM public.${table} WHERE ${column} IS NOT NULL`)).rows
    for (const row of rows) for (const value of jsonFilePaths(row.paths)) {
      reference(bucket, value, `${table}:${row.id}`, map)
    }
  }
  return map
}

let report
try {
  await db.connect()
  const identity = (await db.query('SELECT current_database() db,current_user usr,inet_server_addr()::text host')).rows[0]
  assert.equal(identity.db, 'armada_ass_dev'); assert.equal(identity.usr, 'postgres')
  assert.ok(['127.0.0.1', '::1'].includes(identity.host?.split('/')[0]))
  const refs = await databaseReferences()
  const { scanned, ignored } = await sourceInventory()
  const seen = new Set(), entries = [], sourceKeys = new Set()
  let duplicates = 0, failed = 0, verified = 0, copied = 0, planned = 0, unsupported = 0
  for (const item of scanned) {
    const [bucket, ...segments] = item.path.split('/')
    const path = segments.join('/')
    const relativeKey = key(bucket, path)
    const folded = relativeKey.toLowerCase()
    let status = 'planned', sourceSize = null, sha256 = null
    try {
      if (item.error) throw new Error(item.error)
      if (!BUCKETS.has(bucket)) { status = 'unsupported_bucket'; unsupported++; continue }
      assertObjectPath(bucket, path)
      if (!new Set(['.pdf','.jpg','.jpeg','.png','.webp','.gif','.bmp','.doc','.docx','.ppt','.pptx','.xls','.xlsx','.txt','.csv','.mp4','.mov','.heic']).has(extname(path).toLowerCase())) {
        status = 'unsupported_type'; unsupported++; continue
      }
      if (seen.has(folded)) { status = 'duplicate_path'; duplicates++; continue }
      seen.add(folded); sourceKeys.add(relativeKey)
      const original = join(source, bucket, ...segments)
      sourceSize = (await stat(original)).size
      sha256 = await checksum(original)
      const target = join(destination, bucket, ...segments)
      let existing = false
      try { await access(target, constants.F_OK); existing = true } catch {}
      if (existing) {
        const targetStat = await stat(target)
        if (!targetStat.isFile() || targetStat.size !== sourceSize || await checksum(target) !== sha256) {
          status = 'conflict'; duplicates++
        } else { status = 'verified'; verified++ }
      } else if (apply) {
        await mkdir(dirname(target), { recursive: true })
        await copyFile(original, target, constants.COPYFILE_EXCL)
        if ((await stat(target)).size !== sourceSize || await checksum(target) !== sha256) throw new Error('CHECKSUM_MISMATCH')
        status = 'copied_verified'; copied++; verified++
      } else planned++
    } catch (error) { status = 'failed'; failed++; item.reason = error?.message?.slice(0, 80) }
    finally { entries.push({ bucket, original_path: path, category: bucket, destination_path: path,
      size: sourceSize, extension: extname(path).toLowerCase(), records: refs.files.get(relativeKey) || [],
      status, sha256, reason: item.reason || null }) }
  }
  const missing = []
  for (const [id, records] of refs.files.entries()) {
    if (sourceKeys.has(id)) continue
    const target = join(destination, ...id.split('/'))
    let inDevStorage = false
    try { inDevStorage = (await stat(target)).isFile() } catch (error) { if (error?.code !== 'ENOENT') throw error }
    missing.push({ key: id, records, in_dev_storage: inDevStorage })
  }
  const orphan = entries.filter(item => item.status !== 'unsupported_bucket' && item.records.length === 0).map(item => key(item.bucket, item.original_path))
  report = { generated_at: new Date().toISOString(), mode: apply ? 'apply' : 'dry-run',
    source_count: scanned.length, ignored_unlisted: ignored, copied, verified, planned, missing_count: missing.length,
    existing_dev_reference_count: missing.filter(x => x.in_dev_storage).length,
    unresolved_reference_count: missing.filter(x => !x.in_dev_storage).length,
    orphan_count: orphan.length, duplicate_conflict_count: duplicates, unsupported_count: unsupported,
    failed_count: failed, invalid_reference_count: refs.invalid.length, entries, missing, orphan, invalid_references: refs.invalid }
  const reportPath = join(root, 'database/private/storage-migration-report.json')
  await writeFile(reportPath, JSON.stringify(report, null, 2), { flag: 'w' })
  console.log(JSON.stringify({ mode: report.mode, source_count: report.source_count, copied, verified, planned,
    missing: report.missing_count, existing_dev_references: report.existing_dev_reference_count,
    unresolved_references: report.unresolved_reference_count, orphan: report.orphan_count, duplicate_conflict: duplicates,
    unsupported, failed, invalid_references: refs.invalid.length }))
} finally { await db.end().catch(() => {}) }
