import { createHmac, timingSafeEqual } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, writeFile, unlink, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { env } from '../config/env.js'

// Storage boundary for Phase 2 file workflows. Business metadata stays in
// PostgreSQL; binaries live behind a provider. DEV uses the local filesystem;
// the production provider (NAS) is configured in Phase 5.
export const BUCKETS = new Set(['training-materials', 'dinas-files', 'fleet-asset-docs', 'office-vehicle-photos'])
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
    async remove(bucket, objectPath) {
      try { await unlink(locate(bucket, objectPath)) } catch (error) {
        if (error?.code !== 'ENOENT') throw error
      }
    }
  }
}

const backendRoot = fileURLToPath(new URL('../../', import.meta.url))
const localRoot = env.STORAGE_LOCAL_ROOT
  ? (isAbsolute(env.STORAGE_LOCAL_ROOT) ? env.STORAGE_LOCAL_ROOT : join(backendRoot, env.STORAGE_LOCAL_ROOT))
  : join(backendRoot, 'storage')
export const storage = createLocalProvider(localRoot)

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
