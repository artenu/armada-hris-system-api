// M2 Phase E: plan a non-destructive merge from an m2-compare result and test it on
// NEW clones of the restored Production database (never on Production itself).
// Produces merge.sql and rollback.sql (single transaction, self-guarding), the
// conflict/review/deletion reports, and a validation report:
//   <clone>           merge applied, validated, kept for inspection
//   <clone>_rollback  merge applied then rollback applied; must equal Production
// merge.sql never deletes, never disables foreign-key (internal) triggers, and aborts
// if Production changed after planning (row counts and per-row fingerprints).
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { arrayExpr, fingerprintExpr, isolatedCluster, keyExpr, parseArgs, pgBin, qualifiedName, quoteIdent,
  quoteLiteral, run, valueExpr, workRoot } from './m2-lib.mjs'
import { ATTACHMENT_COLUMNS, CONFLICTS, tableRule } from './m2-merge-policy.mjs'
import { fileValues, objectKey } from './production-data-lib.mjs'

const args = parseArgs(process.argv.slice(2), ['--work-root', '--port', '--cluster-id', '--compare', '--clone',
  '--label', '--triggers', '--storage-manifest', '--encrypt-with', '--decisions'], ['--require-approved'])
const root = await workRoot(args.value('--work-root'))
const cluster = await isolatedCluster(root, { port: args.value('--port'), clusterId: args.value('--cluster-id') })
const label = args.value('--label') ?? ''
const compareLabel = args.value('--compare') ?? ''
if (!/^[a-z0-9_-]+$/.test(label) || !/^[a-z0-9_-]+$/.test(compareLabel)) throw new Error('--label and --compare required')
const triggerMode = args.value('--triggers') ?? 'disable-user'
if (!['disable-user', 'enabled'].includes(triggerMode)) throw new Error('--triggers disable-user|enabled')
const clone = args.value('--clone') ?? ''
if (!/^m2_[a-z0-9_]+$/.test(clone)) throw new Error('--clone m2_<name> required')
const outDir = join(root, 'simulation', label)
if (await stat(outDir).catch(() => null)) throw new Error(`${outDir} exists; never overwritten`)
await mkdir(outDir, { recursive: true })
const summary = JSON.parse(await readFile(join(root, 'reports', `compare-${compareLabel}.json`), 'utf8'))
const detail = JSON.parse(await readFile(join(root, 'reports', `compare-${compareLabel}-detail.json`), 'utf8'))
const names = summary.databases
if ([names.a, names.b, names.c].includes(clone)) throw new Error('Clone must be a new database')

const CATALOG = `SELECT n.nspname||'.'||c.relname AS table, a.attname AS column, format_type(a.atttypid, a.atttypmod) AS type,
    a.atttypid::regtype::text AS base, a.attgenerated <> '' AS generated, a.attidentity AS identity,
    pg_get_serial_sequence(quote_ident(n.nspname)||'.'||quote_ident(c.relname), a.attname) AS sequence
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
  WHERE c.relkind IN ('r','p') AND n.nspname IN ('public','auth') AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY a.attnum`
async function columnsOf(client) {
  const tables = new Map()
  for (const row of (await client.query(CATALOG)).rows) {
    if (!tables.has(row.table)) tables.set(row.table, new Map())
    tables.get(row.table).set(row.column, row)
  }
  return tables
}
const FKS = `SELECT k.conname AS name, cn.nspname||'.'||ct.relname AS child, pn.nspname||'.'||pt.relname AS parent,
    ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY x(n, o)
      JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=x.n ORDER BY x.o) AS cols,
    ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY x(n, o)
      JOIN pg_attribute a ON a.attrelid=k.confrelid AND a.attnum=x.n ORDER BY x.o) AS refcols
  FROM pg_constraint k JOIN pg_class ct ON ct.oid=k.conrelid JOIN pg_namespace cn ON cn.oid=ct.relnamespace
  JOIN pg_class pt ON pt.oid=k.confrelid JOIN pg_namespace pn ON pn.oid=pt.relnamespace
  WHERE k.contype='f' AND cn.nspname IN ('public','auth')`
const TRIGGERS = `SELECT n.nspname||'.'||c.relname AS table, t.tgname AS name, t.tgenabled AS enabled
  FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE NOT t.tgisinternal AND n.nspname IN ('public','auth') ORDER BY 1, 2`

// ---------------------------------------------------------------- planning
const prod = await cluster.connect(names.c, { readOnly: true })
const source = await cluster.connect(names.b, { readOnly: true })
for (const client of [prod, source]) await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
const pcols = await columnsOf(prod)
const scols = await columnsOf(source)
const fks = (await prod.query(FKS)).rows
const triggers = (await prod.query(TRIGGERS)).rows

const inserts = new Map(), updates = new Map()
const conflicts = [], review = [], blocked = [], deletions = []
const preserved = {}
const add = (map, table, item) => { if (!map.has(table)) map.set(table, []); map.get(table).push(item) }

