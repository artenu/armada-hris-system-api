import { LoginError } from '../auth/auth.service.js'
import { directoryQuerySchema, employeeIdSchema, employeeCreateSchema, employeeUpdateSchema, referenceKinds } from './employees.schema.js'
import { getEmployees, getReferences, getEmployeeDetail, addEmployee, editEmployee } from './employees.service.js'
import { domainError } from '../../shared/domain.js'

function sendError(error, reply) {
  if (error instanceof LoginError) return reply.code(error.statusCode).send({ error: error.code })
  throw error
}

export async function employeeListController(request, reply) {
  const parsed = directoryQuerySchema.safeParse(request.query)
  if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST' })
  try { return await getEmployees(request.authUserId, parsed.data) }
  catch (error) { return sendError(error, reply) }
}

export async function referenceController(request, reply) {
  const kind = request.params.kind
  if (!referenceKinds.includes(kind)) return reply.code(404).send({ error: 'NOT_FOUND' })
  try { return await getReferences(request.authUserId, kind) }
  catch (error) { return sendError(error, reply) }
}

function employeeError(error, reply) {
  const safe = domainError(error, 'EMPLOYEE_UNAVAILABLE')
  return reply.code(safe.statusCode).send(safe.body)
}

export async function employeeDetailController(request, reply) {
  const parsed = employeeIdSchema.safeParse(request.params)
  if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST' })
  try {
    const employee = await getEmployeeDetail(request.authUserId, parsed.data.id)
    return employee ? { employee } : reply.code(404).send({ error: 'NOT_FOUND' })
  } catch (error) { return employeeError(error, reply) }
}

export async function employeeCreateController(request, reply) {
  const parsed = employeeCreateSchema.safeParse(request.body)
  if (!parsed.success) return reply.code(400).send({ error: 'INVALID_REQUEST' })
  try { return reply.code(201).send(await addEmployee(request.authUserId, parsed.data)) }
  catch (error) { return employeeError(error, reply) }
}

export async function employeeUpdateController(request, reply) {
  const id = employeeIdSchema.safeParse(request.params)
  const body = employeeUpdateSchema.safeParse(request.body)
  if (!id.success || !body.success) return reply.code(400).send({ error: 'INVALID_REQUEST' })
  try {
    const result = await editEmployee(request.authUserId, id.data.id, body.data)
    return result ?? reply.code(404).send({ error: 'NOT_FOUND' })
  }
  catch (error) { return employeeError(error, reply) }
}
