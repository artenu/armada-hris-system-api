import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const migrationsDir = fileURLToPath(new URL('../database/migrations/', import.meta.url))
const devGuard = /current_database\(\)\s*<>\s*'armada_ass_dev'/g
const stagingGuard = /current_database\(\)\s*NOT IN\s*\(\s*'armada_ass_dev'\s*,\s*'armada_ass_staging'\s*\)/g

export const sha256 = value => createHash('sha256').update(value).digest('hex')

export function prepareProductionMigration(filename, source) {
  if (!/^\d{3}_[a-z0-9_]+\.sql$/.test(filename)) throw new Error(`Invalid migration filename: ${filename}`)
  let sql = source
  const guarded = Number(filename.slice(0, 3)) >= 6
  if (guarded) {
    const matches = [...sql.matchAll(devGuard), ...sql.matchAll(stagingGuard)]
    if (matches.length !== 1) throw new Error(`${filename}: expected exactly one database guard`)
    sql = sql.replace(devGuard, "current_database() <> 'armada_ass_prod'")
      .replace(stagingGuard, "current_database() <> 'armada_ass_prod'")
  }
  if (/current_database\(\)/.test(sql) && /current_database\(\)\s*(?:<>|NOT IN)\s*'armada_ass_dev'/.test(sql)) {
    throw new Error(`${filename}: development guard remains`)
  }
  sql = sql.replace(/\barmada_app_dev\b/g, 'armada_app_prod')
  const begin = [...sql.matchAll(/^BEGIN;\s*$/gm)]
  const commit = [...sql.matchAll(/^COMMIT;\s*$/gm)]
  if (begin.length !== commit.length || begin.length > 1 || (begin.length === 1 && !sql.trimEnd().endsWith('COMMIT;'))) {
    throw new Error(`${filename}: unsupported transaction structure`)
  }
  if (begin.length === 1) sql = sql.replace(/^BEGIN;\s*$/m, '').replace(/^COMMIT;\s*$/m, '')
  return { filename, sourceHash: sha256(source), executionHash: sha256(sql), sql }
}

export async function productionMigrations() {
  const filenames = (await readdir(migrationsDir)).filter(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort()
  if (filenames.length < 33 || filenames.some((name, index) => Number(name.slice(0, 3)) !== index + 1)) {
    throw new Error('Expected contiguous migrations from 001 (at least through 033)')
  }
  return Promise.all(filenames.map(async filename =>
    prepareProductionMigration(filename, await readFile(join(migrationsDir, filename), 'utf8'))))
}
