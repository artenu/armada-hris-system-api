// M2 Phase B: download every Supabase Storage object (physical files, read-only API
// calls only) and reconcile them with the storage.objects metadata captured in the
// same M2 database snapshot. Files are written once ('wx'); nothing is overwritten.
// A second listing after the download detects objects that changed concurrently.
// The verified tree is packed into an AES-256 gpg archive and made read-only.
//
// Key: SUPABASE_SECRET_KEY (service_role or sb_secret_) from the environment only.
// --api-base is for the local mock self-test and only accepts http://127.0.0.1:<port>.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { digestFile, parseArgs, workRoot } from './m2-lib.mjs'

const args = parseArgs(process.argv.slice(2), ['--work-root', '--project-ref', '--snapshot', '--passphrase-file',
  '--api-base', '--concurrency'], ['--discard-plaintext'])
const root = await workRoot(args.value('--work-root'))
const ref = args.value('--project-ref') ?? ''
if (!/^[a-z0-9]{20}$/.test(ref)) throw new Error('--project-ref required')
const apiBase = args.value('--api-base') ?? `https://${ref}.supabase.co`
if (apiBase !== `https://${ref}.supabase.co` && !/^http:\/\/127\.0\.0\.1:\d+$/.test(apiBase)) throw new Error('Invalid --api-base')
const key = process.env.SUPABASE_SECRET_KEY ?? ''
if (key.length < 20) throw new Error('SUPABASE_SECRET_KEY must be set in the environment')
const passphrase = args.value('--passphrase-file')
if (!passphrase || !(await stat(passphrase).catch(() => null))?.isFile()) throw new Error('--passphrase-file required')
const snapshotDir = args.value('--snapshot') ?? ''
const snapshot = JSON.parse(await readFile(join(snapshotDir, 'manifest.json'), 'utf8'))
if (snapshot.result !== 'PASS' || snapshot.project_ref !== ref) throw new Error('Snapshot manifest must be a PASS for this project')
const recorded = JSON.parse(await readFile(join(snapshotDir, 'storage-objects.json'), 'utf8'))
if (!Array.isArray(recorded)) throw new Error('Snapshot has no readable storage.objects list')
const concurrency = Number(args.value('--concurrency') ?? 4)

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')
const outDir = join(root, 'storage', `${apiBase.startsWith('http://127.0.0.1') ? 'mock-' : ''}${ref}-${stamp}`)
if (await stat(outDir).catch(() => null)) throw new Error('Storage backup directory exists; never overwritten')
const objectDir = join(outDir, 'objects')
await mkdir(objectDir, { recursive: true })
const headers = { apikey: key, Authorization: `Bearer ${key}` }
const PAGE = Number(process.env.M2_STORAGE_PAGE ?? 1000) // overridable only to exercise paging in the self-test

async function api(path, init = {}) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(`${apiBase}/storage/v1${path}`, { ...init, headers: { ...headers, ...init.headers } })
      .catch(error => ({ ok: false, status: 0, error }))
    if (response.ok || attempt === 3 || (response.status && response.status < 500 && response.status !== 429)) return response
    await new Promise(resolve => setTimeout(resolve, 1000 * attempt))
  }
}
const segment = name => name.split('/').map(encodeURIComponent).join('/')

async function listAll() {
  const response = await api('/bucket')
  if (!response.ok) throw new Error(`Bucket listing failed: HTTP ${response.status}`)
  const buckets = await response.json()
  const objects = new Map()
  async function walk(bucket, prefix) {
    for (let offset = 0; ; offset += PAGE) {
      const page = await api(`/object/list/${encodeURIComponent(bucket)}`, { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prefix, limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } }) })
      if (!page.ok) throw new Error(`Object listing failed for a bucket: HTTP ${page.status}`)
      const entries = await page.json()
      for (const entry of entries) {
        const name = `${prefix}${entry.name}`
        if (entry.id === null) await walk(bucket, `${name}/`)
        else objects.set(`${bucket}/${name}`, { bucket, name, id: entry.id, updated_at: entry.updated_at,
          size: Number(entry.metadata?.size ?? entry.metadata?.contentLength), etag: entry.metadata?.eTag ?? null })
      }
      if (entries.length < PAGE) break
    }
  }
  for (const bucket of buckets) await walk(bucket.id ?? bucket.name, '')
  return { buckets: buckets.map(b => ({ id: b.id, name: b.name, public: b.public })), objects }
}

