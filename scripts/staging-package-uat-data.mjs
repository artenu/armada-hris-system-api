// Phase 6B.1: build the sanitized UAT data transfer package (separate from the
// application package) from a disposable local UAT clone named in ASS_UAT_CLONE.
//
//   node scripts/staging-package-uat-data.mjs --out <empty absolute dir> --storage <DEV storage root>
//
// The clone is sanitized in place: every login hash, the payroll PIN and the
// candidate public-link tokens are replaced or removed and refresh sessions
// are deleted, so no DEV secret leaves this machine. The dump plus only the
// storage objects the clone references are written to --out with a manifest
// and SHA256SUMS. Historical backup objects are refused. Nothing is printed
// that identifies a person, password or token.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import dotenv from 'dotenv'
import bcrypt from 'bcrypt'
import pg from 'pg'
import { backendRoot, validateTarget, verifyTargetConfig, UAT_CLONE_DATABASE } from './seed-dev.mjs'

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => index % 2 ? pairs : [...pairs, [value.replace(/^--/, ''), all[index + 1]]], []))
assert.deepEqual(Object.keys(args).sort(), ['out', 'storage'], 'Usage: --out <empty absolute dir> --storage <DEV storage root>')
dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
const config = verifyTargetConfig()
validateTarget(config)
assert.ok(config.allowUatClone && UAT_CLONE_DATABASE.test(config.database), 'Only a named disposable UAT clone may be sanitized')
const out = resolve(args.out), storageRoot = resolve(args.storage)
assert.ok(isAbsolute(args.out) && !out.startsWith(resolve(backendRoot, '..') + sep), 'Write the package outside the repository')
assert.equal((await readdir(out).catch(() => [])).length, 0, 'Output directory must be empty')
const { BUCKETS, assertObjectPath } = await import('../src/storage/storage.js')
const pgBin = process.env.PG_BIN ?? join(backendRoot, 'database/private/tools/postgresql-server/pgsql/bin')
const password = process.env.DEV_SEED_ADMIN_PASSWORD ?? (await readFile(join(backendRoot, 'database/private/admin-password.txt'), 'utf8')).trim()
const db = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: config.database, user: 'postgres', password })
const historical = new Set(JSON.parse(await readFile(join(backendRoot, 'database/private/phase5-backup-inventory.json'))).entries.map(entry => entry.key))
const sha = data => createHash('sha256').update(data).digest('hex')
const release = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: backendRoot }).toString().trim()

// Same reference specification as scripts/migrate-storage-dev.mjs.
const SCALAR = [['employee-photos', 'employees', 'profile_photo_path', 'id'], ['employee-avatars', 'app_users', 'avatar_path', 'user_id'],
  ['announcement-files', 'announcements', 'attachment_path', 'id'], ['payroll-accountability-files', 'payroll_accountability_attachments', 'file_path', 'id'],
  ['training-materials', 'training_materials', 'file_path', 'id'], ['fleet-asset-docs', 'fleet_asset_documents', 'file_path', 'id'],
  ['office-vehicle-photos', 'office_vehicles', 'stnk_photo', 'id'], ['office-vehicle-photos', 'office_vehicles', 'photo_url', 'id'],
  ['office-vehicle-photos', 'office_vehicle_usages', 'fuel_purchase_photo', 'id']]
const NESTED = [['dinas-files', 'dinas_reports', 'documentation_photos'], ['office-vehicle-photos', 'office_vehicle_usages', 'body_photos_start'],
  ['office-vehicle-photos', 'office_vehicle_usages', 'body_photos_end'], ['office-vehicle-photos', 'office_vehicle_usages', 'checklist_start'],
  ['office-vehicle-photos', 'office_vehicle_usages', 'checklist_end']]
const nestedPaths = value => Array.isArray(value) ? value.flatMap(nestedPaths) : value && typeof value === 'object' ? Object.values(value).flatMap(nestedPaths)
  : typeof value === 'string' && /\/.+\.[A-Za-z0-9]{2,5}$/.test(value.trim()) ? [value] : []
