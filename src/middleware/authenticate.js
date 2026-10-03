import { z } from 'zod'
import { env } from '../config/env.js'

export async function authenticate(request, reply) {
  if (!env.JWT_ACCESS_SECRET) {
    return reply.code(503).send({ error: 'AUTH_NOT_CONFIGURED' })
  }

  const match = /^Bearer ([^\s]+)$/.exec(request.headers.authorization ?? '')
  if (!match) {
    return reply.code(401).send({ error: 'UNAUTHORIZED' })
  }

  try {
    const claims = await request.jwtVerify()
    if (!z.uuid().safeParse(claims.sub).success) {
      return reply.code(401).send({ error: 'UNAUTHORIZED' })
    }
    request.authUserId = claims.sub
  } catch {
    return reply.code(401).send({ error: 'UNAUTHORIZED' })
  }
}
