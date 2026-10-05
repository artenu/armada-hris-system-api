import { describe, expect, it, vi } from 'vitest'
import bcrypt from 'bcrypt'
import { createHash } from 'node:crypto'
import { login, changeRequiredPassword, PASSWORD_BCRYPT_COST } from '../src/modules/auth/auth.service.js'

const userId = '00000000-0000-4000-8000-000000000001'

async function fakeRepo(overrides = {}) {
  const repo = {
    findAuthUserByEmail: vi.fn().mockResolvedValue({
      id: userId,
      encrypted_password: await bcrypt.hash('example-password', 4),
      deleted_at: null,
      banned_until: null,
      is_anonymous: false
    }),
    withUserContext: vi.fn(async (_id, operation) => operation({})),
    findAppUser: vi.fn().mockResolvedValue({
      user_id: userId, status: 'active', must_change_password: true,
      mfa_required: false, email: 'example@example.test'
    }),
    findActiveRoles: vi.fn().mockResolvedValue([{ role: 'employee' }]),
    insertRefreshSession: vi.fn().mockResolvedValue()
  }
  return Object.assign(repo, overrides)
}

describe('login', () => {
  it('keeps the UUID, password-change flag, and stores only a refresh hash', async () => {
    const repo = await fakeRepo()
    const signed = vi.fn().mockResolvedValue('access-jwt')
    const result = await login({ email: 'example@example.test', password: 'example-password' }, signed, repo)

    expect(repo.withUserContext).toHaveBeenCalledWith(userId, expect.any(Function))
    expect(signed).toHaveBeenCalledWith({ sub: userId })
    expect(result.user.must_change_password).toBe(true)
    expect(result.user.roles).toEqual([{ role: 'employee' }])
    expect(result.accessToken).toBe('access-jwt')
    expect(repo.insertRefreshSession).toHaveBeenCalledWith(
      expect.anything(), userId,
      createHash('sha256').update(result.refreshToken).digest('hex'),
      expect.any(Date)
    )
    expect(JSON.stringify(result.user)).not.toContain('encrypted_password')
  })

  it('rejects bad credentials before entering user context', async () => {
    const repo = await fakeRepo()
    await expect(login({ email: 'example@example.test', password: 'wrong' }, vi.fn(), repo))
      .rejects.toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' })
    expect(repo.withUserContext).not.toHaveBeenCalled()
  })

  it.each([
    ['disabled', false, 'INVALID_CREDENTIALS'],
    ['suspended', false, 'INVALID_CREDENTIALS'],
    ['invited', false, 'INVITED_LOGIN_PENDING_REVIEW'],
    ['active', true, 'MFA_REQUIRED']
  ])('issues no tokens for %s status with MFA=%s', async (status, mfa, code) => {
    const repo = await fakeRepo()
    repo.findAppUser.mockResolvedValue({ user_id: userId, status, mfa_required: mfa })
    const signed = vi.fn()
    await expect(login({ email: 'example@example.test', password: 'example-password' }, signed, repo))
      .rejects.toMatchObject({ code })
    expect(signed).not.toHaveBeenCalled()
    expect(repo.insertRefreshSession).not.toHaveBeenCalled()
  })
})

describe('required password change', () => {
  async function passwordRepo(user = {}) {
    const state = { passwordHash: null, mustChangePassword: true,
      sessions: [{ revoked_at: null }, { revoked_at: null }] }
    const repo = {
      withUserContext: vi.fn(async (_id, operation) => {
        const before = structuredClone(state)
        try { return await operation({}) } catch (error) {
          Object.assign(state, before)
          throw error
        }
      }),
      findAuthUserById: vi.fn().mockResolvedValue({
        id: userId, deleted_at: null, banned_until: null, is_anonymous: false
      }),
      findAppUser: vi.fn().mockResolvedValue({
        user_id: userId, status: 'active', must_change_password: true,
        mfa_required: false, ...user
      }),
      updateAuthPassword: vi.fn(async (_client, id, hash) => {
        expect(id).toBe(userId)
        state.passwordHash = hash
        return 1
      }),
      completeRequiredPasswordChange: vi.fn(async () => {
        state.mustChangePassword = false
      }),
      revokeAllRefreshSessions: vi.fn(async (_client, id) => {
        expect(id).toBe(userId)
        for (const session of state.sessions) session.revoked_at = new Date()
      })
    }
    return { repo, state }
  }

  it.each([
    [{ must_change_password: false }, 'PASSWORD_CHANGE_NOT_REQUIRED'],
    [{ status: 'disabled' }, 'UNAUTHORIZED'],
    [{ status: 'suspended' }, 'UNAUTHORIZED'],
    [{ mfa_required: true }, 'MFA_REQUIRED']
  ])('rejects ineligible account %j', async (user, code) => {
    const { repo } = await passwordRepo(user)
    await expect(changeRequiredPassword(userId, 'ValidPassword123!', repo))
      .rejects.toMatchObject({ code })
    expect(repo.updateAuthPassword).not.toHaveBeenCalled()
  })

  it('updates the bcrypt hash, completes the flag, and revokes every session', async () => {
    const { repo, state } = await passwordRepo()
    await changeRequiredPassword(userId, 'ValidPassword123!', repo)
    expect(PASSWORD_BCRYPT_COST).toBe(12)
    expect(await bcrypt.compare('ValidPassword123!', state.passwordHash)).toBe(true)
    expect(repo.completeRequiredPasswordChange).toHaveBeenCalledOnce()
    expect(state.mustChangePassword).toBe(false)
    expect(state.sessions.every((session) => session.revoked_at instanceof Date)).toBe(true)
  })

  it('rolls back password and session changes when completion fails', async () => {
    const { repo, state } = await passwordRepo()
    repo.completeRequiredPasswordChange.mockRejectedValueOnce(new Error('completion failed'))
    await expect(changeRequiredPassword(userId, 'ValidPassword123!', repo))
      .rejects.toThrow('completion failed')
    expect(state.passwordHash).toBeNull()
    expect(state.mustChangePassword).toBe(true)
    expect(state.sessions.every((session) => session.revoked_at === null)).toBe(true)
    expect(repo.revokeAllRefreshSessions).not.toHaveBeenCalled()
  })

  it('rolls back the hash and completed flag when session revocation fails', async () => {
    const { repo, state } = await passwordRepo()
    repo.revokeAllRefreshSessions.mockRejectedValueOnce(new Error('revocation failed'))
    await expect(changeRequiredPassword(userId, 'ValidPassword123!', repo))
      .rejects.toThrow('revocation failed')
    expect(state.passwordHash).toBeNull()
    expect(state.mustChangePassword).toBe(true)
    expect(state.sessions.every((session) => session.revoked_at === null)).toBe(true)
  })
})
