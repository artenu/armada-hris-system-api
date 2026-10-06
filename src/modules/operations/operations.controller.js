import { operate, operationError } from './operations.service.js'
import { idSchema, empty } from './operations.schema.js'
export function operationController(descriptor, schema, usesId=false) {
 return async (request,reply) => {
  const parsed = schema.safeParse(request.method==='GET' ? request.query : request.body ?? {})
  const id = usesId ? idSchema.safeParse(request.params) : empty.safeParse(request.params)
  if (!parsed.success || !id.success || (request.method!=='GET' && Object.keys(request.query).length)) return reply.code(400).send({ error:'INVALID_REQUEST' })
  try { return await operate(request.authUserId,descriptor,{ ...parsed.data,...id.data }) }
  catch(error) { const safe=operationError(error); return reply.code(safe.statusCode).send({ error:safe.code }) }
 }
}
