import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'
import cors from '@fastify/cors'

import { healthRoutes } from './modules/health/health.routes.js'
import { authRoutes } from './modules/auth/auth.routes.js'
import { profileRoutes } from './modules/profile/profile.routes.js'
import { employeeRoutes } from './modules/employees/employees.routes.js'
import { attendanceRoutes } from './modules/attendance/attendance.routes.js'
import { operationsRoutes } from './modules/operations/operations.routes.js'
import { pool } from './database/pool.js'
import { env } from './config/env.js'

export const AUTH_LOG_REDACTIONS = [
  'req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie',
  'password', 'new_password', 'encrypted_password', 'passwordHash', 'token_hash',
  'token', 'accessToken', 'refreshToken', 'access_token', 'refresh_token'
]

export function buildApp() {
  const app = Fastify({
    logger: {
      redact: AUTH_LOG_REDACTIONS,
      serializers: {
        req: (request) => ({ method: request.method })
      }
    }
  })

  app.register(cookie)
  app.register(cors, {
    origin: env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
    credentials: true
  })
  if (env.JWT_ACCESS_SECRET) {
    app.register(jwt, { secret: env.JWT_ACCESS_SECRET })
  }
  app.register(rateLimit, { global: false })
  app.register(healthRoutes)
  app.register(authRoutes)
  app.register(profileRoutes)
  app.register(employeeRoutes)
  app.register(attendanceRoutes)
  app.register(operationsRoutes)

  app.addHook('onClose', async () => {
    await pool.end()
  })

  return app
}
