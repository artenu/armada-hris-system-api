import { expect, it, vi } from 'vitest'
import { authorizeDirectory, getEmployees, getReferences, addEmployee, editEmployee } from '../src/modules/employees/employees.service.js'

const userId = '00000000-0000-4000-8000-000000000001'
const hcga = { roles: [{ role: 'function_admin', function_code: 'HCGA' }], must_change_password: false }
const query = { page: 1, page_size: 20 }

it('allows only active Super Admin or HCGA function roles', async () => {
  await expect(authorizeDirectory(userId, async () => hcga)).resolves.toEqual(hcga)
  await expect(authorizeDirectory(userId, async () => ({ ...hcga,
    roles: [{ role: 'super_admin' }] }))).resolves.toBeTruthy()
  for (const roles of [[{ role: 'employee' }],
    [{ role: 'function_admin', function_code: 'DIRECTOR' }]]) {
    await expect(authorizeDirectory(userId, async () => ({ ...hcga, roles })))
      .rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' })
  }
  await expect(authorizeDirectory(userId, async () => ({ ...hcga, must_change_password: true })))
    .rejects.toMatchObject({ statusCode: 403, code: 'PASSWORD_CHANGE_REQUIRED' })
})

it('returns only allowed directory fields under user context', async () => {
  const repo = { withUserContext: vi.fn(async (_id, action) => action({})),
    listEmployees: vi.fn(async () => ({ total: 1, rows: [{ id: 'employee-id',
      employee_no: 'EMP-1', full_name: 'Person', status: 'active',
      company_id: 'company-id', company: 'Company', position: 'Position',
      bank_account_no: 'do-not-leak', npwp_number: 'do-not-leak',
      base_salary: 1000000 }] })) }
  const result = await getEmployees(userId, query, repo, async () => hcga)
  expect(repo.withUserContext).toHaveBeenCalledWith(userId, expect.any(Function))
  expect(repo.listEmployees).toHaveBeenCalledWith(expect.anything(), query)
  expect(result).toMatchObject({ total: 1, page: 1, page_size: 20,
    items: [{ employee_no: 'EMP-1', company: 'Company' }] })
  expect(JSON.stringify(result)).not.toMatch(/bank|npwp|salary|1000000|do-not-leak/i)
})

it('loads reference rows only after directory authorization', async () => {
  const repo = { withUserContext: vi.fn(async (_id, action) => action({})),
    listReferences: vi.fn(async () => [{ id: 'id', name: 'Company' }]) }
  expect(await getReferences(userId, 'companies', repo, async () => hcga))
    .toEqual({ items: [{ id: 'id', name: 'Company' }] })
  expect(repo.withUserContext).toHaveBeenCalledWith(userId, expect.any(Function))
})

it('creates V17 lifecycle atomically and saves education only through narrow compatibility functions', async () => {
  const repo = { withUserContext: vi.fn(async (_id, action) => action({})),
    createEmployeeLifecycle: vi.fn(async () => 'new-id'), createEmployee: vi.fn(),
    updateEmployee: vi.fn(), setEmployeeEducation: vi.fn(),
    findEmployeeDetail: vi.fn(async () => ({ id: 'new-id' })) }
  const input = { employment_relationship: 'pkwt', education_level: 'S1' }
  expect((await addEmployee(userId, input, repo, async () => hcga)).id).toBe('new-id')
  expect(repo.createEmployeeLifecycle).toHaveBeenCalledWith(expect.anything(), input)
  expect(repo.createEmployee).not.toHaveBeenCalled()
  await editEmployee(userId, 'new-id', { education_level: null }, repo, async () => hcga)
  expect(repo.setEmployeeEducation).toHaveBeenCalledWith(expect.anything(), 'new-id', null)
})
