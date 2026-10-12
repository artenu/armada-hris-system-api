// Exercises copied historical bytes through the standalone signed-file route.
// Business-record authorization is covered separately by verify-phase5-dev.mjs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import { buildApp } from '../src/app.js'
import { signObjectLink } from '../src/storage/storage.js'

const root = fileURLToPath(new URL('../', import.meta.url))
dotenv.config({ path: join(root, '.env'), quiet: true })
assert.equal(process.env.DB_NAME, 'armada_ass_dev')
assert.equal(process.env.DB_USER, 'armada_app_dev')
assert.notEqual(process.env.STORAGE_DRIVER, 'nas')
const inventory = JSON.parse(await readFile(join(root, 'database/private/phase5-backup-inventory.json'), 'utf8'))
assert.ok(inventory.summary.manifest_count > 0)
assert.equal(inventory.entries.length, inventory.summary.manifest_count)
assert.equal(inventory.summary.md5_mismatches, 0)

const app = buildApp()
app.log.level = 'silent'
const checks = []
function url(entry, download = false, now = Date.now()) {
  const path = entry.key.slice(entry.bucket.length + 1)
  const name = basename(path)
  const contentType = /\.jpe?g$/i.test(name) ? 'image/jpeg'
    : /\.png$/i.test(name) ? 'image/png'
      : /\.pdf$/i.test(name) ? 'application/pdf'
        : /\.pptx$/i.test(name) ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
          : 'application/octet-stream'
  const token = signObjectLink({ bucket: entry.bucket, path, fileName: name, contentType,
    ttlSeconds: 300, download }, now)
  return `/api/files/${encodeURIComponent(name)}?token=${token}`
}
try {
  await app.ready()
  const buckets = Object.keys(inventory.summary.by_bucket)
  for (const bucket of buckets) {
    const entry = inventory.entries.find(x => x.bucket === bucket)
    assert.ok(entry, `Missing ${bucket} sample`)
    for (const download of [false, true]) {
      const response = await app.inject({ method: 'GET', url: url(entry, download) })
      assert.equal(response.statusCode, 200, `${bucket} response`)
      assert.equal(createHash('sha256').update(response.rawPayload).digest('hex'), entry.sha256, `${bucket} bytes`)
      assert.equal(response.headers['content-length'], String(entry.size), `${bucket} size`)
      assert.match(response.headers['content-disposition'], download || response.headers['content-type'] === 'application/octet-stream'
        ? /^attachment/ : /^inline/)
      checks.push(`${bucket}:${download ? 'download' : 'preview'}`)
    }
  }
  const photo = inventory.entries.find(x => x.bucket === 'employee-photos')
  assert.equal((await app.inject({ method: 'GET', url: '/api/files/unsigned.jpg' })).statusCode, 404)
  assert.equal((await app.inject({ method: 'GET', url: url(photo, false, Date.now() - 600_000) })).statusCode, 404)
  const missing = { ...photo, key: 'employee-photos/no-such-historical-object.jpg' }
  assert.equal((await app.inject({ method: 'GET', url: url(missing) })).statusCode, 404)
  console.log(`Phase 5 historical signed-file route: ${checks.length} byte checks, 3 error checks passed.`)
} finally {
  await app.close()
}
