import { attendance, attendanceError } from './attendance.service.js'

export function attendanceController(action, schema) {
  return async (request, reply) => {
    const parsed = schema.safeParse(action === 'today' || action === 'history' ? request.query : request.body)
    if (!parsed.success || ((action === 'check-in' || action === 'check-out') && Object.keys(request.query).length)) {
      return reply.code(400).send({ error: 'INVALID_REQUEST' })
    }
    try { return await attendance(request.authUserId, action, parsed.data) }
    catch (error) {
      const safe = attendanceError(error)
      return reply.code(safe.statusCode).send({ error: safe.code })
    }
  }
}