// Owner decisions: rows held for review or in conflict are applied only when listed here,
// optionally limited to named columns (e.g. account status without Supabase timestamps).
// Decisions cannot override unique collisions; every listed row must exist in the comparison.
const decisionsFile = args.value('--decisions')
const decisionSet = decisionsFile ? JSON.parse(await readFile(decisionsFile, 'utf8')) : { items: [] }
// A final (deployable) plan may only be built from an approved decision file.
if (args.flag('--require-approved') && (decisionSet.status !== 'approved' || !decisionSet.approval?.approved_by)) {
  throw new Error('--require-approved: decision file is not approved')
}
const decided = new Map()
for (const d of decisionSet.items) {
  if (!/^D\d+$/.test(d.ref ?? '') || !detail[d.table] || !/^\{.*\}$/.test(d.key ?? '') || d.action !== 'apply'
    || (d.columns && (!Array.isArray(d.columns) || !d.columns.length))) throw new Error(`Invalid decision item ${JSON.stringify(d)}`)
  if (decided.has(`${d.table}|${d.key}`)) throw new Error(`Duplicate decision for ${d.table} ${d.key}`)
  decided.set(`${d.table}|${d.key}`, { ...d, used: false })
}
for (const [table, info] of Object.entries(detail)) {
  const rule = tableRule(table)
  for (const row of info.rows) {
    const item = { table, k: row.k, class: row.class, flags: row.flags, changed_ab: row.changed_ab,
      changed_ac: row.changed_ac, fp: row.fp }
    const collision = row.flags.some(flag => flag.startsWith('unique_collision'))
    const decision = decided.get(`${table}|${row.k}`)
    if (decision) {
      decision.used = true
      if (collision && !row.collides_with?.every(x => x.freed_in_source)) throw new Error(`Decision ${decision.ref} cannot override a unique collision: ${table} ${row.k}`)
      if (['new_source', 'new_both_conflict'].includes(row.class)) {
        add(inserts, table, { ...item, decision: decision.ref, remap: Boolean(rule.remapIdentity) })
      } else if (['source_modified', 'both_modified_conflict'].includes(row.class)) {
        const columns = decision.columns ?? row.changed_ab
        if (columns.some(c => !row.changed_ab.includes(c))) throw new Error(`Decision ${decision.ref} names a column the source did not change: ${table} ${row.k}`)
        add(updates, table, { ...item, changed_ab: columns, decision: decision.ref })
      } else throw new Error(`Decision ${decision.ref} does not apply to class ${row.class}: ${table} ${row.k}`)
      continue
    }
    const uncertain = row.flags.includes('uncertain_window')
    const route = (kind, map, extra = {}) => {
      const permission = rule[kind]
      if (permission === 'never') blocked.push({ ...item, reason: rule.reason })
      else if (permission === 'review') review.push({ ...item, reason: rule.reason })
      else if (uncertain) review.push({ ...item, reason: 'touched inside the inconsistent baseline window' })
      else if (kind === 'update' && rule.reviewColumns?.some(c => item.changed_ab?.includes(c))) review.push({ ...item, reason: rule.reviewReason })
      else add(map, table, { ...item, ...extra, remap: kind === 'insert' && Boolean(rule.remapIdentity) })
    }
    if (row.class === 'new_source') {
      // A replacement whose slot the source itself vacated (e.g. evaluator assignment ended and
      // replaced) is planned as a pair with that update; anything else holding the slot is a conflict.
      const replaces = row.collides_with?.length && row.collides_with.every(x => x.freed_in_source)
        ? [...new Set(row.collides_with.map(x => x.key))] : null
      if (collision && !replaces) conflicts.push({ ...item, reason: 'unique key already used by a different Production row' })
      else route('insert', inserts, replaces ? { replaces } : {})
    } else if (row.class === 'new_both_conflict' && rule.remapIdentity && row.flags.includes('identity_collision')) {
      route('insert', inserts)
    } else if (row.class === 'source_modified') {
      if (collision) conflicts.push({ ...item, reason: 'update would duplicate a Production unique key' })
      else if (row.flags.includes('source_change_in_unmapped_columns')) {
        review.push({ ...item, reason: 'source also changed columns that Production does not have' })
      } else route('update', updates)
    } else if (row.class === 'source_deleted') deletions.push(item)
    else if (CONFLICTS.has(row.class)) conflicts.push({ ...item, reason: row.class })
    else preserved[row.class] = (preserved[row.class] ?? 0) + 1
  }
}
const unusedDecisions = [...decided.values()].filter(d => !d.used)
if (unusedDecisions.length) throw new Error(`Decision rows not found in the comparison: ${unusedDecisions.map(d => `${d.ref} ${d.table} ${d.key}`).join('; ')}`)

// Remapped identity rows must not be referenced by any foreign key.
for (const [table, rows] of inserts) {
  if (rows.some(row => row.remap) && fks.some(fk => fk.parent === table)) {
    throw new Error(`${table} is referenced by a foreign key; identity remap refused`)
  }
}

// Fetch source values (Production column set and types) and Production pre-images.
const insertColumns = table => [...pcols.get(table).values()].filter(c => !c.generated && scols.get(table)?.has(c.column))
const keyOf = table => detail[table].key
async function values(client, catalog, table, columns, keys, targetTypes) {
  const exprs = columns.map(c => valueExpr(catalog.get(table).get(c.column), targetTypes ? c.type : undefined))
  const sql = `SELECT ${keyExpr(keyOf(table))} AS k, ARRAY[${keyOf(table).map(c => `${quoteIdent(c)}::text`).join(',')}] AS kv,
    ${arrayExpr(exprs)} AS v FROM ${qualifiedName(table)} WHERE ${keyExpr(keyOf(table))} = ANY($1)`
  const result = new Map()
  for (let i = 0; i < keys.length; i += 5000) {
    for (const row of (await client.query(sql, [keys.slice(i, i + 5000)])).rows) {
      result.set(row.k, { kv: row.kv, values: Object.fromEntries(columns.map((c, j) => [c.column, row.v[j]])) })
    }
  }
  return result
}
for (const [table, rows] of [...inserts, ...updates]) {
  const columns = insertColumns(table)
  const fetched = await values(source, scols, table, columns, rows.map(row => row.k), true)
  const before = updates.get(table) === rows
    ? await values(prod, pcols, table, columns, rows.map(row => row.k), false) : null
  for (const row of rows) {
    Object.assign(row, fetched.get(row.k))
    if (!row.values) throw new Error(`Source row vanished: ${table} ${row.k}`)
    if (before) row.before = before.get(row.k)?.values
  }
}