async function references() {
  const keys = new Set(); let invalid = 0
  const add = (bucket, value) => {
    let path = String(value).trim().replaceAll('\\', '/'); if (path.startsWith(bucket + '/')) path = path.slice(bucket.length + 1)
    try { assertObjectPath(bucket, path); keys.add(`${bucket}/${path}`) } catch { invalid++ }
  }
  for (const [bucket, table, column, id] of SCALAR) for (const row of (await db.query(`SELECT ${id} AS id, ${column} AS v FROM public.${table} WHERE ${column} IS NOT NULL AND ${column} <> ''`)).rows) add(bucket, row.v)
  for (const [bucket, table, column] of NESTED) for (const row of (await db.query(`SELECT ${column} AS v FROM public.${table} WHERE ${column} IS NOT NULL`)).rows) for (const value of nestedPaths(row.v)) add(bucket, value)
  return { keys, invalid }
}

const manifest = { package: 'ass-uat-data', release_sha: release, created_at: new Date().toISOString(), source_database: config.database,
  synthetic_only: true, sanitization: {}, checks: {}, storage: {}, row_counts: {} }
await db.connect()
try {
  assert.equal((await db.query('SELECT current_database() AS n')).rows[0].n, config.database)

  // ---- PII guard: the package must hold only synthetic people --------------
  const people = (await db.query(`SELECT
    (SELECT count(*) FROM public.employees) AS employees,
    (SELECT count(*) FROM public.employees WHERE employee_no !~ '^(DEV|UAT|PHASE)' OR coalesce(work_email,'x@example.test') !~ '@example\\.test$') AS non_synthetic_employees,
    (SELECT count(*) FROM public.app_users) AS accounts,
    (SELECT count(*) FROM public.app_users WHERE email !~ '(@example\\.test|@auth\\.ass\\.armada\\.internal)$') AS non_synthetic_accounts`)).rows[0]
  assert.equal(Number(people.non_synthetic_employees), 0, 'Non-synthetic employee found; refuse to package')
  assert.equal(Number(people.non_synthetic_accounts), 0, 'Non-synthetic account found; refuse to package')
  manifest.checks.people = { employees: Number(people.employees), accounts: Number(people.accounts), non_synthetic: 0 }

  // ---- Sanitize secrets in the clone ---------------------------------------
  const before = (await db.query('SELECT id::text, encrypted_password FROM auth.users')).rows
  await db.query('BEGIN')
  try {
    for (const user of before) {
      // Unknown random secret: no DEV password survives; staging sets new ones.
      await db.query('UPDATE auth.users SET encrypted_password=$1 WHERE id=$2', [await bcrypt.hash(randomBytes(32).toString('base64url'), 12), user.id])
    }
    await db.query(`UPDATE public.app_users SET must_change_password=true WHERE status <> 'disabled'`)
    const sessions = await db.query('DELETE FROM auth.refresh_sessions')
    await db.query(`UPDATE public.payroll_access_control SET pin_hash=extensions.crypt($1, extensions.gen_salt('bf',10)), updated_at=now()`, [randomBytes(24).toString('hex')])
    const tokens = {}
    for (const [table, column] of [['hcga_recruitment_candidate_profiles', 'self_fill_token'], ['hcga_recruitment_candidates', 'test_session_token'],
      ['hcga_recruitment_test_assignments', 'self_fill_token']]) tokens[`${table}.${column}`] = (await db.query(`UPDATE public.${table} SET ${column}=NULL WHERE ${column} IS NOT NULL`)).rowCount
    await db.query('COMMIT')
    manifest.sanitization = { login_hashes_replaced: before.length, refresh_sessions_deleted: sessions.rowCount, payroll_pin_replaced: true,
      must_change_password: 'all non-disabled accounts', candidate_tokens_cleared: tokens }
  } catch (error) { await db.query('ROLLBACK'); throw error }
  const after = new Map((await db.query('SELECT id::text, encrypted_password FROM auth.users')).rows.map(row => [row.id, row.encrypted_password]))
  assert.ok(before.every(user => after.get(user.id) && after.get(user.id) !== user.encrypted_password), 'every login hash replaced')
  const residual = (await db.query(`SELECT (SELECT count(*) FROM auth.refresh_sessions) AS sessions,
    (SELECT count(*) FROM public.hcga_recruitment_candidate_profiles WHERE self_fill_token IS NOT NULL)
    + (SELECT count(*) FROM public.hcga_recruitment_candidates WHERE test_session_token IS NOT NULL)
    + (SELECT count(*) FROM public.hcga_recruitment_test_assignments WHERE self_fill_token IS NOT NULL) AS tokens,
    (SELECT count(*) FROM public.app_users WHERE status <> 'disabled' AND NOT must_change_password) AS no_forced_change`)).rows[0]
  assert.deepEqual(Object.values(residual).map(Number), [0, 0, 0])
  manifest.checks.sanitization_verified = true

  for (const table of ['employees', 'app_users', 'user_roles', 'payroll_runs', 'payroll_employee_results', 'service_requests', 'announcements',
    'fleet_units', 'office_vehicles', 'training_materials', 'hcga_recruitment_candidates']) {
    manifest.row_counts[table] = Number((await db.query(`SELECT count(*) AS n FROM public.${table}`)).rows[0].n)
  }

  // ---- Storage: only objects the clone references, never historical ones --
  const { keys, invalid } = await references()
  const files = []; let missing = 0
  for (const key of [...keys].sort()) {
    assert.ok(!historical.has(key), 'Historical backup object referenced; refuse to package')
    const [bucket, ...rest] = key.split('/'); assert.ok(BUCKETS.has(bucket))
    const source = join(storageRoot, bucket, ...rest)
    let info; try { info = await stat(source) } catch { missing++; continue }
    const target = join(out, 'storage', bucket, ...rest)
    await mkdir(dirname(target), { recursive: true }); await copyFile(source, target)
    files.push({ key, bytes: info.size })
  }
  manifest.storage = { referenced: keys.size, copied: files.length, missing_in_dev_storage: missing, invalid_references: invalid,
    historical_objects_included: 0, bytes: files.reduce((total, file) => total + file.bytes, 0),
    by_bucket: files.reduce((acc, file) => { const b = file.key.split('/')[0]; acc[b] = (acc[b] ?? 0) + 1; return acc }, {}) }
} finally { await db.end() }

