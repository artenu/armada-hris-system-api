// Read-only reconciliation of historical business references and copied files.
// Detailed employee-linked keys remain in database/private, never Git.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const args = process.argv.slice(2)
assert.equal(args.length, 2, 'Use --backup <local backup root>')
assert.equal(args[0], '--backup')
const backup = args[1]
const inventory = JSON.parse(await readFile(join(root, 'database/private/phase5-backup-inventory.json'), 'utf8'))
assert.equal(inventory.summary.checksum_mismatches, 0)
assert.equal(inventory.summary.md5_mismatches, 0)
const objects = new Set(inventory.entries.map(x => x.key))

const specs = {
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
const options = ['--data-only', '--schema=public', ...Object.keys(specs).flatMap(name => [`--table=${name}`]),
  '-f', '-', join(backup, 'database/public_full.backup')]
const restore = spawnSync(process.env.PG_RESTORE || 'pg_restore', options,
  { encoding: 'utf8', maxBuffer: 30 * 1024 * 1024 })
assert.equal(restore.status, 0, `pg_restore failed: ${restore.stderr?.slice(0, 400)}`)

function decodeCopy(value) {
  if (value === '\\N') return null
  return value.replace(/\\([\\tnr])/g, (_, char) => ({ t: '\t', n: '\n', r: '\r', '\\': '\\' })[char])
}
function values(value, nested = false) {
  if (value == null || value === '') return []
  if (typeof value !== 'string') return Array.isArray(value) ? value.flatMap(x => values(x, true))
    : typeof value === 'object' ? Object.values(value).flatMap(x => values(x, true)) : []
  const trimmed = value.trim()
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try { return values(JSON.parse(trimmed), true) } catch { /* treat malformed JSON as invalid reference */ }
  }
  if (nested && !/\/.+\.[A-Za-z0-9]{2,5}$/.test(trimmed)) return []
  return [trimmed]
}
function objectKey(bucket, value) {
  const path = value.replaceAll('\\', '/').trim().replace(/^\/+/, '')
  return path.startsWith(bucket + '/') ? path : `${bucket}/${path}`
}

const lines = restore.stdout.split(/\r?\n/)
const rowsByTable = {}
const refs = []
let table = null, columns = null
for (const line of lines) {
  const start = /^COPY public\.([A-Za-z0-9_]+) \(([^)]+)\) FROM stdin;$/.exec(line)
  if (start) {
    table = start[1]
    columns = start[2].split(', ')
    rowsByTable[table] = 0
    continue
  }
  if (line === '\\.') { table = null; columns = null; continue }
  if (!table) continue
  const data = line.split('\t').map(decodeCopy)
  assert.equal(data.length, columns.length, `Malformed ${table} COPY row`)
  const row = Object.fromEntries(columns.map((name, index) => [name, data[index]]))
  rowsByTable[table]++
  for (const [column, bucket] of Object.entries(specs[table])) {
    for (const value of values(row[column])) {
      const key = objectKey(bucket, value)
      refs.push({ table, record_id: row.id ?? row.user_id, column, bucket, key,
        present: objects.has(key), value })
    }
  }
}
assert.deepEqual(Object.keys(rowsByTable).sort(), Object.keys(specs).sort(), 'Missing business table in backup')
const linked = new Map()
for (const ref of refs) {
  if (!linked.has(ref.key)) linked.set(ref.key, [])
  linked.get(ref.key).push(`${ref.table}:${ref.record_id}:${ref.column}`)
}
const orphan = [...objects].filter(key => !linked.has(key))
const missing = refs.filter(x => !x.present)
const byBucket = {}
for (const bucket of new Set([...inventory.entries.map(x => x.bucket), ...refs.map(x => x.bucket)])) {
  const bucketRefs = refs.filter(x => x.bucket === bucket)
  byBucket[bucket] = { objects: inventory.entries.filter(x => x.bucket === bucket).length,
    references: bucketRefs.length, matched_references: bucketRefs.filter(x => x.present).length,
    missing_references: bucketRefs.filter(x => !x.present).length,
    orphan_objects: orphan.filter(x => x.startsWith(bucket + '/')).length }
}
const summary = { business_rows: rowsByTable, total_references: refs.length,
  distinct_reference_keys: linked.size, matched_references: refs.length - missing.length,
  missing_references: missing.length, orphan_objects: orphan.length, by_bucket: byBucket }
const reportPath = join(root, 'database/private/phase5-business-reconciliation.json')
await writeFile(reportPath, JSON.stringify({ generated_at: new Date().toISOString(), summary,
  references: refs, missing, orphan }, null, 2))
console.log(JSON.stringify(summary))
if (missing.length) process.exitCode = 1
