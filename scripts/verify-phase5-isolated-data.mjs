// Read-only row-count comparison of the historical public data restored into
// the isolated Phase 5 DEV database. The backup CSV is never changed.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import pg from 'pg'

const root = fileURLToPath(new URL('../', import.meta.url))
dotenv.config({ path: join(root, '.env'), quiet: true })
assert.equal(process.argv.length, 5, 'Use --backup <local backup root> --isolated-dev')
assert.equal(process.argv[2], '--backup')
assert.equal(process.argv[4], '--isolated-dev')
const csv = await readFile(join(process.argv[3], 'database/source_table_counts.csv'), 'utf8')
const rows = csv.trim().split(/\r?\n/).slice(1).map(line => {
  const [table, count] = line.split(',')
  assert.match(table, /^[a-z][a-z0-9_]*$/)
  assert.match(count, /^\d+$/)
  return { table, expected: Number(count) }
})
assert.equal(rows.length, 172)
const password = process.env.DEV_SEED_ADMIN_PASSWORD ??
  (await readFile(join(root, 'database/private/admin-password.txt'), 'utf8')).trim()
const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432),
  database: 'armada_ass_phase5_dev', user: 'postgres', password })
await db.connect()
try {
  const identity = (await db.query('SELECT current_database() AS name, current_user AS role')).rows[0]
  assert.deepEqual(identity, { name: 'armada_ass_phase5_dev', role: 'postgres' })
  const mismatches = []
  let total = 0
  for (const row of rows) {
    const actual = Number((await db.query(`SELECT count(*)::bigint AS n FROM public."${row.table}"`)).rows[0].n)
    total += actual
    if (actual !== row.expected) mismatches.push({ table: row.table, expected: row.expected, actual })
  }
  console.log(JSON.stringify({ database: identity.name, tables_compared: rows.length,
    rows_compared: total, count_mismatches: mismatches.length }))
  assert.equal(mismatches.length, 0, JSON.stringify(mismatches))
} finally { await db.end() }
