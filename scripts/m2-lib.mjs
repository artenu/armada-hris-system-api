// Shared guards for the M2 Supabase backup and merge-preparation tooling.
// Database writes are limited to m2_* databases on an isolated loopback cluster
// whose data directory is <work root>/cluster. The work root must be outside Git.
// Nothing here connects to Supabase or ASS Production; see m2-source-snapshot.mjs.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

export const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
export const PRODUCTION_PORT = 55442
export const ISOLATED_MIN_PORT = 55447

export function parseArgs(argv, allowed, flags = []) {
  const options = new Map(), set = new Set()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (flags.includes(arg)) {
      if (set.has(arg)) throw new Error(`Duplicate ${arg}`)
      set.add(arg)
      continue
    }
    if (!allowed.includes(arg) || options.has(arg) || argv[i + 1] === undefined || argv[i + 1].startsWith('--')) {
      throw new Error(`Invalid option ${arg}`)
    }
    options.set(arg, argv[++i])
  }
  return { value: name => options.get(name), flag: name => set.has(name) }
}

export function inside(parent, child) {
  const part = relative(parent, child)
  return Boolean(part) && part !== '..' && !part.startsWith(`..${sep}`) && !isAbsolute(part)
}

export async function workRoot(path) {
  if (!path || !isAbsolute(path)) throw new Error('Absolute --work-root required')
  const root = await realpath(path)
  const repo = await realpath(repoRoot)
  if (root.toLowerCase() === repo.toLowerCase() || inside(repo.toLowerCase(), root.toLowerCase())) {
    throw new Error('M2 work root must be outside the Git repository')
  }
  return root
}

export async function digestFile(path, algorithms = ['sha256']) {
  const hashes = algorithms.map(name => createHash(name))
  let bytes = 0
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length
    for (const hash of hashes) hash.update(chunk)
  }
  return { bytes, ...Object.fromEntries(algorithms.map((name, i) => [name, hashes[i].digest('hex')])) }
}

export const sha256File = async path => (await digestFile(path)).sha256

export function pgBin(name) {
  return process.env.PG_BIN ? join(process.env.PG_BIN, name) : name
}

// Runs a child process; stdout is captured only when asked so large dumps never buffer.
export function run(bin, args, { env = process.env, capture = false, maxStderr = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env, stdio: ['ignore', capture ? 'pipe' : 'ignore', 'pipe'] })
    let stdout = '', stderr = ''
    if (capture) child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { if (stderr.length < maxStderr) stderr += chunk })
    child.on('error', reject)
    child.on('exit', code => resolve({ code, stdout, stderr: stderr.slice(0, maxStderr) }))
  })
}

// Session settings that make to_jsonb()/text renderings identical across databases.
export const CANONICAL_SESSION = `SET TimeZone='UTC'; SET DateStyle='ISO, YMD'; SET IntervalStyle='iso_8601';
  SET extra_float_digits=3; SET bytea_output='hex'`

export async function isolatedCluster(root, { port, clusterId }) {
  port = Number(port)
  if (!Number.isInteger(port) || port < ISOLATED_MIN_PORT || port > 65535 || port === PRODUCTION_PORT) {
    throw new Error(`Isolated cluster port must be ${ISOLATED_MIN_PORT}-65535 and never ${PRODUCTION_PORT}`)
  }
  if (!/^\d+$/.test(clusterId ?? '')) throw new Error('Explicit --cluster-id (pg_controldata system identifier) required')
  const dataDir = await realpath(join(root, 'cluster'))
  const password = process.env.PGPASSWORD
    ?? (await readFile(join(root, 'secrets', 'cluster-postgres.pw'), 'utf8')).trim()
  const env = { ...process.env, PGPASSWORD: password, PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: 'postgres' }

  async function connect(database, { readOnly = false } = {}) {
    if (database !== 'postgres' && !/^m2_[a-z0-9_]+$/.test(database)) {
      throw new Error(`Refusing non-M2 database ${database}`)
    }
    const client = new pg.Client({ host: '127.0.0.1', port, user: 'postgres', password, database,
      connectionTimeoutMillis: 5000, application_name: 'ass_m2' })
    await client.connect()
    try {
      const { rows: [id] } = await client.query(`SELECT current_database() AS db, current_user AS role,
        host(inet_server_addr()) AS address, inet_server_port() AS port,
        (pg_control_system()).system_identifier::text AS cluster_id,
        current_setting('data_directory') AS data_dir, current_setting('server_version_num')::int AS version`)
      const actualDir = await realpath(id.data_dir)
      if (id.db !== database || id.role !== 'postgres' || id.address !== '127.0.0.1' || id.port !== port
        || id.cluster_id !== clusterId || actualDir.toLowerCase() !== dataDir.toLowerCase()
        || id.version < 170000) {
        throw new Error('Isolated cluster identity mismatch')
      }
      await client.query(CANONICAL_SESSION)
      if (readOnly) await client.query('SET default_transaction_read_only=on')
      return client
    } catch (error) {
      await client.end()
      throw error
    }
  }

  async function databaseExists(name) {
    const admin = await connect('postgres', { readOnly: true })
    try {
      return (await admin.query('SELECT 1 FROM pg_database WHERE datname=$1', [name])).rowCount === 1
    } finally { await admin.end() }
  }

  // Creates an empty database only when absent; never drops or replaces one.
  async function createDatabase(name, template = 'template0') {
    if (!/^m2_[a-z0-9_]+$/.test(name) || !/^(template0|m2_[a-z0-9_]+)$/.test(template)) {
      throw new Error('M2 database names only')
    }
    if (await databaseExists(name)) throw new Error(`${name} already exists; choose a new name`)
    const admin = await connect('postgres')
    try {
      await admin.query(`CREATE DATABASE "${name}" OWNER postgres TEMPLATE "${template}"`)
    } finally { await admin.end() }
  }

  return { port, clusterId, dataDir, env, connect, databaseExists, createDatabase }
}

