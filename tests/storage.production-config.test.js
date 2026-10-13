import { describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const check = overrides => spawnSync(process.execPath, ['--input-type=module', '-e',
  "import './src/config/env.js'"], { cwd: root, encoding: 'utf8', env: {
    ...process.env, NODE_ENV: 'production', DB_HOST: '127.0.0.1', DB_NAME: 'example',
    DB_USER: 'example', DB_PASSWORD: 'example', FRONTEND_ORIGIN: 'https://example.test',
    STORAGE_DRIVER: 'local', STORAGE_LOCAL_ROOT: join(tmpdir(), 'ass-storage-primary'),
    ...overrides
  } })

describe('production storage configuration', () => {
  it('accepts a dedicated absolute local primary', () => {
    expect(check({}).status).toBe(0)
  })

  it('rejects relative, missing, or release-local production storage', () => {
    for (const rootPath of ['./storage', '', resolve(root, 'storage')]) {
      expect(check({ STORAGE_LOCAL_ROOT: rootPath }).status).not.toBe(0)
    }
  })

  it('preserves the existing NAS primary option', () => {
    expect(check({ STORAGE_DRIVER: 'nas', STORAGE_NAS_ROOT: join(tmpdir(), 'ass-nas'),
      STORAGE_NAS_VOLUME_ID: 'sample-volume-id' }).status).toBe(0)
  })
})