// Windows-safe local path that still preserves bucket/key; unusual names are percent-encoded.
function localPath(bucket, name) {
  const safe = part => {
    let encoded = part.replace(/[<>:"|?*%\\\x00-\x1f]/g, char => `%${char.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`)
    if (/[. ]$/.test(encoded)) encoded = `${encoded.slice(0, -1)}%${encoded.at(-1).charCodeAt(0).toString(16).toUpperCase()}`
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(encoded)) encoded = `%${encoded.charCodeAt(0).toString(16).toUpperCase()}${encoded.slice(1)}`
    if (!encoded || encoded === '.' || encoded === '..') throw new Error('Unsafe object path segment')
    return encoded
  }
  return [bucket, ...name.split('/')].map(safe).join('/')
}
const md5Etag = etag => {
  const value = String(etag ?? '').replace(/^W\//, '').replace(/^"|"$/g, '').toLowerCase()
  return /^[a-f0-9]{32}$/.test(value) ? value : null
}

const first = await listAll()
const snapshotObjects = new Map(recorded.map(o => [`${o.bucket}/${o.name}`, o]))
const wanted = [...new Set([...snapshotObjects.keys(), ...first.objects.keys()])].sort()
const entries = []
let cursor = 0
async function worker() {
  while (cursor < wanted.length) {
    const id = wanted[cursor++]
    const meta = snapshotObjects.get(id), listed = first.objects.get(id)
    const bucket = meta?.bucket ?? listed.bucket, name = meta?.name ?? listed.name
    const entry = { bucket, name, local_path: localPath(bucket, name), in_snapshot: Boolean(meta), listed: Boolean(listed),
      snapshot_size: meta ? Number(meta.size) : null, snapshot_etag: meta?.etag ?? null, problems: [] }
    entries.push(entry)
    const response = await api(`/object/authenticated/${encodeURIComponent(bucket)}/${segment(name)}`)
    if (!response.ok) {
      entry.http_status = response.status
      entry.problems.push(response.status === 404 || response.status === 400 ? 'missing_in_storage' : 'inaccessible')
      await response.body?.cancel?.()
      continue
    }
    const target = join(objectDir, ...entry.local_path.split('/'))
    await mkdir(join(target, '..'), { recursive: true })
    const sha = createHash('sha256'), md5 = createHash('md5')
    let bytes = 0
    const meter = new Transform({ transform(chunk, _, done) { sha.update(chunk); md5.update(chunk); bytes += chunk.length; done(null, chunk) } })
    try {
      await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(target, { flags: 'wx' }))
    } catch (error) {
      if (error.code === 'EEXIST') { entry.problems.push('local_path_collision'); continue }
      await rm(target, { force: true }) // only our own partial file
      entry.problems.push('download_failed')
      continue
    }
    Object.assign(entry, { size: bytes, sha256: sha.digest('hex'), md5: md5.digest('hex'),
      http_etag: response.headers.get('etag'), content_type: response.headers.get('content-type') })
    const expectedLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(expectedLength) && expectedLength !== bytes) entry.problems.push('truncated_download')
    if (meta && entry.snapshot_size !== bytes) entry.problems.push('size_differs_from_snapshot')
    const recordedMd5 = md5Etag(meta?.etag)
    if (recordedMd5 && recordedMd5 !== entry.md5) entry.problems.push('checksum_differs_from_snapshot')
    if (!meta) entry.problems.push('new_since_snapshot')
  }
}
await Promise.all(Array.from({ length: concurrency }, worker))

// Second listing: anything that moved while we were downloading is recorded, not hidden.
const second = await listAll()
for (const entry of entries) {
  const id = `${entry.bucket}/${entry.name}`
  const [a, b] = [first.objects.get(id), second.objects.get(id)]
  if (Boolean(a) !== Boolean(b) || (a && (a.etag !== b.etag || a.updated_at !== b.updated_at || a.size !== b.size))) {
    entry.problems.push('changed_during_backup')
  }
}
for (const id of second.objects.keys()) {
  if (!first.objects.has(id) && !snapshotObjects.has(id)) {
    const o = second.objects.get(id)
    entries.push({ bucket: o.bucket, name: o.name, in_snapshot: false, listed: false, problems: ['appeared_during_backup'] })
  }
}
entries.sort((x, y) => `${x.bucket}/${x.name}`.localeCompare(`${y.bucket}/${y.name}`))

