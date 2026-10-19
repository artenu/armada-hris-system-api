// M2 Phase B self-test: runs m2-storage-backup.mjs against a local mock of the
// Supabase Storage API (127.0.0.1 only) that serves the 2026-10-02 baseline objects
// read-only, with injected faults: one missing object, one altered object, two new
// objects (one with a Windows-unsafe name), and one object that changes between the
// two listings. Asserts that every fault is reported and every clean file verifies.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, workRoot } from './m2-lib.mjs'

const args = parseArgs(process.argv.slice(2), ['--work-root', '--snapshot', '--backup', '--passphrase-file', '--inventory'])
const root = await workRoot(args.value('--work-root'))
const snapshot = args.value('--snapshot')
const recorded = JSON.parse(await readFile(join(snapshot, 'storage-objects.json'), 'utf8'))
const inventory = new Map(JSON.parse(await readFile(args.value('--inventory'), 'utf8')).entries.map(e => [e.key, e.sha256]))
const objectRoot = join(args.value('--backup'), 'storage', 'objects')
const md5 = bytes => createHash('md5').update(bytes).digest('hex')

const store = new Map()
for (const o of recorded) {
  store.set(`${o.bucket}/${o.name}`, { bucket: o.bucket, name: o.name, id: o.id, updated_at: o.updated_at,
    file: join(objectRoot, o.bucket, ...o.name.split('/')), size: Number(o.size), etag: o.etag })
}
const keys = [...store.keys()].sort()
const [missingKey, alteredKey, movingKey] = [keys[0], keys[1], keys[2]]
store.delete(missingKey)
const altered = store.get(alteredKey)
altered.bytes = Buffer.concat([await readFile(altered.file), Buffer.from('M2')])
altered.size = altered.bytes.length
altered.etag = `"${md5(altered.bytes)}"`
for (const [bucket, name, text] of [['training-materials', 'm2-new/new-file.txt', 'm2 new object'],
  ['office-vehicle-photos', 'm2-odd/odd:name .jpg', 'm2 odd name']]) {
  const bytes = Buffer.from(text)
  store.set(`${bucket}/${name}`, { bucket, name, id: crypto.randomUUID(), updated_at: new Date().toISOString(), bytes,
    size: bytes.length, etag: `"${md5(bytes)}"` })
}
const testKey = `sb_secret_${randomBytes(18).toString('hex')}`
let listingRound = 0

const server = createServer(async (req, res) => {
  if (req.headers.apikey !== testKey) { res.writeHead(401).end(); return }
  const url = new URL(req.url, 'http://127.0.0.1')
  if (req.method === 'GET' && url.pathname === '/storage/v1/bucket') {
    listingRound++
    const buckets = [...new Set([...store.values()].map(o => o.bucket))].sort()
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(buckets.map(id => ({ id, name: id, public: false }))))
    return
  }
  const list = /^\/storage\/v1\/object\/list\/([^/]+)$/.exec(url.pathname)
  if (req.method === 'POST' && list) {
    let body = ''
    for await (const chunk of req) body += chunk
    const { prefix, limit, offset } = JSON.parse(body)
    const bucket = decodeURIComponent(list[1])
    const children = new Map()
    for (const o of store.values()) {
      if (o.bucket !== bucket || !o.name.startsWith(prefix)) continue
      const rest = o.name.slice(prefix.length), [head, ...tail] = rest.split('/')
      if (tail.length) children.set(head, { name: head, id: null, metadata: null })
      else {
        const moved = `${o.bucket}/${o.name}` === movingKey && listingRound > 1
        children.set(head, { name: head, id: o.id, updated_at: moved ? '2026-10-19T00:00:00Z' : o.updated_at,
          metadata: { size: o.size, eTag: o.etag } })
      }
    }
    const page = [...children.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(offset, offset + limit)
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(page))
    return
  }
  const get = /^\/storage\/v1\/object\/authenticated\/([^/]+)\/(.+)$/.exec(url.pathname)
  if (req.method === 'GET' && get) {
    const o = store.get(`${decodeURIComponent(get[1])}/${get[2].split('/').map(decodeURIComponent).join('/')}`)
    if (!o) { res.writeHead(400, { 'content-type': 'application/json' }).end('{"statusCode":"404","error":"not_found"}'); return }
    const bytes = o.bytes ?? await readFile(o.file)
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length, etag: o.etag }).end(bytes)
    return
  }
  res.writeHead(404).end()
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port

const child = spawn(process.execPath, [fileURLToPath(new URL('m2-storage-backup.mjs', import.meta.url)), '--work-root', root,
  '--project-ref', 'ixydwqxwxchfazuajuit', '--snapshot', snapshot, '--passphrase-file', args.value('--passphrase-file'),
  '--api-base', `http://127.0.0.1:${port}`, '--discard-plaintext'], { env: { ...process.env, SUPABASE_SECRET_KEY: testKey, M2_STORAGE_PAGE: '7' },
  stdio: ['ignore', 'pipe', 'pipe'] })
let out = '', err = ''
child.stdout.on('data', chunk => { out += chunk })
child.stderr.on('data', chunk => { err += chunk })
const code = await new Promise(resolve => child.on('exit', resolve))
server.close()
assert.equal(code, 1, `backup must flag injected faults: ${err.slice(0, 500)}`)
const result = JSON.parse(out)
const manifest = JSON.parse(await readFile(join(result.out, 'storage-manifest.json'), 'utf8'))
const s = manifest.summary
assert.equal(result.result, 'ATTENTION')
assert.equal(s.snapshot_objects, recorded.length)
assert.equal(s.missing_in_storage, 1)
assert.equal(s.checksum_differs_from_snapshot, 1)
assert.equal(s.size_differs_from_snapshot, 1)
assert.equal(s.new_since_snapshot, 2)
assert.equal(s.changed_during_backup, 1)
assert.equal(s.downloaded, recorded.length - 1 + 2)
assert.equal(s.files_on_disk, s.downloaded)
assert.equal(s.encoded_paths, 1)
const flagged = key => manifest.objects.find(o => `${o.bucket}/${o.name}` === key).problems
assert.deepEqual(flagged(missingKey), ['missing_in_storage'])
assert.ok(flagged(alteredKey).includes('checksum_differs_from_snapshot'))
assert.deepEqual(flagged(movingKey), ['changed_during_backup'])
let verified = 0
for (const o of manifest.objects) {
  if (!o.sha256 || !inventory.has(`${o.bucket}/${o.name}`) || o.problems.length) continue
  assert.equal(o.sha256, inventory.get(`${o.bucket}/${o.name}`), `sha256 ${o.bucket}/${o.name}`)
  verified++
}
assert.equal(verified, recorded.length - 3) // missing, altered and moving objects carry faults
console.log(JSON.stringify({ storage_selftest: 'PASS', out: result.out, summary: { ...s, by_bucket: undefined },
  clean_objects_matching_baseline_sha256: verified, archive: manifest.archive }, null, 1))
