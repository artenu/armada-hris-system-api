import Fastify from 'fastify'
import cookie from '@fastify/cookie'
import jwt from '@fastify/jwt'
import rateLimit from '@fastify/rate-limit'

import { healthRoutes } from './modules/health/health.routes.js'
import { authRoutes } from './modules/auth/auth.routes.js'
import { pool } from './database/pool.js'
import { env } from './config/env.js'

export function buildApp() {
  const app = Fastify({
    logger: {
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers.set-cookie', 'password', 'encrypted_password', 'token'],
      serializers: {
        req: (request) => ({ method: request.method })
      }
    }
  })

  app.register(cookie)
  if (env.JWT_ACCESS_SECRET) {
    app.register(jwt, { secret: env.JWT_ACCESS_SECRET })
  }
  app.register(rateLimit, { global: false })
  app.register(healthRoutes)
  app.register(authRoutes)

  app.addHook('onClose', async () => {
    await pool.end()
  })

  return app
}