// Foreign-key closure: every planned row's parents must exist in Production or be inserted too.
const parentTuples = new Map()
async function productionTuples(fk) {
  const id = `${fk.parent}|${fk.refcols}`
  if (!parentTuples.has(id)) {
    const { rows } = await prod.query(`SELECT ARRAY[${fk.refcols.map(c => `${quoteIdent(c)}::text`).join(',')}] AS t
      FROM ${qualifiedName(fk.parent)}`)
    parentTuples.set(id, new Set(rows.map(row => JSON.stringify(row.t))))
  }
  return parentTuples.get(id)
}
// Replacement pairs: an update that vacates a unique slot and the insert that takes it over are
// applied together or both go to review, so nobody is left without the intended replacement.
const toReview = (map, table, row, reason) => {
  map.get(table).splice(map.get(table).indexOf(row), 1)
  review.push({ ...row, values: undefined, before: undefined, reason })
}
function pairCheck() {
  let moved = false
  for (const [table, rows] of inserts) {
    for (const row of [...rows]) {
      if (!row.replaces) continue
      const partners = row.replaces.map(k => (updates.get(table) ?? []).find(u => u.k === k))
      if (partners.every(Boolean)) { for (const p of partners) p.freesSlotFor = row.k; continue }
      toReview(inserts, table, row, 'replacement needs the update that ends its predecessor, which is not auto-applied')
      moved = true
    }
  }
  const planned = new Set([...inserts.values()].flat().filter(r => r.replaces).map(r => `${r.table}|${r.k}`))
  for (const [table, info] of Object.entries(detail)) {
    for (const row of info.rows) {
      if (planned.has(`${table}|${row.k}`)) continue
      for (const x of row.collides_with ?? []) {
        const p = x.freed_in_source && (updates.get(table) ?? []).find(u => u.k === x.key)
        if (p) { toReview(updates, table, p, 'ends an assignment whose replacement is not auto-applied'); moved = true }
      }
    }
  }
  for (const map of [inserts, updates]) for (const [table, rows] of [...map]) if (!rows.length) map.delete(table)
  return moved
}

// Dependency closure and replacement pairing iterate until nothing moves.
for (let changed = true; changed;) {
  changed = pairCheck()
  for (const [map, kind] of [[inserts, 'insert'], [updates, 'update']]) {
    for (const [table, rows] of map) {
      for (const row of [...rows]) {
        for (const fk of fks.filter(item => item.child === table)) {
          if (kind === 'update' && !fk.cols.some(c => row.changed_ab.includes(c))) continue
          const tuple = fk.cols.map(c => row.values[c] ?? null)
          if (tuple.some(v => v === null)) continue
          const text = JSON.stringify(tuple)
          if ((await productionTuples(fk)).has(text)) continue
          if ((inserts.get(fk.parent) ?? []).some(parent => JSON.stringify(fk.refcols.map(c => parent.values[c])) === text)) continue
          rows.splice(rows.indexOf(row), 1)
          review.push({ ...row, values: undefined, before: undefined, reason: `missing parent via ${fk.name}` })
          changed = true
          break
        }
      }
      if (!rows.length) map.delete(table)
    }
  }
}

// Row-level insert order across all tables: every new row comes after the new rows it references
// (tables may reference each other, e.g. employees <-> recruitment, without the rows doing so).
// Rows in a genuine row-level reference loop go to review rather than being forced in.
const tupleOf = (row, cols) => JSON.stringify(cols.map(c => row.values[c] ?? null))
const sequence = []
{
  const all = [...inserts].sort(([a], [b]) => a.localeCompare(b)).flatMap(([table, rows]) => rows.map(row => ({ table, row })))
  const parentsOf = new Map(all.map(n => [n, new Set()]))
  for (const fk of fks) {
    const parents = new Map((inserts.get(fk.parent) ?? []).map(row => [tupleOf(row, fk.refcols), row]))
    if (!parents.size) continue
    for (const n of all.filter(x => x.table === fk.child)) {
      const tuple = fk.cols.map(c => n.row.values[c] ?? null)
      if (tuple.some(v => v === null)) continue
      const parent = parents.get(JSON.stringify(tuple))
      if (parent && parent !== n.row) parentsOf.get(n).add(all.find(x => x.row === parent))
    }
  }
  const placed = new Set()
  for (let progress = true; progress;) {
    progress = false
    for (const n of all) {
      if (placed.has(n) || [...parentsOf.get(n)].some(p => !placed.has(p))) continue
      sequence.push(n); placed.add(n); progress = true
    }
  }
  for (const n of all.filter(x => !placed.has(x))) {
    toReview(inserts, n.table, n.row, 'row-level foreign-key cycle')
  }
  for (const [table, rows] of [...inserts]) if (!rows.length) inserts.delete(table)
}
// Removing a looped replacement could strand its partner update; one more pairing pass handles it.
pairCheck()
const order = [...inserts.keys()].sort()
for (let i = sequence.length - 1; i >= 0; i--) if (!inserts.get(sequence[i].table)?.includes(sequence[i].row)) sequence.splice(i, 1)