// ---- Dump the sanitized clone ----------------------------------------------
await mkdir(join(out, 'db'), { recursive: true })
execFileSync(join(pgBin, 'pg_dump'), ['-h', process.env.DB_HOST, '-p', String(process.env.DB_PORT), '-U', 'postgres', '-d', config.database,
  '--format=custom', '--compress=9', '--no-comments', '-f', join(out, 'db', 'ass-uat.dump')], { env: { ...process.env, PGPASSWORD: password }, stdio: 'ignore' })
manifest.database_dump = { file: 'db/ass-uat.dump', format: 'pg_dump custom (PostgreSQL 17)', roles_required: ['postgres (owner)', 'armada_app_dev (runtime grants)'] }
await writeFile(join(out, 'data-manifest.json'), JSON.stringify(manifest, null, 2))

// ---- SHA256SUMS over every file in the package ------------------------------
async function walk(dir) { const list = []; for (const entry of await readdir(dir, { withFileTypes: true })) {
  const path = join(dir, entry.name); if (entry.isDirectory()) list.push(...await walk(path)); else list.push(path) } return list }
const sums = []
for (const path of (await walk(out)).sort()) sums.push(`${sha(await readFile(path))}  ${relative(out, path).split(sep).join('/')}`)
await writeFile(join(out, 'SHA256SUMS'), sums.join('\n') + '\n')
console.log(JSON.stringify({ out, release_sha: release, files: sums.length, sanitization: manifest.sanitization, storage: manifest.storage, people: manifest.checks.people }, null, 1))
