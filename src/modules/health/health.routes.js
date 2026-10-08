import { pool } from '../../database/pool.js'
import { storage } from '../../storage/storage.js'

export async function healthRoutes(app) {
  app.get('/health', async (_request, reply) => {
    const startedAt = Date.now()
    const [databaseCheck, storageCheck] = await Promise.allSettled([pool.query(`
      SELECT current_database() AS database, current_user AS db_user, 1 AS database_ok
    `), storage.health()])
    const db = databaseCheck.status === 'fulfilled' ? databaseCheck.value.rows[0] : null
    const fileStore = storageCheck.status === 'fulfilled' ? storageCheck.value : { status: 'error', reason: 'ROOT_UNAVAILABLE' }
    const database = db && Number(db.database_ok) === 1
      ? { status: 'ok', name: db.database, user: db.db_user }
      : { status: 'error' }
    const healthy = database.status === 'ok' && fileStore.status === 'ok'
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      database,
      storage: { provider: process.env.STORAGE_DRIVER === 'nas' ? 'nas' : 'local', ...fileStore },
      responseTimeMs: Date.now() - startedAt,
      timestamp: new Date().toISOString()
    })
  })
}