// Guard fingerprints over shared + new columns, computed by PostgreSQL: the Production pre-image
// of each updated row and the expected post-image (source values in Production types).
const guardColumns = table => [...detail[table].shared_columns, ...(detail[table].new_columns ?? [])]
async function fingerprintsOf(client, catalog, table, keys, castToProduction, columns = guardColumns(table)) {
  const exprs = columns.map(c => valueExpr(catalog.get(table).get(c), castToProduction ? pcols.get(table).get(c).type : undefined))
  const { rows } = await client.query(`SELECT ${keyExpr(keyOf(table))} AS k, ${fingerprintExpr(exprs)} AS f
    FROM ${qualifiedName(table)} WHERE ${keyExpr(keyOf(table))} = ANY($1)`, [keys])
  return new Map(rows.map(r => [r.k, r.f]))
}
// Expected post-image of an update: the Production row with exactly the changed columns replaced
// by the source values (rendered by PostgreSQL in Production types). This stays exact when an
// owner decision applies only some of the source's changes to a row Production also changed.
async function postImageOf(table, row) {
  const exprs = guardColumns(table).map(c => {
    const column = pcols.get(table).get(c)
    if (!row.changed_ab.includes(c)) return valueExpr(column)
    const value = row.values[c] == null ? `NULL::${column.type}` : `${quoteLiteral(row.values[c])}::${column.type}`
    return column.base === 'json' ? `((${value})::jsonb)::text` : `(${value})::text`
  })
  const { rows: [r] } = await prod.query(`SELECT ${fingerprintExpr(exprs)} AS f FROM ${qualifiedName(table)}
    WHERE ${keyExpr(keyOf(table))} = $1`, [row.k])
  return r.f
}
for (const [table, rows] of inserts) {
  const post = await fingerprintsOf(source, scols, table, rows.map(r => r.k), true)
  for (const row of rows) row.postFp = post.get(row.k)
}
for (const [table, rows] of updates) {
  const pre = await fingerprintsOf(prod, pcols, table, rows.map(r => r.k), false)
  for (const row of rows) {
    row.preFp = pre.get(row.k)
    row.postFp = await postImageOf(table, row)
  }
}

// Production row counts at plan time; used as stale-plan guards.
const written = [...new Set([...order, ...updates.keys()])].sort()
const counts = {}
for (const table of written) {
  counts[table] = Number((await prod.query(`SELECT count(*) AS n FROM ${qualifiedName(table)}`)).rows[0].n)
}
const maxIds = {}
for (const table of order) {
  if (!inserts.get(table).some(row => row.remap)) continue
  const [id] = keyOf(table)
  maxIds[table] = (await prod.query(`SELECT COALESCE(max(${quoteIdent(id)}), 0)::text AS m FROM ${qualifiedName(table)}`)).rows[0].m
}
// Content fingerprints (without the remapped id) for remapped rows, computed by PostgreSQL.
for (const table of Object.keys(maxIds)) {
  const [id] = keyOf(table)
  const rows = inserts.get(table)
  const fps = await fingerprintsOf(source, scols, table, rows.map(row => row.k), true, guardColumns(table).filter(c => c !== id))
  for (const row of rows) row.fpNoId = fps.get(row.k)
}
for (const client of [prod, source]) { await client.query('COMMIT'); await client.end() }

// ---------------------------------------------------------------- SQL generation
const literal = (value, column) => value == null ? 'NULL' : `${quoteLiteral(value)}::${column.type}`
const whereKey = (table, kv) => `(${keyOf(table).map(quoteIdent).join(', ')}) = (${keyOf(table)
  .map((c, i) => literal(kv[i], pcols.get(table).get(c))).join(', ')})`
const fingerprintOf = (table, columns) => fingerprintExpr(columns.map(c => valueExpr(pcols.get(table).get(c))))
const disable = triggerMode === 'disable-user'
  ? triggers.filter(t => written.includes(t.table) && ['O', 'A'].includes(t.enabled)) : []
const header = kind => [
  `-- ASS M2 ${kind} — plan ${label} from comparison ${compareLabel}`,
  `-- Source ${names.b}; Production ${names.c}; generated ${new Date().toISOString()}`,
  '-- Run as the migration administrator with: psql -X -v ON_ERROR_STOP=1 --single-transaction -f <file>',
  '-- Self-guarding: aborts if Production row counts or touched rows differ from the plan.',
  'SET TimeZone = \'UTC\'; SET DateStyle = \'ISO, YMD\'; SET IntervalStyle = \'iso_8601\';',
  'SET extra_float_digits = 3; SET bytea_output = \'hex\'; SET lock_timeout = \'15s\';',
  `CREATE FUNCTION pg_temp.m2_expect(actual bigint, expected bigint, what text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN IF actual IS DISTINCT FROM expected THEN RAISE EXCEPTION 'M2 guard failed: % (expected %, got %)', what, expected, actual; END IF; END $f$;`,
  `SELECT pg_temp.m2_expect((SELECT count(*) FROM pg_trigger WHERE tgisinternal AND tgenabled = 'D'), 0, 'foreign-key triggers enabled');`]
