import { pool } from '../../database/pool.js'

export async function healthRoutes(app) {
  app.get('/health', async () => {
    const startedAt = Date.now()

    const result = await pool.query(`
      SELECT
        current_database() AS database,
        current_user AS db_user,
        1 AS database_ok
    `)

    const db = result.rows[0]

    return {
      status: 'ok',

      database: {
        status: Number(db.database_ok) === 1 ? 'ok' : 'error',
        name: db.database,
        user: db.db_user
      },

      responseTimeMs: Date.now() - startedAt,
      timestamp: new Date().toISOString()
    }
  })
}