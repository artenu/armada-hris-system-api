import { createHmac, timingSafeEqual } from 'node:crypto'
import { createReadStream, constants } from 'node:fs'
import { access, copyFile, mkdir, readFile, writeFile, unlink, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { env } from '../config/env.js'

// Keep legacy bucket keys stable while moving binaries behind a mounted
// filesystem. Business metadata and access decisions remain in PostgreSQL.
export const BUCKETS = new Set([
  'training-materials', 'dinas-files', 'fleet-asset-docs',
  'office-vehicle-photos', 'employee-photos', 'announcement-files',
  'payroll-accountability-files', 'employee-avatars', 'fleet-inspection-photos'
])
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/

export class StorageError extends Error {
  constructor(code) { super(code); this.code = code }
}

export function assertObjectPath(bucket, objectPath) {
  if (!BUCKETS.has(bucket) || typeof objectPath !== 'string' || objectPath.length > 500) throw new StorageError('INVALID_OBJECT_PATH')
  const segments = objectPath.split('/')
  if (!segments.length || segments.some(segment => !SEGMENT.test(segment) || segment.includes('..'))) throw new StorageError('INVALID_OBJECT_PATH')
  return objectPath
}

// Matches the legacy client-side naming (`<prefix>/<ms>_<sanitized name>`).
export function safeFileName(name) {
  const cleaned = String(name).replace(/[^A-Za-z0-9._-]+/g, '_').replace(/\.{2,}/g, '.').replace(/^[._-]+/, '').slice(-150)
  return cleaned || 'file'
}

export function createLocalProvider(root) {
  const base = resolve(root)
  const locate = (bucket, objectPath) => {
    const target = resolve(base, bucket, ...assertObjectPath(bucket, objectPath).split('/'))
    if (!target.startsWith(base + sep)) throw new StorageError('INVALID_OBJECT_PATH')
    return target
  }
  return {
    async put(bucket, objectPath, buffer) {
      const target = locate(bucket, objectPath)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, buffer, { flag: 'wx' })
    },
    async open(bucket, objectPath) {
      const target = locate(bucket, objectPath)
      try {
        const info = await stat(target)
        if (!info.isFile()) throw new StorageError('OBJECT_NOT_FOUND')
        return { size: info.size, stream: createReadStream(target) }
      } catch (error) {
        if (error instanceof StorageError) throw error
        throw new StorageError('OBJECT_NOT_FOUND')
      }
    },
    async metadata(bucket, objectPath) {
      try {
        const info = await stat(locate(bucket, objectPath))
        if (!info.isFile()) throw new StorageError('OBJECT_NOT_FOUND')
        return { size: info.size, modifiedAt: info.mtime.toISOString() }
      } catch (error) {
        if (error instanceof StorageError) throw error
        if (error?.code === 'ENOENT') throw new StorageError('OBJECT_NOT_FOUND')
        throw error
      }
    },
    async exists(bucket, objectPath) {
      try { await this.metadata(bucket, objectPath); return true }
      catch (error) { if (error instanceof StorageError && error.code === 'OBJECT_NOT_FOUND') return false; throw error }
    },
    async move(bucket, from, to) {
      const source = locate(bucket, from), target = locate(bucket, to)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(source, target, constants.COPYFILE_EXCL)
      await unlink(source)
    },
    async health() {
      try {
        const info = await stat(base)
        if (!info.isDirectory()) return { status: 'error', reason: 'ROOT_NOT_DIRECTORY' }
        await access(base, constants.R_OK | constants.W_OK)
        return { status: 'ok' }
      } catch { return { status: 'error', reason: 'ROOT_UNAVAILABLE' } }
    },
    async remove(bucket, objectPath) {
      try { await unlink(locate(bucket, objectPath)) } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    },
    async delete(bucket, objectPath) { return this.remove(bucket, objectPath) }
  }
}

export function createNasProvider(root, volumeId) {
  if (!isAbsolute(root) || typeof volumeId !== 'string' || volumeId.length < 8) throw new StorageError('STORAGE_NOT_CONFIGURED')
  const mounted = createLocalProvider(root)
  const marker = join(root, '.armada-ass-nas-volume')
  const check = async () => {
    try {
      const actual = (await readFile(marker, 'utf8')).trim()
      if (actual !== volumeId) throw new Error('Volume mismatch')
    } catch { throw new StorageError('STORAGE_UNAVAILABLE') }
  }
  return {
    async health() { try { await check(); return mounted.health() } catch { return { status: 'error', reason: 'NAS_UNAVAILABLE' } } },
    async put(...args) { await check(); return mounted.put(...args) },
    async open(...args) { await check(); return mounted.open(...args) },
    async metadata(...args) { await check(); return mounted.metadata(...args) },
    async exists(...args) { await check(); return mounted.exists(...args) },
    async move(...args) { await check(); return mounted.move(...args) },
    async remove(...args) { await check(); return mounted.remove(...args) },
    async delete(...args) { await check(); return mounted.delete(...args) }
  }
}

const backendRoot = fileURLToPath(new URL('../../', import.meta.url))
const localRoot = env.STORAGE_LOCAL_ROOT
  ? (isAbsolute(env.STORAGE_LOCAL_ROOT) ? env.STORAGE_LOCAL_ROOT : join(backendRoot, env.STORAGE_LOCAL_ROOT))
  : join(backendRoot, 'storage')
export const storage = env.STORAGE_DRIVER === 'nas'
  ? createNasProvider(env.STORAGE_NAS_ROOT, env.STORAGE_NAS_VOLUME_ID)
  : createLocalProvider(localRoot)

function signingKey() {
  if (env.STORAGE_SIGNING_SECRET) return env.STORAGE_SIGNING_SECRET
  if (!env.JWT_ACCESS_SECRET) throw new StorageError('STORAGE_NOT_CONFIGURED')
  return createHmac('sha256', env.JWT_ACCESS_SECRET).update('armada-storage-link-v1').digest()
}

// Short-lived capability link, equivalent to the legacy storage signed URLs.
export function signObjectLink({ bucket, path, fileName, contentType, ttlSeconds, download = false }, now = Date.now(), key = signingKey()) {
  assertObjectPath(bucket, path)
  const payload = Buffer.from(JSON.stringify({ b: bucket, p: path, n: String(fileName ?? '').slice(0, 200),
    t: String(contentType ?? '').slice(0, 100), e: Math.floor(now / 1000) + ttlSeconds, ...(download ? { d: 1 } : {}) })).toString('base64url')
  return payload + '.' + createHmac('sha256', key).update(payload).digest('base64url')
}

export function verifyObjectLink(token, now = Date.now(), key = signingKey()) {
  const match = /^([A-Za-z0-9_-]{1,2000})\.([A-Za-z0-9_-]{43})$/.exec(token ?? '')
  if (!match) return null
  const expected = createHmac('sha256', key).update(match[1]).digest()
  const actual = Buffer.from(match[2], 'base64url')
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null
  try {
    const value = JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8'))
    if (typeof value.e !== 'number' || value.e * 1000 < now) return null
    assertObjectPath(value.b, value.p)
    return { bucket: value.b, path: value.p, fileName: value.n, contentType: value.t, ...(value.d === 1 ? { download: true } : {}) }
  } catch { return null }
}
