import { expect, it, vi } from 'vitest'
import { findEmployee, findAddresses } from '../src/modules/profile/profile.repository.js'

const userId = '00000000-0000-4000-8000-000000000001'
const employeeId = '00000000-0000-4000-8000-000000000002'

it('scopes employee and address SQL to both the JWT user and linked employee', async () => {
  const client = { query: vi.fn(async () => ({ rows: [] })) }
  expect(await findEmployee(client, userId, employeeId)).toBeNull()
  expect(await findAddresses(client, userId, employeeId)).toEqual([])
  expect(client.query.mock.calls[0][0]).toMatch(/FROM public\.employee_directory e/)
  for (const [sql, parameters] of client.query.mock.calls) {
    expect(sql).toMatch(/au\.user_id = \$1 AND au\.employee_id =/)
    expect(sql).toMatch(/= \$2/)
    expect(sql).not.toMatch(/bank_account|salary|npwp|id_number|SELECT\s+e\.\*/i)
    expect(parameters).toEqual([userId, employeeId])
  }
})
