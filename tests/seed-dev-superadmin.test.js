import { expect, it, vi } from 'vitest'
import { SUPER_ADMIN, generateSuperAdminPassword, seedSuperAdmin } from '../scripts/seed-dev-superadmin.mjs'

function fakeClient({ database = 'armada_ass_dev', role = 'postgres', existing = [], hasRole = true, synced = 1, fail } = {}) {
  const calls = []
  return { calls, async query(sql, values) {
    calls.push([sql, values])
    if (sql.startsWith('SELECT current_database()')) return { rows: [{ database, role }] }
    if (fail && sql.includes(fail)) throw new Error('boom')
    if (sql.startsWith('SELECT id, email FROM auth.users')) return { rows: existing }
    if (sql.startsWith('SELECT 1 FROM public.user_roles')) return { rowCount: hasRole ? 1 : 0, rows: [] }
    if (sql.startsWith('UPDATE public.app_users')) return { rowCount: synced, rows: [] }
    return { rowCount: 1, rows: [] }
  } }
}

it('generates passwords that satisfy the standalone password policy', () => {
  for (let i = 0; i < 50; i++) {
    const value = generateSuperAdminPassword()
    expect(value.length).toBeGreaterThanOrEqual(12)
    expect(/[A-Z]/.test(value) && /[a-z]/.test(value) && /\d/.test(value) && /[^A-Za-z0-9]/.test(value)).toBe(true)
  }
})

it('refuses any target other than local armada_ass_dev as postgres', async () => {
  const client = fakeClient({ database: 'armada_ass_prod' })
  await expect(seedSuperAdmin({ client, appendCredentials: vi.fn() })).rejects.toMatchObject({ code: 'LOCAL_DEV_TARGET_REQUIRED' })
  expect(client.calls).toHaveLength(1)
})

it('creates one synthetic Super Admin and appends only its credential', async () => {
  const client = fakeClient(); const appendCredentials = vi.fn(async () => async () => {})
  expect(await seedSuperAdmin({ client, appendCredentials, password: 'Dev-Only-Password-1' })).toEqual({ status: 'super-admin-seeded' })
  const insert = client.calls.find(([sql]) => sql.startsWith('INSERT INTO auth.users'))
  expect(insert[1][2]).toMatch(/^\$2[aby]\$12\$/)
  expect(insert[1]).not.toContain('Dev-Only-Password-1')
  expect(client.calls.some(([sql]) => sql.includes("'super_admin'"))).toBe(true)
  expect(appendCredentials).toHaveBeenCalledWith({ [SUPER_ADMIN.username]: 'Dev-Only-Password-1' }, [{ username: SUPER_ADMIN.username }])
  expect(client.calls.at(-1)[0]).toBe('COMMIT')
})

it('is idempotent and detects drift without writing', async () => {
  const appendCredentials = vi.fn()
  const seeded = fakeClient({ existing: [{ id: SUPER_ADMIN.id, email: SUPER_ADMIN.email }] })
  expect(await seedSuperAdmin({ client: seeded, appendCredentials })).toEqual({ status: 'already-seeded' })
  expect(seeded.calls.some(([sql]) => sql.startsWith('INSERT'))).toBe(false)
  await expect(seedSuperAdmin({ client: fakeClient({ existing: [{ id: SUPER_ADMIN.id, email: SUPER_ADMIN.email }], hasRole: false }), appendCredentials }))
    .rejects.toMatchObject({ code: 'SUPER_ADMIN_FIXTURE_DRIFT' })
  expect(appendCredentials).not.toHaveBeenCalled()
})

it('rolls back and restores the credential file when the transaction fails', async () => {
  const undo = vi.fn(async () => {})
  const client = fakeClient({ fail: 'COMMIT' })
  await expect(seedSuperAdmin({ client, appendCredentials: async () => undo })).rejects.toMatchObject({ code: 'SEED_ROLLED_BACK' })
  expect(undo).toHaveBeenCalled()
  expect(client.calls.at(-1)[0]).toBe('ROLLBACK')
  await expect(seedSuperAdmin({ client: fakeClient({ synced: 0 }), appendCredentials: vi.fn() })).rejects.toMatchObject({ code: 'APP_USER_SYNC_TRIGGER_REQUIRED' })
})
