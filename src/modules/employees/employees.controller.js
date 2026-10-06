import { LoginError } from '../auth/auth.service.js'
import { directoryQuerySchema, referenceKinds } from './employees.schema.js'
import { getEmployees, getReferences } from './employees.service.js'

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
