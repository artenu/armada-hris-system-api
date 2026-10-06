import { expect, it, vi } from 'vitest'
import { getProfile } from '../src/modules/profile/profile.service.js'

const userId = '00000000-0000-4000-8000-000000000001'
const employeeId = '00000000-0000-4000-8000-000000000002'
const account = { id: userId, employee_id: employeeId, email: 'person@example.test',
  status: 'active', roles: [{ role: 'employee' }] }

function repo(employee = {}) {
  return {
    withUserContext: vi.fn(async (_id, operation) => operation({})),
    findEmployee: vi.fn(async () => ({ id: employeeId, employee_no: 'EMP-1',
      full_name: 'Person', company: 'Company', department: 'Department',
      division: 'Division', position: 'Position', work_location: null,
      work_email: null, mobile_phone: null, employment_status: 'active',
      bank_account_no: 'must-not-leak', base_salary: 1000000, ...employee })),
    findAddresses: vi.fn(async () => [{ address_type: 'domicile',
      street_address: null, village: null, district: null, city: null,
      province: null, postal_code: null, id_number: 'must-not-leak' }])
  }
}

it('returns only the authenticated user’s purpose-built profile fields', async () => {
  const database = repo()
  const result = await getProfile(userId, database, async (id) => {
    expect(id).toBe(userId)
    return account
  })
  expect(database.withUserContext).toHaveBeenCalledWith(userId, expect.any(Function))
  expect(database.findEmployee).toHaveBeenCalledWith(expect.anything(), userId, employeeId)
  expect(database.findAddresses).toHaveBeenCalledWith(expect.anything(), userId, employeeId)
  expect(result.account).toEqual({ user_id: userId, email: account.email,
    status: 'active', roles: account.roles })
  expect(result.employee).toMatchObject({ employee_id: employeeId,
    full_name: 'Person', work_location: null, phone: null })
  expect(result.addresses).toEqual([{ address_type: 'domicile', street_address: null,
    village: null, district: null, city: null, province: null, postal_code: null }])
  expect(JSON.stringify(result)).not.toMatch(/bank_account|base_salary|id_number|1000000|must-not-leak/)
})

it('handles an account without a linked employee without querying employee tables', async () => {
  const database = repo()
  const result = await getProfile(userId, database,
    async () => ({ ...account, employee_id: null }))
  expect(result.employee).toBeNull()
  expect(result.addresses).toEqual([])
  expect(database.withUserContext).not.toHaveBeenCalled()
})

it('handles a missing linked employee row safely', async () => {
  const database = repo()
  database.findEmployee.mockResolvedValueOnce(null)
  const result = await getProfile(userId, database, async () => account)
  expect(result.employee).toBeNull()
  expect(database.findAddresses).not.toHaveBeenCalled()
})

it('does not expose profile data before required password change', async () => {
  const database = repo()
  await expect(getProfile(userId, database,
    async () => ({ ...account, must_change_password: true })))
    .rejects.toMatchObject({ statusCode: 403, code: 'PASSWORD_CHANGE_REQUIRED' })
  expect(database.withUserContext).not.toHaveBeenCalled()
})