const triggerSql = on => disable.map(t => `ALTER TABLE ${qualifiedName(t.table)} ${on ? (t.enabled === 'A' ? 'ENABLE ALWAYS' : 'ENABLE') : 'DISABLE'} TRIGGER ${quoteIdent(t.name)};`)
const countGuards = (table, expected, what) => `SELECT pg_temp.m2_expect((SELECT count(*) FROM ${qualifiedName(table)}), ${expected}, '${what} ${table}');`

// Updates in three phases: slot-freeing updates run before inserts (their replacements need the
// slot), every other update after inserts (it may point at new parents). Rollback is the reverse.
const updateSql = (table, row) => `WITH u AS (UPDATE ${qualifiedName(table)} SET ${row.changed_ab.map(c =>
  `${quoteIdent(c)} = ${literal(row.values[c], pcols.get(table).get(c))}`).join(', ')} WHERE ${whereKey(table, row.kv)} AND ${
  fingerprintOf(table, guardColumns(table))} = ${quoteLiteral(row.preFp)} RETURNING 1) SELECT pg_temp.m2_expect((SELECT count(*) FROM u), 1, ${
  quoteLiteral(`update ${table} ${row.k}`)});`
const revertSql = (table, row) => `WITH u AS (UPDATE ${qualifiedName(table)} SET ${row.changed_ab.map(c =>
  `${quoteIdent(c)} = ${literal(row.before[c], pcols.get(table).get(c))}`).join(', ')} WHERE ${whereKey(table, row.kv)} AND ${
  fingerprintOf(table, guardColumns(table))} = ${quoteLiteral(row.postFp)} RETURNING 1) SELECT pg_temp.m2_expect((SELECT count(*) FROM u), 1, ${
  quoteLiteral(`revert ${table} ${row.k}`)});`
const phase = slotFreeing => [...updates].flatMap(([table, rows]) => rows.filter(r => Boolean(r.freesSlotFor) === slotFreeing)
  .map(row => [table, row]))

const merge = header('merge')
const expectedAfter = {}
for (const table of written) merge.push(countGuards(table, counts[table], 'pre-merge row count'))
merge.push(...triggerSql(false))
merge.push('CREATE TEMP TABLE m2_id_map (table_name text, source_key text, production_id text) ON COMMIT DROP;')
for (const [table, row] of phase(true)) merge.push(updateSql(table, row))
const setval = (sequence, column, table) => `SELECT setval(${quoteLiteral(sequence)}, GREATEST((SELECT COALESCE(max(${
  quoteIdent(column)}), 0) FROM ${qualifiedName(table)}), (SELECT last_value FROM ${sequence})), true);`
for (const table of order) {
  const [id] = keyOf(table)
  if (inserts.get(table).some(row => row.remap)) merge.push(setval(pcols.get(table).get(id).sequence, id, table))
}
for (const { table, row } of sequence) {
  const columns = insertColumns(table)
  const [id] = keyOf(table)
  const always = columns.some(c => c.identity === 'a')
  const used = row.remap ? columns.filter(c => c.column !== id) : columns
  const sql = `INSERT INTO ${qualifiedName(table)} (${used.map(c => quoteIdent(c.column)).join(', ')})${always && !row.remap ? ' OVERRIDING SYSTEM VALUE' : ''} VALUES (${used.map(c => literal(row.values[c.column], c)).join(', ')})`
  merge.push(row.remap
    ? `WITH ins AS (${sql} RETURNING ${quoteIdent(id)}) INSERT INTO m2_id_map SELECT ${quoteLiteral(table)}, ${quoteLiteral(row.k)}, ${quoteIdent(id)}::text FROM ins;`
    : `${sql};`)
}
for (const table of order) {
  for (const column of insertColumns(table).filter(c => c.sequence && !inserts.get(table).every(row => row.remap))) {
    merge.push(setval(column.sequence, column.column, table))
  }
}
for (const [table, row] of phase(false)) merge.push(updateSql(table, row))
merge.push(...triggerSql(true))
for (const table of written) {
  expectedAfter[table] = counts[table] + (inserts.get(table)?.length ?? 0)
  merge.push(countGuards(table, expectedAfter[table], 'post-merge row count'))
}
merge.push(`SELECT pg_temp.m2_expect((SELECT count(*) FROM pg_trigger WHERE tgisinternal AND tgenabled = 'D'), 0, 'foreign-key triggers enabled');`)
merge.push('SELECT table_name, source_key, production_id FROM m2_id_map ORDER BY 1, 2;', '')

