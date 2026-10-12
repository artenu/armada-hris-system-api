// Populate application-owned auth compatibility rows in the isolated Phase 5 DB.
// No legacy password hashes are imported. Credentials stay in ignored private/.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcrypt'
import dotenv from 'dotenv'
import pg from 'pg'

const root = fileURLToPath(new URL('../', import.meta.url))
dotenv.config({ path: join(root, '.env'), quiet: true })
assert.deepEqual(process.argv.slice(2), ['--isolated-dev'])
assert.ok(['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST))
assert.notEqual(process.env.NODE_ENV, 'production')
const password = process.env.DEV_SEED_ADMIN_PASSWORD ??
  (await readFile(join(root, 'database/private/admin-password.txt'), 'utf8')).trim()
const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.DB_PORT || 5432),
  database: 'armada_ass_phase5_dev', user: 'postgres', password,
  connectionTimeoutMillis: 5000 })
await db.connect()
try {
  const identity = (await db.query('SELECT current_database() AS db, current_user AS role, inet_server_addr()::text AS host')).rows[0]
  assert.equal(identity.db, 'armada_ass_phase5_dev')
  assert.equal(identity.role, 'postgres')
  assert.ok(['127.0.0.1', '::1'].includes(identity.host?.split('/')[0]))
  const users = (await db.query('SELECT user_id, email FROM public.app_users ORDER BY user_id')).rows
  assert.equal(users.length, 30, 'Expected 30 restored historical app users')
  const accounts = {}
  for (const [label, role, scope] of [
    ['admin', 'super_admin', null], ['director', 'function_admin', 'DIRECTOR'],
    ['employee', 'employee', null]
  ]) {
    const rows = (await db.query(`SELECT a.user_id, a.email FROM public.app_users a
      JOIN public.user_roles r ON r.user_id = a.user_id
      LEFT JOIN public.employees e ON e.id = a.employee_id
      WHERE r.role = $1 AND r.function_code IS NOT DISTINCT FROM $2
        AND a.status = 'active' AND NOT a.must_change_password AND NOT a.mfa_required
        AND r.valid_until IS NULL
      ORDER BY (e.profile_photo_path IS NOT NULL) DESC, a.user_id LIMIT 1`, [role, scope])).rows
    assert.equal(rows.length, 1, `Expected active ${label} account`)
    accounts[label] = { ...rows[0], password: randomBytes(30).toString('base64url') + 'Aa1!' }
  }
  const disabledHash = await bcrypt.hash(randomBytes(48).toString('base64url'), 12)
  await db.query('BEGIN')
  try {
    for (const user of users) {
      await db.query(`INSERT INTO auth.users
        (id, email, encrypted_password, email_confirmed_at, created_at, updated_at)
        VALUES ($1, $2, $3, now(), now(), now()) ON CONFLICT (id) DO NOTHING`,
      [user.user_id, user.email, disabledHash])
    }
    await db.query('UPDATE auth.users SET encrypted_password = $1, updated_at = now()', [disabledHash])
    for (const account of Object.values(accounts)) {
      await db.query('UPDATE auth.users SET encrypted_password = $2, updated_at = now() WHERE id = $1',
        [account.user_id, await bcrypt.hash(account.password, 12)])
    }
    const count = (await db.query('SELECT count(*)::integer AS n FROM auth.users')).rows[0].n
    assert.equal(count, 30)
    await db.query('COMMIT')
  } catch (error) { await db.query('ROLLBACK'); throw error }
  const path = join(root, 'database/private/phase5-browser-credentials.json')
  await writeFile(path, JSON.stringify(Object.fromEntries(Object.entries(accounts).map(([label, account]) =>
    [label, { email: account.email, password: account.password }]))), { mode: 0o600 })
  console.log(JSON.stringify({ database: identity.db, historical_auth_compatibility_rows: 30,
    active_test_accounts: 3, credentials: 'database/private/phase5-browser-credentials.json' }))
} finally { await db.end() }