// Encrypted, immutable archive of the verified tree.
const files = []
async function walk(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.isDirectory()) await walk(join(dir, item.name))
    else files.push(join(dir, item.name))
  }
}
await walk(objectDir)
const archive = join(outDir, 'storage-objects.tar.gpg')
const tarBin = process.env.TAR_BIN || (process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar')
const tar = spawn(tarBin, ['-c', '-f', '-', '-C', outDir, 'objects'], { stdio: ['ignore', 'pipe', 'pipe'] })
const gpg = spawn(process.env.GPG_BIN || 'gpg', ['--batch', '--pinentry-mode', 'loopback', '--passphrase-file', passphrase,
  '--symmetric', '--cipher-algo', 'AES256', '--s2k-digest-algo', 'SHA512', '--output', archive], { stdio: ['pipe', 'ignore', 'pipe'] })
const tarHash = createHash('sha256')
tar.stdout.on('data', chunk => tarHash.update(chunk))
const exited = proc => new Promise((resolve, reject) => { proc.on('error', reject); proc.on('exit', resolve) })
const [tarCode, gpgCode] = await Promise.all([exited(tar), exited(gpg), pipeline(tar.stdout, gpg.stdin)])
if (tarCode !== 0 || gpgCode !== 0) throw new Error(`tar/gpg failed (${tarCode}/${gpgCode})`)

const count = problem => entries.filter(e => e.problems.includes(problem)).length
const summary = {
  snapshot_objects: snapshotObjects.size, listed_objects: first.objects.size, listed_after: second.objects.size,
  downloaded: entries.filter(e => e.sha256).length, files_on_disk: files.length,
  bytes: entries.reduce((sum, e) => sum + (e.size ?? 0), 0),
  missing_in_storage: count('missing_in_storage'), inaccessible: count('inaccessible'), download_failed: count('download_failed'),
  truncated_download: count('truncated_download'), size_differs_from_snapshot: count('size_differs_from_snapshot'),
  checksum_differs_from_snapshot: count('checksum_differs_from_snapshot'), new_since_snapshot: count('new_since_snapshot'),
  changed_during_backup: count('changed_during_backup'), appeared_during_backup: count('appeared_during_backup'),
  local_path_collision: count('local_path_collision'),
  encoded_paths: entries.filter(e => e.local_path && e.local_path !== `${e.bucket}/${e.name}`).length,
  by_bucket: entries.reduce((sum, e) => {
    const b = sum[e.bucket] ??= { objects: 0, bytes: 0 }
    if (e.sha256) { b.objects++; b.bytes += e.size }
    return sum
  }, {})
}
const manifest = { tool: 'm2-storage-backup', project_ref: ref, api_base: apiBase, snapshot: snapshotDir,
  snapshot_time: snapshot.snapshot?.snapshot_time, started: stamp, finished_at: new Date().toISOString(),
  buckets: first.buckets, archive: { file: 'storage-objects.tar.gpg', tar_sha256: tarHash.digest('hex'),
    ciphertext_sha256: (await digestFile(archive)).sha256 }, summary,
  objects: entries.map(({ in_snapshot, listed, ...e }) => ({ ...e, in_snapshot, listed })) }
manifest.result = summary.downloaded === files.length && !summary.missing_in_storage && !summary.inaccessible
  && !summary.download_failed && !summary.truncated_download && !summary.size_differs_from_snapshot
  && !summary.checksum_differs_from_snapshot && !summary.changed_during_backup && !summary.appeared_during_backup
  && !summary.local_path_collision ? 'PASS' : 'ATTENTION'
await writeFile(join(outDir, 'storage-manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' })
await writeFile(join(outDir, 'SHA256SUMS'), `${manifest.archive.ciphertext_sha256}  storage-objects.tar.gpg\n${
  (await digestFile(join(outDir, 'storage-manifest.json'))).sha256}  storage-manifest.json\n`, { flag: 'wx' })
if (args.flag('--discard-plaintext')) await rm(objectDir, { recursive: true, force: true })
for (const path of [archive, join(outDir, 'storage-manifest.json'), join(outDir, 'SHA256SUMS'),
  ...(args.flag('--discard-plaintext') ? [] : files)]) await chmod(path, 0o444)
console.log(JSON.stringify({ result: manifest.result, out: outDir, summary, archive: manifest.archive }, null, 1))
if (manifest.result !== 'PASS') process.exitCode = 1