const rollback = header('rollback')
for (const table of written) rollback.push(countGuards(table, expectedAfter[table], 'pre-rollback row count'))
rollback.push(...triggerSql(false))
for (const [table, row] of phase(false)) rollback.push(revertSql(table, row))
for (const { table, row } of [...sequence].reverse()) {
  const guard = guardColumns(table)
  const [id] = keyOf(table)
  const where = row.remap
    ? `ctid = (SELECT ctid FROM ${qualifiedName(table)} WHERE ${quoteIdent(id)} > ${maxIds[table]} AND ${fingerprintOf(table, guard.filter(c => c !== id))} = ${quoteLiteral(row.fpNoId)} LIMIT 1)`
    : `${whereKey(table, row.kv)} AND ${fingerprintOf(table, guard)} = ${quoteLiteral(row.postFp)}`
  rollback.push(`WITH d AS (DELETE FROM ${qualifiedName(table)} WHERE ${where} RETURNING 1) SELECT pg_temp.m2_expect((SELECT count(*) FROM d), 1, ${quoteLiteral(`remove ${table} ${row.k}`)});`)
}
for (const [table, row] of phase(true)) rollback.push(revertSql(table, row))
rollback.push(...triggerSql(true))
for (const table of written) rollback.push(countGuards(table, counts[table], 'post-rollback row count'))
rollback.push('')
await writeFile(join(outDir, 'merge.sql'), merge.join('\n'), { flag: 'wx' })
await writeFile(join(outDir, 'rollback.sql'), rollback.join('\n'), { flag: 'wx' })
const strip = list => list.map(({ values: _, before: __, kv: ___, ...item }) => item)
await writeFile(join(outDir, 'conflicts.json'), JSON.stringify(strip(conflicts), null, 1), { flag: 'wx' })
await writeFile(join(outDir, 'review.json'), JSON.stringify(strip(review), null, 1), { flag: 'wx' })
await writeFile(join(outDir, 'policy-blocked.json'), JSON.stringify(strip(blocked), null, 1), { flag: 'wx' })
await writeFile(join(outDir, 'deletions-not-applied.json'), JSON.stringify(strip(deletions), null, 1), { flag: 'wx' })
const appliedDecisions = [...inserts, ...updates].flatMap(([table, rows]) => rows.filter(r => r.decision)
  .map(r => ({ ref: r.decision, table, k: r.k, action: inserts.get(table)?.includes(r) ? 'insert' : 'update', columns: inserts.get(table)?.includes(r) ? null : r.changed_ab })))
await writeFile(join(outDir, 'decisions-applied.json'), JSON.stringify({ source: decisionsFile ?? null, status: decisionSet.status ?? null, items: appliedDecisions }, null, 1), { flag: 'wx' })

// ---------------------------------------------------------------- simulation
async function psql(database, file) {
  const result = await run(pgBin('psql'), ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '-d', database,
    '-f', file], { env: cluster.env, capture: true, maxStderr: 20000 })
  return { ok: result.code === 0, stdout: result.stdout, stderr: result.stderr }
}
const report = { label, compare: compareLabel, generated_at: new Date().toISOString(), trigger_mode: triggerMode,
  databases: { ...names, clone, rollback_clone: `${clone}_rollback` },
  plan: { inserts: Object.fromEntries(order.map(t => [t, inserts.get(t).length])),
    remapped: Object.fromEntries(order.map(t => [t, inserts.get(t).filter(r => r.remap).length]).filter(([, n]) => n)),
    updates: Object.fromEntries([...updates].map(([t, rows]) => [t, rows.length])),
    replacement_pairs: [...inserts.values()].flat().filter(r => r.replaces).length,
    decisions: { file: decisionsFile ?? null, status: decisionSet.status ?? null,
      applied: appliedDecisions.reduce((sum, d) => ({ ...sum, [d.ref]: (sum[d.ref] ?? 0) + 1 }), {}) },
    conflicts: conflicts.length, review: review.length, policy_blocked: blocked.length,
    deletions_not_applied: deletions.length, preserved, user_triggers_disabled_during_merge: disable.length },
  conflicts_by_table: conflicts.reduce((sum, c) => ({ ...sum, [c.table]: (sum[c.table] ?? 0) + 1 }), {}),
  review_by_reason: review.reduce((sum, c) => ({ ...sum, [c.reason]: (sum[c.reason] ?? 0) + 1 }), {}),
  checks: {} }
const failures = []
const check = (name, ok, info) => { report.checks[name] = { ok, ...info }; if (!ok) failures.push(name) }

await cluster.createDatabase(clone, names.c)
const applied = await psql(clone, join(outDir, 'merge.sql'))
await writeFile(join(outDir, 'merge-output.log'), `${applied.stdout}\n${applied.stderr}`, { flag: 'wx' })
check('merge_applied', applied.ok, { error: applied.ok ? undefined : applied.stderr.slice(0, 600) })

async function fingerprints(client, table, columns, key = keyOf(table)) {
  const exprs = columns.map(c => valueExpr(pcols.get(table).get(c)))
  const { rows } = await client.query(`SELECT ${keyExpr(key)} AS k, ${fingerprintExpr(exprs)} AS f FROM ${qualifiedName(table)}`)
  return new Map(rows.map(row => [row.k, row.f]))
}
async function tableKeys(client) {
  const { rows } = await client.query(`SELECT n.nspname||'.'||c.relname AS table,
      array_agg(a.attname::text ORDER BY x.o) AS key
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN unnest(k.conkey) WITH ORDINALITY x(n, o) JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=x.n
    WHERE k.contype='p' AND n.nspname IN ('public','auth') GROUP BY 1`)
  return new Map(rows.map(row => [row.table, row.key]))
}

