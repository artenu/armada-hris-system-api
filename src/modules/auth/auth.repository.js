import { pool } from '../../database/pool.js'
export { withTransaction, withUserContext, setUserContext } from '../../database/transaction.js'

export async function findAuthUserByEmail(email) {
  const result = await pool.query(`
    SELECT id, encrypted_password, deleted_at, banned_until, is_anonymous
    FROM auth.users
    WHERE lower(email) = lower($1)
    LIMIT 1
  `, [email])
  return result.rows[0] ?? null
}

export async function findAuthUserById(client, userId) {
  const result = await client.query(`
    SELECT id, deleted_at, banned_until, is_anonymous
    FROM auth.users
    WHERE id = $1
  `, [userId])
  return result.rows[0] ?? null
}

export async function findAppUser(client, userId) {
  const result = await client.query(`
    SELECT user_id, employee_id, email, full_name, status,
           must_change_password, mfa_required, avatar_path
    FROM public.app_users
    WHERE user_id = $1
  `, [userId])
  return result.rows[0] ?? null
}

export async function findActiveRoles(client, userId) {
  const result = await client.query(`
    SELECT role, function_code, company_id
    FROM public.user_roles
    WHERE user_id = $1
      AND valid_from <= now()
      AND (valid_until IS NULL OR valid_until > now())
    ORDER BY role, function_code, company_id
  `, [userId])
  return result.rows
}

export async function insertRefreshSession(client, userId, tokenHash, expiresAt) {
  await client.query(`
    INSERT INTO auth.refresh_sessions (user_id, token_hash, expires_at)
    VALUES ($1, $2, $3)
  `, [userId, tokenHash, expiresAt])
}

export async function lockRefreshSession(client, tokenHash) {
  const result = await client.query(`
    SELECT id, user_id, expires_at, revoked_at
    FROM auth.refresh_sessions
    WHERE token_hash = $1
    FOR UPDATE
  `, [tokenHash])
  return result.rows[0] ?? null
}

export async function revokeRefreshSession(client, sessionId) {
  await client.query(`
    UPDATE auth.refresh_sessions
    SET revoked_at = now(), last_used_at = now()
    WHERE id = $1 AND revoked_at IS NULL
  `, [sessionId])
}

export async function revokeRefreshSessionByHash(tokenHash) {
  await pool.query(`
    UPDATE auth.refresh_sessions
    SET revoked_at = now(), last_used_at = now()
    WHERE token_hash = $1 AND revoked_at IS NULL
  `, [tokenHash])
}

export async function updateAuthPassword(client, userId, passwordHash) {
  const result = await client.query(`
    UPDATE auth.users
    SET encrypted_password = $2, updated_at = now()
    WHERE id = $1 AND deleted_at IS NULL
  `, [userId, passwordHash])
  return result.rowCount
}

export async function completeRequiredPasswordChange(client) {
  await client.query('SELECT public.complete_required_password_change()')
}

export async function revokeAllRefreshSessions(client, userId) {
  await client.query(`
    UPDATE auth.refresh_sessions
    SET revoked_at = now(), last_used_at = now()
    WHERE user_id = $1 AND revoked_at IS NULL
  `, [userId])
}

// Voluntary password change keeps the session that made the change.
export async function revokeOtherRefreshSessions(client, userId, keepTokenHash) {
  await client.query(`
    UPDATE auth.refresh_sessions
    SET revoked_at = now(), last_used_at = now()
    WHERE user_id = $1 AND revoked_at IS NULL AND token_hash IS DISTINCT FROM $2
  `, [userId, keepTokenHash])
}
