import { LoginError } from '../auth/auth.service.js'
import { getProfile } from './profile.service.js'

export async function profileController(request, reply) {
  try {
    return await getProfile(request.authUserId)
  } catch (error) {
    if (error instanceof LoginError) {
      return reply.code(error.statusCode).send({ error: error.code })
    }
    throw error
  }
}