if (applied.ok) {
  const prodDb = await cluster.connect(names.c, { readOnly: true })
  const merged = await cluster.connect(clone, { readOnly: true })
  const keys = await tableKeys(prodDb)
  // 1. Every Production row survives; only planned rows change; inserted rows equal the source.
  const unexpected = [], missing = [], wrongValues = []
  for (const table of pcols.keys()) {
    const key = keys.get(table)
    const all = [...pcols.get(table).values()].filter(c => !c.generated).map(c => c.column)
    const fpKey = cols => `SELECT ${keyExpr(key)} AS k, ${fingerprintExpr(cols.map(c => valueExpr(pcols.get(table).get(c))))} AS f FROM ${qualifiedName(table)}`
    const [before, after] = await Promise.all([prodDb.query(fpKey(all)), merged.query(fpKey(all))])
    const b = new Map(before.rows.map(r => [r.k, r.f])), a = new Map(after.rows.map(r => [r.k, r.f]))
    const planned = new Set([...(updates.get(table) ?? []).map(r => r.k)])
    const insertedKeys = new Set((inserts.get(table) ?? []).filter(r => !r.remap).map(r => r.k))
    const remapped = (inserts.get(table) ?? []).filter(r => r.remap).length
    for (const [k, f] of b) {
      if (!a.has(k)) missing.push(`${table} ${k}`)
      else if (a.get(k) !== f && !planned.has(k)) unexpected.push(`${table} ${k} changed`)
      else if (a.get(k) === f && planned.has(k)) wrongValues.push(`${table} ${k} not updated`)
    }
    const extra = [...a.keys()].filter(k => !b.has(k))
    const extraUnplanned = extra.filter(k => !insertedKeys.has(k))
    if (extraUnplanned.length !== remapped) unexpected.push(`${table}: ${extraUnplanned.length} new rows, ${remapped} remapped planned`)
    if (detail[table] && (planned.size || insertedKeys.size)) {
      const merged_ = await fingerprints(merged, table, guardColumns(table))
      for (const row of [...(updates.get(table) ?? []), ...(inserts.get(table) ?? []).filter(r => !r.remap)]) {
        if (merged_.get(row.k) !== row.postFp) wrongValues.push(`${table} ${row.k} differs from source`)
      }
    }
  }
  check('production_rows_survive', !missing.length, { missing: missing.length, samples: missing.slice(0, 10) })
  check('no_unplanned_changes', !unexpected.length, { count: unexpected.length, samples: unexpected.slice(0, 15) })
  check('planned_rows_equal_source', !wrongValues.length, { count: wrongValues.length, samples: wrongValues.slice(0, 10) })

  // 2. Foreign keys: no orphan in the merged clone that Production did not already have.
  const orphanSql = fk => `SELECT count(*)::int AS n FROM ${qualifiedName(fk.child)} c WHERE ${fk.cols.map(x => `c.${quoteIdent(x)} IS NOT NULL`).join(' AND ')}
    AND NOT EXISTS (SELECT 1 FROM ${qualifiedName(fk.parent)} p WHERE ${fk.cols.map((x, i) => `p.${quoteIdent(fk.refcols[i])} = c.${quoteIdent(x)}`).join(' AND ')})`
  let newOrphans = 0, existingOrphans = 0
  for (const fk of fks) {
    const [x, y] = await Promise.all([prodDb.query(orphanSql(fk)), merged.query(orphanSql(fk))])
    existingOrphans += x.rows[0].n
    newOrphans += Math.max(0, y.rows[0].n - x.rows[0].n)
  }
  check('foreign_keys', newOrphans === 0, { constraints: fks.length, new_orphans: newOrphans, preexisting_orphans: existingOrphans })

  // 3. Unique keys (incl. partial/expression business keys) hold across merged data.
  const { rows: uniques } = await merged.query(`SELECT n.nspname||'.'||c.relname AS table, ci.relname AS name,
      ARRAY(SELECT pg_get_indexdef(i.indexrelid, k, true) FROM generate_series(1, i.indnkeyatts) k) AS exprs,
      pg_get_expr(i.indpred, i.indrelid, true) AS predicate
    FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid JOIN pg_class ci ON ci.oid=i.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace WHERE i.indisunique AND n.nspname IN ('public','auth')`)
  let duplicates = 0
  for (const u of uniques) {
    const { rows: [r] } = await merged.query(`SELECT count(*)::int AS n FROM (SELECT 1 FROM ${qualifiedName(u.table)}
      WHERE num_nulls(${u.exprs.map(e => `(${e})`).join(',')}) = 0 ${u.predicate ? `AND (${u.predicate})` : ''}
      GROUP BY ${u.exprs.map(e => `(${e})`).join(',')} HAVING count(*) > 1) x`)
    duplicates += r.n
  }
  check('unique_keys', duplicates === 0, { indexes: uniques.length, duplicate_groups: duplicates })

  // 4. Domain guards normally enforced by the disabled user triggers.
  const domain = (await merged.query(`SELECT
    (SELECT count(*)::int FROM public.service_requests a JOIN public.service_requests b
      ON a.id < b.id AND a.requester_id = b.requester_id
      JOIN public.request_types ta ON ta.id = a.request_type_id AND ta.code = 'LEAVE'
      JOIN public.request_types tb ON tb.id = b.request_type_id AND tb.code = 'LEAVE'
      WHERE a.status IN ('submitted','in_review','approved') AND b.status IN ('submitted','in_review','approved')
        AND daterange((a.payload->>'start_date')::date, (a.payload->>'end_date')::date, '[]')
         && daterange((b.payload->>'start_date')::date, (b.payload->>'end_date')::date, '[]')) AS leave_overlaps,
    (SELECT count(*)::int FROM (SELECT request_id FROM public.leave_ledger WHERE transaction_type = 'used'
      AND request_id IS NOT NULL GROUP BY request_id HAVING count(*) > 1) x) AS duplicate_leave_deductions,
    (SELECT count(*)::int FROM public.employee_leave_balances
      WHERE opening_balance + earned + carried_forward - used - reserved < 0) AS negative_leave_balances,
    (SELECT count(*)::int FROM public.app_users a LEFT JOIN auth.users u ON u.id = a.user_id WHERE u.id IS NULL) AS accounts_without_auth,
    (SELECT count(*)::int FROM pg_trigger WHERE tgisinternal AND tgenabled = 'D') AS disabled_fk_triggers`)).rows[0]
  const baselineDomain = (await prodDb.query(`SELECT
    (SELECT count(*)::int FROM public.employee_leave_balances
      WHERE opening_balance + earned + carried_forward - used - reserved < 0) AS negative_leave_balances`)).rows[0]
  check('domain_rules', !domain.leave_overlaps && !domain.duplicate_leave_deductions && !domain.accounts_without_auth
    && !domain.disabled_fk_triggers && domain.negative_leave_balances <= baselineDomain.negative_leave_balances, domain)
  const triggerState = (await merged.query(TRIGGERS)).rows
  check('trigger_state_restored', JSON.stringify(triggerState) === JSON.stringify(triggers), { user_triggers: triggers.length })
  // Accounts, profiles and role grants change only through listed owner decisions.
  const accountRows = ['auth.users', 'public.app_users', 'public.user_roles'].flatMap(t => [...(inserts.get(t) ?? []), ...(updates.get(t) ?? [])])
  check('accounts_and_credentials_only_by_decision', accountRows.every(r => r.decision), { account_rows: accountRows.length,
    by_decision: accountRows.filter(r => r.decision).length })

  // 5. Attachments referenced by planned rows must exist in the downloaded source storage.
  const manifestPath = args.value('--storage-manifest')
  const manifest = manifestPath ? JSON.parse(await readFile(manifestPath, 'utf8')) : null
  const available = manifest ? new Set(manifest.objects.filter(o => o.sha256).map(o => `${o.bucket}/${o.name}`)) : null
  const referenced = new Set()
  for (const [table, spec] of Object.entries(ATTACHMENT_COLUMNS)) {
    for (const row of [...(inserts.get(table) ?? []), ...(updates.get(table) ?? [])]) {
      for (const [column, bucket] of Object.entries(spec)) {
        if (row.class === 'source_modified' && !row.changed_ab.includes(column)) continue
        for (const value of fileValues(row.values?.[column])) referenced.add(objectKey(bucket, value))
      }
    }
  }
  const missingFiles = available ? [...referenced].filter(key => !available.has(key)) : null
  await writeFile(join(outDir, 'attachments-to-copy.json'), JSON.stringify([...referenced].sort(), null, 1), { flag: 'wx' })
  check('attachments', available ? missingFiles.length === 0 : referenced.size === 0,
    { referenced: referenced.size, missing: missingFiles?.length ?? null,
      note: available ? undefined : 'no storage manifest supplied; references not verified against files' })
  await prodDb.end()
  await merged.end()

  // 6. Rollback: merge + rollback on a second clone must reproduce Production exactly.
  const rollbackClone = `${clone}_rollback`
  await cluster.createDatabase(rollbackClone, names.c)
  const again = await psql(rollbackClone, join(outDir, 'merge.sql'))
  const undone = again.ok ? await psql(rollbackClone, join(outDir, 'rollback.sql')) : again
  await writeFile(join(outDir, 'rollback-output.log'), `${undone.stdout}\n${undone.stderr}`, { flag: 'wx' })
  let rollbackDiffs = 0
  if (undone.ok) {
    const p = await cluster.connect(names.c, { readOnly: true }), r = await cluster.connect(rollbackClone, { readOnly: true })
    for (const table of pcols.keys()) {
      const all = [...pcols.get(table).values()].filter(c => !c.generated).map(c => c.column)
      const [x, y] = [await fingerprints(p, table, all, keys.get(table)), await fingerprints(r, table, all, keys.get(table))]
      if (x.size !== y.size || [...x].some(([k, f]) => y.get(k) !== f)) rollbackDiffs++
    }
    await p.end()
    await r.end()
  }
  check('rollback_restores_production', undone.ok && rollbackDiffs === 0,
    { tables_differing: rollbackDiffs, error: undone.ok ? undefined : undone.stderr.slice(0, 600) })
}

// Sensitive SQL (row values) is encrypted at rest when requested; plaintext is then removed.
const passphrase = args.value('--encrypt-with')
if (passphrase) {
  for (const file of ['merge.sql', 'rollback.sql']) {
    const result = await run(process.env.GPG_BIN || 'gpg', ['--batch', '--pinentry-mode', 'loopback', '--passphrase-file',
      passphrase, '--symmetric', '--cipher-algo', 'AES256', '--s2k-digest-algo', 'SHA512', '--output',
      join(outDir, `${file}.gpg`), join(outDir, file)])
    if (result.code !== 0) throw new Error(`gpg encryption failed for ${file}`)
    await rm(join(outDir, file))
  }
  report.encrypted = true
}
report.failures = failures
report.result = failures.length ? 'FAIL' : 'PASS'
await writeFile(join(outDir, 'simulation-report.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
console.log(JSON.stringify(report, null, 1))
if (failures.length) process.exitCode = 1
