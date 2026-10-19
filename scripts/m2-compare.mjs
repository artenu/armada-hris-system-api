// M2 Phase C: three-way comparison of baseline A, fresh Supabase source B, and ASS
// Production C, each restored into its own m2_* database on the isolated cluster.
// Read-only. Rows are matched by primary key and compared with canonical row
// fingerprints over the columns every side shares. Timestamps never resolve a
// conflict; they only mark rows touched inside the baseline's inconsistent window.
import { stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { arrayExpr, fingerprintExpr, isolatedCluster, keyExpr, parseArgs, qualified, valueExpr, workRoot } from './m2-lib.mjs'
import { CONFLICTS, NOT_MIGRATED, PRODUCTION_ONLY } from './m2-merge-policy.mjs'

const args = parseArgs(process.argv.slice(2), ['--work-root', '--port', '--cluster-id', '--baseline', '--source',
  '--production', '--label', '--window', '--margin-minutes'])
const root = await workRoot(args.value('--work-root'))
const cluster = await isolatedCluster(root, { port: args.value('--port'), clusterId: args.value('--cluster-id') })
const label = args.value('--label') ?? ''
if (!/^[a-z0-9_-]+$/.test(label)) throw new Error('--label [a-z0-9_-] required')
// Baseline archives: public 16:43:18, last 17:24:01 Asia/Jakarta on 2026-10-02.
const [windowStart, windowEnd] = (args.value('--window') ?? '2026-10-02T09:43:18Z/2026-10-02T10:24:01Z')
  .split('/').map(Date.parse)
const margin = Number(args.value('--margin-minutes') ?? 15) * 60_000
if (!(windowStart <= windowEnd) || !Number.isFinite(margin)) throw new Error('Invalid --window')
const summaryPath = join(root, 'reports', `compare-${label}.json`)
const detailPath = join(root, 'reports', `compare-${label}-detail.json`)
for (const path of [summaryPath, detailPath]) {
  if (await stat(path).catch(() => null)) throw new Error(`${path} exists; never overwritten`)
}

const SCHEMAS = ['public', 'auth', 'storage', 'supabase_migrations']
const names = { a: args.value('--baseline'), b: args.value('--source'), c: args.value('--production') }
const db = {}
for (const [side, name] of Object.entries(names)) {
  db[side] = await cluster.connect(name, { readOnly: true })
  await db[side].query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
}

async function catalog(client) {
  const tables = new Map()
  const { rows: columns } = await client.query(`SELECT n.nspname AS schema, c.relname AS table, a.attname AS column,
      format_type(a.atttypid, a.atttypmod) AS type, a.atttypid::regtype::text AS base,
      a.attgenerated <> '' AS generated, a.attnotnull AND NOT a.atthasdef AND a.attidentity = '' AS required,
      pg_get_expr(d.adbin, d.adrelid) AS default_expr
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE c.relkind IN ('r','p') AND n.nspname = ANY($1) AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY 1, 2, a.attnum`, [SCHEMAS])
  for (const row of columns) {
    const name = `${row.schema}.${row.table}`
    if (!tables.has(name)) tables.set(name, { schema: row.schema, table: row.table, columns: new Map(), key: null, uniques: [] })
    tables.get(name).columns.set(row.column, row)
  }
  const { rows: keys } = await client.query(`SELECT n.nspname AS schema, c.relname AS table,
      array_agg(a.attname::text ORDER BY k.ord) AS columns
    FROM pg_constraint p JOIN pg_class c ON c.oid=p.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN unnest(p.conkey) WITH ORDINALITY k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.attnum
    WHERE p.contype='p' AND n.nspname = ANY($1) GROUP BY 1, 2`, [SCHEMAS])
  for (const row of keys) tables.get(`${row.schema}.${row.table}`).key = row.columns
  const { rows: uniques } = await client.query(`SELECT n.nspname AS schema, c.relname AS table, ci.relname AS name,
      ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, true) FROM generate_series(1, i.indnkeyatts) k) AS exprs,
      pg_get_expr(i.indpred, i.indrelid, true) AS predicate, i.indnullsnotdistinct AS nulls_not_distinct
    FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_class ci ON ci.oid=i.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE i.indisunique AND NOT i.indisprimary AND n.nspname = ANY($1)`, [SCHEMAS])
  for (const row of uniques) tables.get(`${row.schema}.${row.table}`).uniques.push(row)
  return tables
}
const cat = { a: await catalog(db.a), b: await catalog(db.b), c: await catalog(db.c) }


async function rows(side, info, key, columns, targetTypes, { keys } = {}) {
  const exprs = columns.map(name => valueExpr(info.columns.get(name), targetTypes?.get(name)))
  const sql = `SELECT ${keyExpr(key)} AS k, ${fingerprintExpr(exprs)} AS f${keys ? `, ${arrayExpr(exprs)} AS v` : ''}
    FROM ${qualified(info.schema, info.table)}${keys ? ` WHERE ${keyExpr(key)} = ANY($1)` : ''}`
  const result = new Map()
  const batches = keys ? Array.from({ length: Math.ceil(keys.length / 5000) }, (_, i) => keys.slice(i * 5000, i * 5000 + 5000)) : [null]
  for (const batch of batches) {
    await db[side].query('SAVEPOINT m2_read')
    try {
      for (const row of (await db[side].query(sql, batch ? [batch] : [])).rows) result.set(row.k, keys ? row : row.f)
      await db[side].query('RELEASE SAVEPOINT m2_read')
    } catch (error) {
      await db[side].query('ROLLBACK TO SAVEPOINT m2_read')
      throw error
    }
  }
  return result
}

function classify(a, b, c) {
  if (a === undefined) {
    if (c === undefined) return 'new_source'
    if (b === undefined) return 'new_production'
    return b === c ? 'new_both_identical' : 'new_both_conflict'
  }
  if (b === undefined && c === undefined) return 'deleted_both'
  if (b === undefined) return c === a ? 'source_deleted' : 'source_deleted_production_modified'
  if (c === undefined) return b === a ? 'production_deleted' : 'production_deleted_source_modified'
  if (b === a && c === a) return 'unchanged'
  if (c === a) return 'source_modified'
  if (b === a) return 'production_modified'
  return b === c ? 'both_modified_identical' : 'both_modified_conflict'
}

// Canonical ISO text from the session settings; timestamps without zone are Asia/Jakarta wall time.
function parseTimestamp(text, withZone) {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.(\d+))?([+-]\d{2})?(?::?(\d{2}))?$/.exec(text)
  if (!match) return NaN
  const offset = withZone ? `${match[4] ?? '+00'}:${match[5] ?? '00'}` : '+07:00'
  return Date.parse(`${match[1]}T${match[2]}.${(match[3] ?? '0').padEnd(3, '0').slice(0, 3)}${offset}`)
}
function inWindow(info, columns, values) {
  if (!values) return false
  return columns.some((name, i) => {
    const type = info.columns.get(name).type
    if (!type.startsWith('timestamp') || values[i] == null) return false
    const time = parseTimestamp(values[i], type.endsWith('with time zone'))
    return time >= windowStart - margin && time <= windowEnd + margin
  })
}

