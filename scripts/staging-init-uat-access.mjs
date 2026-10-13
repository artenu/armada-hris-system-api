// Phase 6B staging, run ONCE on the staging server after restoring the UAT data
// package: issue fresh temporary passwords for the UAT accounts and a fresh
// payroll PIN. The data package carries no usable DEV password, PIN or token.
//
//   PGHOST=127.0.0.1 PGPORT=<staging pg port> PGUSER=postgres PGPASSWORD=<admin> \
//   node scripts/staging-init-uat-access.mjs --database armada_ass_staging --out <new file outside the app directory>
//
// Refuses any database whose name does not start with armada_ass_staging and
// any existing --out file. Prints counts only; secrets go to --out, which the
// operator hands to testers through an approved channel and then deletes.
import assert from 'node:assert/strict'
import { randomBytes, randomInt } from 'node:crypto'
import { access, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import bcrypt from 'bcrypt'
import pg from 'pg'

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => index % 2 ? pairs : [...pairs, [value.replace(/^--/, ''), all[index + 1]]], []))
assert.deepEqual(Object.keys(args).sort(), ['database', 'out'], 'Usage: --database armada_ass_staging --out <new file>')
assert.match(args.database, /^armada_ass_staging[a-z0-9_]{0,30}$/, 'Staging databases only')
assert.ok(isAbsolute(args.out), '--out must be an absolute path')
const appRoot = resolve(fileURLToPath(new URL('../', import.meta.url)))
assert.ok(!resolve(args.out).startsWith(appRoot), '--out must be outside the application directory')
assert.equal(process.env.PGUSER, 'postgres', 'Run as the staging cluster administrator')
assert.ok(await access(args.out).then(() => false, () => true), '--out already exists; choose a new file')

const db = new pg.Client({ database: args.database })
await db.connect()
try {
  const identity = (await db.query('SELECT current_database() AS db, current_user AS usr')).rows[0]
  assert.deepEqual(identity, { db: args.database, usr: 'postgres' })
  const password = () => randomBytes(12).toString('base64url') + 'Aa1!'
  const accounts = (await db.query(`SELECT u.user_id::text, u.email, coalesce(string_agg(r.role::text || coalesce(':' || r.function_code, ''), ',' ORDER BY r.role), '') AS roles
    FROM public.app_users u LEFT JOIN public.user_roles r ON r.user_id = u.user_id AND (r.valid_until IS NULL OR r.valid_until > now())
    WHERE u.status = 'active' GROUP BY u.user_id, u.email ORDER BY u.email`)).rows
  const issued = []
  await db.query('BEGIN')
  try {
    for (const account of accounts) {
      const temporary = password()
      await db.query('UPDATE auth.users SET encrypted_password=$1 WHERE id=$2', [await bcrypt.hash(temporary, 12), account.user_id])
      await db.query('UPDATE public.app_users SET must_change_password=true WHERE user_id=$1', [account.user_id])
      issued.push({ login: account.email, roles: account.roles, temporary_password: temporary })
    }
    await db.query('DELETE FROM auth.refresh_sessions')
    const pin = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const updated = await db.query(`UPDATE public.payroll_access_control SET pin_hash=extensions.crypt($1, extensions.gen_salt('bf',10)), updated_at=now()`, [pin])
    assert.equal(updated.rowCount, 1)
    await db.query('COMMIT')
    // Written only after COMMIT; exclusive create never overwrites. If this fails, rerun with a new --out.
    await writeFile(args.out, JSON.stringify({ database: args.database, issued_at: new Date().toISOString(),
      note: 'Temporary UAT credentials. Every account must change its password at first login. Delete after hand-over.',
      payroll_pin: pin, accounts: issued }, null, 2), { flag: 'wx', mode: 0o600 })
  } catch (error) { await db.query('ROLLBACK').catch(() => {}); throw error }
  console.log(JSON.stringify({ database: args.database, accounts_issued: issued.length, payroll_pin_reset: true, credentials_file: 'written to --out' }))
} finally { await db.end() }
