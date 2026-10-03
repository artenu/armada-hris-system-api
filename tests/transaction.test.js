import { beforeEach, expect, it, vi } from 'vitest'

const client = vi.hoisted(() => ({ query: vi.fn(), release: vi.fn() }))
const pool = vi.hoisted(() => ({ connect: vi.fn(async () => client) }))
vi.mock('../src/database/pool.js', () => ({ pool }))

import { withTransaction, withUserContext } from '../src/database/transaction.js'

beforeEach(() => {
  vi.clearAllMocks()
  client.query.mockResolvedValue({ rows: [] })
})

it('uses one client and parameterized local user context before committing', async () => {
  const userId = '00000000-0000-4000-8000-000000000001'
  await withUserContext(userId, (connection) => connection.query('SELECT auth.uid()'))
  expect(pool.connect).toHaveBeenCalledOnce()
  expect(client.query.mock.calls).toEqual([
    ['BEGIN'],
    ["SELECT set_config('app.user_id', $1, true)", [userId]],
    ['SELECT auth.uid()'],
    ['COMMIT']
  ])
  expect(client.release).toHaveBeenCalledOnce()
})

it('rolls back and releases the client when work fails', async () => {
  const failure = new Error('test failure')
  await expect(withTransaction(async () => { throw failure })).rejects.toBe(failure)
  expect(client.query.mock.calls).toEqual([['BEGIN'], ['ROLLBACK']])
  expect(client.release).toHaveBeenCalledOnce()
})
