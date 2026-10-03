import Fastify from 'fastify'

import { healthRoutes } from './modules/health/health.routes.js'
import { pool } from './database/pool.js'

export function buildApp() {
  const app = Fastify({
    logger: true
  })

  app.register(healthRoutes)

  app.addHook('onClose', async () => {
    await pool.end()
  })

  return app
}