export const quoteIdent = name => `"${String(name).replaceAll('"', '""')}"`
export const qualified = (schema, table) => `${quoteIdent(schema)}.${quoteIdent(table)}`
export const qualifiedName = name => { const [schema, table] = name.split('.'); return qualified(schema, table) }
export const quoteLiteral = value => value == null ? 'NULL' : `'${String(value).replaceAll("'", "''")}'`

// Canonical row fingerprints shared by m2-compare and m2-merge-simulate. `column`
// is a catalog row {column, type, base}; targetType casts a differing side to the
// Production type first so equal values render identically.
export function valueExpr(column, targetType) {
  const id = quoteIdent(column.column)
  if (column.base === 'json') return `(${id}::jsonb)::text`
  if (targetType && targetType !== column.type) return `((${id})::${targetType})::text`
  return `(${id})::text`
}
export const keyExpr = key => `ARRAY[${key.map(column => `${quoteIdent(column)}::text`).join(',')}]::text`
export const arrayExpr = exprs => exprs.length ? `ARRAY[${exprs.join(',')}]::text[]` : 'ARRAY[]::text[]'
export const fingerprintExpr = exprs => `md5(${arrayExpr(exprs)}::text)`

// Row counts of every COPY block in a custom-format archive, streamed without buffering.
export async function archiveCopyCounts(archive) {
  const child = spawn(pgBin('pg_restore'), ['--data-only', '-f', '-', archive], { stdio: ['ignore', 'pipe', 'pipe'] })
  const counts = {}
  let current = null, carry = '', errors = ''
  child.stderr.on('data', chunk => { errors += chunk.toString().slice(0, 500) })
  const closed = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`pg_restore failed: ${errors.slice(0, 250)}`)))
  })
  const unquote = name => name.startsWith('"') ? name.slice(1, -1).replaceAll('""', '"') : name
  function line(text) {
    const header = /^COPY ("(?:[^"]|"")+"|[a-z0-9_]+)\.("(?:[^"]|"")+"|[a-z0-9_]+) \(/.exec(text)
    if (header) { current = `${unquote(header[1])}.${unquote(header[2])}`; counts[current] = 0 }
    else if (text === '\\.') current = null
    else if (current) counts[current]++
  }
  for await (const chunk of child.stdout) {
    carry += chunk.toString('utf8')
    let end
    while ((end = carry.indexOf('\n')) !== -1) {
      line(carry.slice(0, end).replace(/\r$/, ''))
      carry = carry.slice(end + 1)
    }
  }
  if (carry) line(carry)
  await closed
  return counts
}

// Exact per-table row counts for the given schemas, read in the caller's snapshot.
export async function tableCounts(client, schemas) {
  const { rows: tables } = await client.query(`SELECT n.nspname AS schema, c.relname AS table
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind = 'r' AND n.nspname = ANY($1) ORDER BY 1,2`, [schemas])
  const counts = {}
  for (const { schema, table } of tables) {
    const { rows: [row] } = await client.query(`SELECT count(*)::bigint AS n FROM ${qualified(schema, table)}`)
    counts[`${schema}.${table}`] = Number(row.n)
  }
  return counts
}
