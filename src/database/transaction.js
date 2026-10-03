import { pool } from './pool.js'

export async function withTransaction(operation) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await operation(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // Preserve the original error; the client is released below.
    }
    throw error
  } finally {
    client.release()
  }
}

export async function setUserContext(client, userId) {
  await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
}

export function withUserContext(userId, operation) {
  return withTransaction(async (client) => {
    await setUserContext(client, userId)
    return operation(client)
  })
}
