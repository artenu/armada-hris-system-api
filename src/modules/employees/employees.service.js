import { getMe, LoginError } from '../auth/auth.service.js'
import * as repository from './employees.repository.js'

export async function authorizeDirectory(userId, getAuthorizedUser = getMe) {
  const user = await getAuthorizedUser(userId)
  if (user.must_change_password) throw new LoginError(403, 'PASSWORD_CHANGE_REQUIRED')
  const permitted = user.roles.some((role) => role.role === 'super_admin' ||
    (role.role === 'function_admin' && role.function_code === 'HCGA'))
  if (!permitted) throw new LoginError(403, 'FORBIDDEN')
  return user
}

export async function getEmployees(userId, query, repo = repository, authorize = authorizeDirectory) {
  await authorize(userId)
  return repo.withUserContext(userId, async (client) => {
    const result = await repo.listEmployees(client, query)
    return { items: result.rows.map((row) => ({
      id: row.id, employee_no: row.employee_no, full_name: row.full_name,
      status: row.status, company_id: row.company_id, company: row.company,
      department_id: row.department_id, department: row.department,
      division_id: row.division_id, division: row.division,
      position_id: row.position_id, position: row.position,
      work_location_id: row.work_location_id, work_location: row.work_location,
      employment_type_id: row.employment_type_id, employment_type: row.employment_type
    })), total: result.total, page: query.page, page_size: query.page_size }
  })
}

export async function getReferences(userId, kind, repo = repository, authorize = authorizeDirectory) {
  await authorize(userId)
  return repo.withUserContext(userId, async (client) => ({
    items: await repo.listReferences(client, kind)
  }))
}

export async function getEmployeeDetail(userId, id, repo = repository, authorize = authorizeDirectory) {
  await authorize(userId)
  return repo.withUserContext(userId, client => repo.findEmployeeDetail(client, id))
}

export async function addEmployee(userId, input, repo = repository, authorize = authorizeDirectory) {
  await authorize(userId)
  return repo.withUserContext(userId, async client => {
    const id = input.employment_relationship
      ? await repo.createEmployeeLifecycle(client, input) : await repo.createEmployee(client, input)
    return { id, employee: await repo.findEmployeeDetail(client, id) }
  })
}

export async function editEmployee(userId, id, input, repo = repository, authorize = authorizeDirectory) {
  await authorize(userId)
  return repo.withUserContext(userId, async client => {
    await repo.updateEmployee(client, id, input)
    if (Object.hasOwn(input, 'education_level')) await repo.setEmployeeEducation(client, id, input.education_level)
    return { employee: await repo.findEmployeeDetail(client, id) }
  })
}
