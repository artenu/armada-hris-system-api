// Phase 4.8 DEV fixture extension: one synthetic Super Admin login, needed to
// verify the V17 "Akun" and "Organisasi" screens (Super Admin only in V17).
// Local armada_ass_dev as postgres only; idempotent; the generated password is
// written only to the git-ignored private credential file. No production code
// path imports this script.
import { randomBytes, randomInt } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import bcrypt from 'bcrypt'
import dotenv from 'dotenv'
import pg from 'pg'
import { PASSWORD_COST, SeedError, appendLocalCredentials, assertIgnoredCredentialPath, backendRoot, validateTarget } from './seed-dev.mjs'

export const SUPER_ADMIN = Object.freeze({
  id: 'd0000000-0000-4000-8000-00000000a001',
  username: 'dev.superadmin',
  email: 'dev.superadmin@auth.ass.armada.internal',
  full_name: 'DEV Super Admin'
})

export function generateSuperAdminPassword() {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#%^*_-+=']
  const chars = [...sets.map(set => set[randomInt(set.length)]), ...randomBytes(18).toString('base64url')]
  for (let index = chars.length - 1; index > 0; index--) { const swap = randomInt(index + 1); [chars[index], chars[swap]] = [chars[swap], chars[index]] }
  return chars.join('')
}

export async function seedSuperAdmin({ client, appendCredentials = appendLocalCredentials, password = generateSuperAdminPassword() }) {
  const identity = (await client.query('SELECT current_database() AS database, current_user AS role')).rows[0]
  if (identity.database !== 'armada_ass_dev' || identity.role !== 'postgres') throw new SeedError('LOCAL_DEV_TARGET_REQUIRED')
  await client.query('BEGIN')
  let undo = null
  try {
    const existing = (await client.query('SELECT id, email FROM auth.users WHERE id = $1 OR lower(email) = $2', [SUPER_ADMIN.id, SUPER_ADMIN.email])).rows
    if (existing.length) {
      if (existing.length !== 1 || existing[0].id !== SUPER_ADMIN.id || existing[0].email !== SUPER_ADMIN.email) throw new SeedError('SUPER_ADMIN_FIXTURE_DRIFT')
      const role = await client.query("SELECT 1 FROM public.user_roles WHERE user_id = $1 AND role = 'super_admin' AND valid_until IS NULL", [SUPER_ADMIN.id])
      if (!role.rowCount) throw new SeedError('SUPER_ADMIN_FIXTURE_DRIFT')
      await client.query('COMMIT')
      return { status: 'already-seeded' }
    }
    const hash = await bcrypt.hash(password, PASSWORD_COST)
    // The auth.users trigger restored in migration 024 creates the app_users row.
    await client.query(`INSERT INTO auth.users(id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
      VALUES ($1, $2, $3, now(), '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('username', $4::text, 'full_name', $5::text), now(), now())`,
    [SUPER_ADMIN.id, SUPER_ADMIN.email, hash, SUPER_ADMIN.username, SUPER_ADMIN.full_name])
    const account = await client.query("UPDATE public.app_users SET full_name = $2, status = 'active', must_change_password = false, mfa_required = false WHERE user_id = $1", [SUPER_ADMIN.id, SUPER_ADMIN.full_name])
    if (account.rowCount !== 1) throw new SeedError('APP_USER_SYNC_TRIGGER_REQUIRED')
    await client.query("INSERT INTO public.user_roles(user_id, role) VALUES ($1, 'super_admin')", [SUPER_ADMIN.id])
    undo = await appendCredentials({ [SUPER_ADMIN.username]: password }, [{ username: SUPER_ADMIN.username }])
    await client.query('COMMIT')
    return { status: 'super-admin-seeded' }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if (undo) await undo().catch(() => {})
    throw error instanceof SeedError ? error : new SeedError('SEED_ROLLED_BACK')
  }
}

async function main() {
  dotenv.config({ path: join(backendRoot, '.env'), quiet: true })
  if (process.env.DATABASE_URL) throw new SeedError('DATABASE_URL_NOT_SUPPORTED')
  const config = { nodeEnv: process.env.NODE_ENV, host: process.env.DB_HOST, port: process.env.DB_PORT, database: process.env.DB_NAME, user: 'postgres' }
  validateTarget(config)
  assertIgnoredCredentialPath()
  const adminPassword = process.env.DEV_SEED_ADMIN_PASSWORD ?? (await readFile(join(backendRoot, 'database/private/admin-password.txt'), 'utf8')).trim()
  const client = new pg.Client({ host: config.host, port: Number(config.port), database: config.database, user: config.user, password: adminPassword, connectionTimeoutMillis: 5000 })
  try {
    await client.connect()
    const result = await seedSuperAdmin({ client })
    console.log('DEV Super Admin seed: ' + result.status + '. Target: localhost:5432/armada_ass_dev.')
  } finally { await client.end().catch(() => {}) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error('DEV Super Admin seed failed: ' + (error instanceof SeedError ? error.code : 'UNEXPECTED_ERROR')); process.exitCode = 1 })
}
