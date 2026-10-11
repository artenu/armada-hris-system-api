import bcrypt from 'bcrypt'
import * as repository from './auth.repository.js'
import { createRefreshToken, hashRefreshToken, REFRESH_TOKEN_SECONDS } from './auth.tokens.js'

export class LoginError extends Error {
  constructor(statusCode, code) {
    super(code)
    this.statusCode = statusCode
    this.code = code
  }
}

const denied = () => new LoginError(401, 'INVALID_CREDENTIALS')
const unauthorized = () => new LoginError(401, 'UNAUTHORIZED')
// New hashes use bcrypt cost 12; bcrypt.compare continues to read legacy hashes.
export const PASSWORD_BCRYPT_COST = 12

function authUserAllowed(user) {
  return user && !user.deleted_at && !user.is_anonymous &&
    (!user.banned_until || new Date(user.banned_until) <= new Date())
}

function appUserAllowed(user) {
  return user && user.status === 'active' && !user.mfa_required
}

function profile(user, roles) {
  return {
    id: user.user_id,
    employee_id: user.employee_id,
    email: user.email,
    full_name: user.full_name,
    status: user.status,
    must_change_password: user.must_change_password,
    mfa_required: user.mfa_required,
    avatar_path: user.avatar_path,
    roles
  }
}

export async function login({ email, password }, signAccessToken, repo = repository) {
  const authUser = await repo.findAuthUserByEmail(email)
  if (!authUser || !authUser.encrypted_password ||
      !(await bcrypt.compare(password, authUser.encrypted_password))) {
    throw denied()
  }

  if (!authUserAllowed(authUser)) {
    throw denied()
  }

  return repo.withUserContext(authUser.id, async (client) => {
    const user = await repo.findAppUser(client, authUser.id)
    if (!user || user.status === 'disabled' || user.status === 'suspended') {
      throw denied()
    }
    if (user.status === 'invited') {
      throw new LoginError(403, 'INVITED_LOGIN_PENDING_REVIEW')
    }
    if (user.mfa_required) {
      throw new LoginError(403, 'MFA_REQUIRED')
    }

    const roles = await repo.findActiveRoles(client, authUser.id)
    const accessToken = await signAccessToken({ sub: authUser.id })
    const refreshToken = createRefreshToken()
    await repo.insertRefreshSession(
      client,
      authUser.id,
      refreshToken.hash,
      new Date(Date.now() + REFRESH_TOKEN_SECONDS * 1000)
    )

    return {
      accessToken,
      refreshToken: refreshToken.raw,
      user: profile(user, roles)
    }
  })
}

export async function getMe(userId, repo = repository) {
  return repo.withUserContext(userId, async (client) => {
    const authUser = await repo.findAuthUserById(client, userId)
    const user = await repo.findAppUser(client, userId)
    if (!authUserAllowed(authUser) || !appUserAllowed(user)) {
      throw unauthorized()
    }
    const roles = await repo.findActiveRoles(client, userId)
    return profile(user, roles)
  })
}

export async function refresh(rawToken, signAccessToken, repo = repository) {
  if (!rawToken) throw unauthorized()
  const tokenHash = hashRefreshToken(rawToken)

  return repo.withTransaction(async (client) => {
    const session = await repo.lockRefreshSession(client, tokenHash)
    if (!session || session.revoked_at || new Date(session.expires_at) <= new Date()) {
      throw unauthorized()
    }

    await repo.setUserContext(client, session.user_id)
    const authUser = await repo.findAuthUserById(client, session.user_id)
    const user = await repo.findAppUser(client, session.user_id)
    if (!authUserAllowed(authUser) || !appUserAllowed(user)) {
      throw unauthorized()
    }

    const accessToken = await signAccessToken({ sub: session.user_id })
    const newToken = createRefreshToken()
    await repo.revokeRefreshSession(client, session.id)
    await repo.insertRefreshSession(
      client, session.user_id, newToken.hash,
      new Date(Date.now() + REFRESH_TOKEN_SECONDS * 1000)
    )
    return { accessToken, refreshToken: newToken.raw }
  })
}

export async function logout(rawToken, repo = repository) {
  if (rawToken) {
    await repo.revokeRefreshSessionByHash(hashRefreshToken(rawToken))
  }
}

export async function changeRequiredPassword(userId, newPassword, repo = repository) {
  return repo.withUserContext(userId, async (client) => {
    const authUser = await repo.findAuthUserById(client, userId)
    const user = await repo.findAppUser(client, userId)
    if (!authUserAllowed(authUser) || !user || user.status !== 'active') {
      throw unauthorized()
    }
    if (user.mfa_required) {
      throw new LoginError(403, 'MFA_REQUIRED')
    }
    if (!user.must_change_password) {
      throw new LoginError(403, 'PASSWORD_CHANGE_NOT_REQUIRED')
    }

    const passwordHash = await bcrypt.hash(newPassword, PASSWORD_BCRYPT_COST)
    if (await repo.updateAuthPassword(client, userId, passwordHash) !== 1) {
      throw unauthorized()
    }
    await repo.completeRequiredPasswordChange(client)
    await repo.revokeAllRefreshSessions(client, userId)
  })
}

// V17 "Pengaturan > Ganti kata sandi" (supabase.auth.updateUser({ password })).
// Same password policy and hashing as the required change; other sessions are
// revoked and the current one continues, as V17 kept the user signed in.
export async function changeOwnPassword(userId, newPassword, currentRefreshToken, repo = repository) {
  return repo.withUserContext(userId, async (client) => {
    const authUser = await repo.findAuthUserById(client, userId)
    const user = await repo.findAppUser(client, userId)
    if (!authUserAllowed(authUser) || !user || user.status !== 'active') throw unauthorized()
    if (user.mfa_required) throw new LoginError(403, 'MFA_REQUIRED')
    if (user.must_change_password) throw new LoginError(403, 'PASSWORD_CHANGE_REQUIRED')
    const passwordHash = await bcrypt.hash(newPassword, PASSWORD_BCRYPT_COST)
    if (await repo.updateAuthPassword(client, userId, passwordHash) !== 1) throw unauthorized()
    await repo.revokeOtherRefreshSessions(client, userId, currentRefreshToken ? hashRefreshToken(currentRefreshToken) : null)
  })
}