const summary = { label, generated_at: new Date().toISOString(), databases: names,
  baseline_window_utc: [new Date(windowStart).toISOString(), new Date(windowEnd).toISOString()], margin_minutes: margin / 60_000,
  totals: {}, conflicts_by_table: {}, schema_differences: [], tables: {} }
const detail = {}
const all = [...new Set([...cat.a.keys(), ...cat.b.keys(), ...cat.c.keys()])].sort()

for (const name of all) {
  const [ia, ib, ic] = [cat.a.get(name), cat.b.get(name), cat.c.get(name)]
  const presence = `${ia ? 'A' : '-'}${ib ? 'B' : '-'}${ic ? 'C' : '-'}`
  const entry = summary.tables[name] = { presence }
  const internal = NOT_MIGRATED.some(pattern => pattern.test(name))
  if (!ic || !ib) {
    if (internal || PRODUCTION_ONLY.has(name)) entry.scope = internal ? 'not_migrated_by_design' : 'production_only_by_design'
    else {
      entry.scope = !ic ? 'missing_in_production' : ia ? 'dropped_in_source' : 'production_only_table'
      summary.schema_differences.push({ table: name, presence, kind: entry.scope, blocks_merge: !ic })
    }
    // Two-way A->B statistics still show what changed in the source for unmerged tables.
    if (ia && ib && ia.key && ib.key && ia.key.join() === ib.key.join()) {
      const columns = [...ib.columns.keys()].filter(c => ia.columns.has(c) && !ib.columns.get(c).generated)
      const [ma, mb] = [await rows('a', ia, ia.key, columns), await rows('b', ib, ib.key, columns)]
      entry.source_changes = { rows_a: ma.size, rows_b: mb.size,
        inserted: [...mb.keys()].filter(k => !ma.has(k)).length, deleted: [...ma.keys()].filter(k => !mb.has(k)).length,
        modified: [...mb].filter(([k, f]) => ma.has(k) && ma.get(k) !== f).length }
    } else if (ib || ic) entry.rows = ib ? (await rows('b', ib, ib.key ?? [...ib.columns.keys()], [])).size : undefined
    continue
  }
  const key = ic.key
  if (!key || !ib.key || key.join() !== ib.key.join() || (ia && ia.key?.join() !== key.join())) {
    entry.scope = 'key_mismatch'
    summary.schema_differences.push({ table: name, presence, kind: 'primary_key_mismatch', blocks_merge: true,
      keys: { a: ia?.key, b: ib.key, c: ic.key } })
    continue
  }
  entry.scope = 'compared'
  entry.key = key
  const shared = [...ic.columns.keys()].filter(c => ib.columns.has(c) && (!ia || ia.columns.has(c))
    && !ic.columns.get(c).generated)
  const targetTypes = new Map(shared.filter(c => ib.columns.get(c).type !== ic.columns.get(c).type
    || (ia && ia.columns.get(c).type !== ic.columns.get(c).type)).map(c => [c, ic.columns.get(c).type]))
  const sourceOnly = [...ib.columns.keys()].filter(c => !ic.columns.has(c))
  entry.schema = {
    compared_columns: shared.length,
    source_only_columns: sourceOnly,
    production_only_columns: [...ic.columns.keys()].filter(c => !ib.columns.has(c)),
    type_differences: [...targetTypes].map(([c, type]) => ({ column: c, a: ia?.columns.get(c)?.type,
      b: ib.columns.get(c).type, c: type })),
    insert_blocked_columns: [...ic.columns.values()].filter(c => c.required && !ib.columns.has(c.column)).map(c => c.column)
  }
  if (sourceOnly.length || entry.schema.insert_blocked_columns.length || targetTypes.size) {
    summary.schema_differences.push({ table: name, presence, kind: 'column_differences', blocks_merge:
      entry.schema.insert_blocked_columns.length > 0, ...entry.schema })
  }
  const fa = ia ? await rows('a', ia, key, shared, targetTypes) : new Map()
  const fb = await rows('b', ib, key, shared, targetTypes)
  const fc = await rows('c', ic, key, shared)

  // Columns both sides gained after the baseline (e.g. Production migrations 034+). Their baseline
  // value is the column default, so a non-default value is a change by the side that wrote it.
  const added = ia ? [...ic.columns.keys()].filter(c => ib.columns.has(c) && !ia.columns.has(c)
    && !ic.columns.get(c).generated) : []
  entry.schema.new_columns = added
  const newColumnChanges = new Map()
  if (added.length) {
    const addedTypes = new Map(added.filter(c => ib.columns.get(c).type !== ic.columns.get(c).type)
      .map(c => [c, ic.columns.get(c).type]))
    const defaults = []
    for (const c of added) {
      const expr = ic.columns.get(c).default_expr
      if (expr == null) defaults.push(null)
      else if (/\(/.test(expr)) defaults.push(undefined) // function default: baseline value unknown
      else defaults.push((await db.c.query(`SELECT (${expr})::text AS d`)).rows[0].d)
    }
    const keys = [...fa.keys()].filter(k => fb.has(k) && fc.has(k))
    const [xb, xc] = [await rows('b', ib, key, added, addedTypes, { keys }), await rows('c', ic, key, added, null, { keys })]
    for (const k of keys) {
      const [b, c] = [xb.get(k).v, xc.get(k).v]
      const change = { source: [], production: [], both: [] }
      added.forEach((col, i) => {
        if (b[i] === c[i]) return
        if (defaults[i] !== undefined && c[i] === defaults[i]) change.source.push(col)
        else if (defaults[i] !== undefined && b[i] === defaults[i]) change.production.push(col)
        else change.both.push(col)
      })
      if (change.source.length || change.production.length || change.both.length) newColumnChanges.set(k, change)
    }
  }

  const counts = {}
  const changed = []
  for (const k of new Set([...fa.keys(), ...fb.keys(), ...fc.keys()])) {
    let kind = classify(fa.get(k), fb.get(k), fc.get(k))
    const nc = newColumnChanges.get(k)
    if (nc) {
      if (nc.both.length || (nc.source.length && nc.production.length)) kind = 'both_modified_conflict'
      else if (nc.source.length) kind = { unchanged: 'source_modified', production_modified: 'both_modified_conflict' }[kind] ?? kind
      else kind = { unchanged: 'production_modified', source_modified: 'both_modified_conflict' }[kind] ?? kind
    }
    counts[kind] = (counts[kind] ?? 0) + 1
    summary.totals[kind] = (summary.totals[kind] ?? 0) + 1
    if (kind !== 'unchanged') changed.push({ k, class: kind, fp: { a: fa.get(k) ?? null, b: fb.get(k) ?? null, c: fc.get(k) ?? null } })
  }
  entry.rows = { a: fa.size, b: fb.size, c: fc.size }
  entry.counts = counts
  entry.flags = { uncertain_window: 0, unique_collision: 0, identity_collision: 0, source_change_in_unmapped_columns: 0 }
  if (!changed.length) continue

  // Column-level detail for every non-unchanged row (names only; values stay in the databases).
  const keys = changed.map(row => row.k)
  const va = ia ? await rows('a', ia, key, shared, targetTypes, { keys }) : new Map()
  const vb = await rows('b', ib, key, shared, targetTypes, { keys })
  const vc = await rows('c', ic, key, shared, null, { keys })
  const diff = (x, y) => x && y ? shared.filter((_, i) => x.v[i] !== y.v[i]) : null
  const integerKey = key.length === 1 && /^(bigint|integer|smallint)$/.test(ic.columns.get(key[0]).type)
  for (const row of changed) {
    const [ra, rb, rc] = [va.get(row.k), vb.get(row.k), vc.get(row.k)]
    const nc = newColumnChanges.get(row.k)
    const extend = (cols, more) => more?.length ? [...(cols ?? []), ...more] : cols
    row.changed_ab = extend(diff(ra, rb), nc && [...nc.source, ...nc.both])
    row.changed_ac = extend(diff(ra, rc), nc && [...nc.production, ...nc.both])
    row.changed_bc = extend(diff(rb, rc), nc && [...nc.source, ...nc.production, ...nc.both])
    row.flags = nc?.source.length || nc?.both.length ? ['new_column_values'] : []
    if (inWindow(ic, shared, rb?.v) || inWindow(ic, shared, rc?.v) || inWindow(ic, shared, ra?.v)) row.flags.push('uncertain_window')
    if (row.class === 'new_both_conflict' && integerKey) row.flags.push('identity_collision')
    // Triage only: both sides changed, but different columns. Still a review item.
    if (row.class === 'both_modified_conflict' && !row.changed_ab.some(c => row.changed_ac.includes(c))) {
      row.flags.push('disjoint_columns')
    }
  }
  if (sourceOnly.length && ia) {
    const extra = sourceOnly.filter(c => ia.columns.has(c))
    if (extra.length) {
      const [xa, xb] = [await rows('a', ia, key, extra), await rows('b', ib, key, extra)]
      for (const row of changed) if (xa.has(row.k) && xb.has(row.k) && xa.get(row.k) !== xb.get(row.k)) {
        row.flags.push('source_change_in_unmapped_columns')
      }
    }
  }
  // Unique collisions: imported/updated source rows against every Production unique index.
  const byKey = new Map(changed.map(row => [row.k, row]))
  const candidates = new Set(changed.filter(row => ['new_source', 'source_modified'].includes(row.class)).map(row => row.k))
  entry.unchecked_unique_indexes = []
  for (const index of candidates.size ? ic.uniques : []) {
    const tuple = `ARRAY[${index.exprs.map(expr => `(${expr})::text`).join(',')}]::text`
    const where = [index.predicate && `(${index.predicate})`,
      !index.nulls_not_distinct && `num_nulls(${index.exprs.map(expr => `(${expr})`).join(',')}) = 0`].filter(Boolean)
    const sql = `SELECT ${keyExpr(key)} AS k, ${tuple} AS u FROM ${qualified(ic.schema, ic.table)}
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`
    try {
      for (const side of ['b', 'c']) await db[side].query('SAVEPOINT m2_unique')
      const production = new Map((await db.c.query(sql)).rows.map(r => [r.u, r.k]))
      const sourceRows = (await db.b.query(sql)).rows
      const sourceSlot = new Map(sourceRows.map(r => [r.k, r.u]))
      for (const r of sourceRows) {
        if (candidates.has(r.k) && production.has(r.u) && production.get(r.u) !== r.k) {
          const holder = production.get(r.u)
          const row = byKey.get(r.k)
          row.flags.push(`unique_collision:${index.name}`)
          // freed_in_source: Supabase's own version of the Production holder no longer occupies
          // this slot (e.g. an evaluator assignment ended and replaced), so the source change is a pair.
          // Only a baseline row that still exists in the source can have been vacated by it; a
          // Production-only or source-deleted holder is a genuine conflict.
          ;(row.collides_with ??= []).push({ index: index.name, key: holder,
            freed_in_source: fa.has(holder) && fb.has(holder) && sourceSlot.get(holder) !== r.u })
        }
      }
      for (const side of ['b', 'c']) await db[side].query('RELEASE SAVEPOINT m2_unique')
    } catch {
      for (const side of ['b', 'c']) await db[side].query('ROLLBACK TO SAVEPOINT m2_unique').catch(() => {})
      entry.unchecked_unique_indexes.push(index.name)
    }
  }
  for (const row of changed) for (const flag of row.flags) {
    const name = flag.startsWith('unique_collision') ? 'unique_collision' : flag
    entry.flags[name] = (entry.flags[name] ?? 0) + 1
  }
  const conflicts = changed.filter(row => CONFLICTS.has(row.class) || row.flags.some(f => f.startsWith('unique_collision')))
  if (conflicts.length) summary.conflicts_by_table[name] = conflicts.length
  detail[name] = { key, shared_columns: shared, new_columns: added, rows: changed }
}

for (const client of Object.values(db)) { await client.query('COMMIT'); await client.end() }
summary.flags = Object.values(summary.tables).reduce((sum, entry) => {
  for (const [flag, n] of Object.entries(entry.flags ?? {})) sum[flag] = (sum[flag] ?? 0) + n
  return sum
}, {})
summary.conflicts_total = Object.values(summary.conflicts_by_table).reduce((sum, n) => sum + n, 0)
summary.schema_blockers = summary.schema_differences.filter(item => item.blocks_merge).length
await writeFile(detailPath, JSON.stringify(detail), { flag: 'wx' })
await writeFile(summaryPath, JSON.stringify(summary, null, 2), { flag: 'wx' })
console.log(JSON.stringify({ label, totals: summary.totals, flags: summary.flags, conflicts_total: summary.conflicts_total,
  conflicts_by_table: summary.conflicts_by_table, schema_blockers: summary.schema_blockers,
  schema_differences: summary.schema_differences.map(item => `${item.table} ${item.presence} ${item.kind}`) }, null, 1))
