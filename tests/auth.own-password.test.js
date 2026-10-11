import { expect, it, vi } from 'vitest'
import bcrypt from 'bcrypt'
import { createHash } from 'node:crypto'
import { changeOwnPassword } from '../src/modules/auth/auth.service.js'

const userId = '00000000-0000-4000-8000-000000000001'
function repoFor(user = {}) {
  const state = { hash: null, kept: undefined }
  const repo = {
    withUserContext: vi.fn(async (_id, operation) => operation({})),
    findAuthUserById: vi.fn().mockResolvedValue({ id: userId, deleted_at: null, banned_until: null, is_anonymous: false }),
    findAppUser: vi.fn().mockResolvedValue({ user_id: userId, status: 'active', must_change_password: false, mfa_required: false, ...user }),
    updateAuthPassword: vi.fn(async (_client, _id, hash) => { state.hash = hash; return 1 }),
    revokeOtherRefreshSessions: vi.fn(async (_client, _id, keep) => { state.kept = keep }),
    revokeAllRefreshSessions: vi.fn()
  }
  return { repo, state }
}

it('hashes the new password and revokes only the other sessions', async () => {
  const { repo, state } = repoFor()
  await changeOwnPassword(userId, 'ValidPassword123!', 'raw-refresh-token', repo)
  expect(await bcrypt.compare('ValidPassword123!', state.hash)).toBe(true)
  expect(state.hash).toMatch(/^\$2[aby]\$12\$/)
  expect(state.kept).toBe(createHash('sha256').update('raw-refresh-token').digest('hex'))
  expect(repo.revokeAllRefreshSessions).not.toHaveBeenCalled()
})

it.each([
  [{ status: 'suspended' }, 'UNAUTHORIZED'],
  [{ mfa_required: true }, 'MFA_REQUIRED'],
  [{ must_change_password: true }, 'PASSWORD_CHANGE_REQUIRED']
])('refuses ineligible accounts %j', async (user, code) => {
  const { repo } = repoFor(user)
  await expect(changeOwnPassword(userId, 'ValidPassword123!', null, repo)).rejects.toMatchObject({ code })
  expect(repo.updateAuthPassword).not.toHaveBeenCalled()
})
