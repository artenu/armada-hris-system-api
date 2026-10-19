import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const migrationsDir = fileURLToPath(new URL('../database/migrations/', import.meta.url))
const devGuard = /current_database\(\)\s*<>\s*'armada_ass_dev'/g
const stagingGuard = /current_database\(\)\s*NOT IN\s*\(\s*'armada_ass_dev'\s*,\s*'armada_ass_staging'\s*\)/g

export const sha256 = value => createHash('sha256').update(value).digest('hex')

// Line endings are normalized to LF before hashing and execution, so the same migration
// content verifies and runs identically from any checkout (Git stores LF; core.autocrlf
// may write CRLF). Ledger rows recorded earlier hold hashes of the checkout's raw bytes;
// they stay valid only for the LF or CRLF rendering of exactly this content, so any other
// change to a migration is still rejected.
export const canonicalText = text => text.replace(/\r\n/g, '\n')
const crlfText = text => canonicalText(text).replace(/\n/g, '\r\n')

export function baselineHashes(text) {
  return { recorded: sha256(canonicalText(text)), accepted: [sha256(canonicalText(text)), sha256(crlfText(text))] }
}

export const ledgerMatches = (migration, row) => Boolean(row)
  && migration.acceptedSourceHashes.includes(row.source_sha256)
  && migration.acceptedExecutionHashes.includes(row.execution_sha256)

export function prepareProductionMigration(filename, source) {
  const canonical = canonicalText(source)
  const legacy = crlfText(source)
  const sql = transformForProduction(filename, canonical)
  return { filename, sourceHash: sha256(canonical), executionHash: sha256(sql), sql,
    acceptedSourceHashes: [sha256(canonical), sha256(legacy)],
    acceptedExecutionHashes: [sha256(sql), sha256(transformForProduction(filename, legacy))] }
}

function transformForProduction(filename, source) {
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
  return sql
}

export async function productionMigrations() {
  const filenames = (await readdir(migrationsDir)).filter(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort()
  if (filenames.length < 33 || filenames.some((name, index) => Number(name.slice(0, 3)) !== index + 1)) {
    throw new Error('Expected contiguous migrations from 001 (at least through 033)')
  }
  return Promise.all(filenames.map(async filename =>
    prepareProductionMigration(filename, await readFile(join(migrationsDir, filename), 'utf8'))))
}
