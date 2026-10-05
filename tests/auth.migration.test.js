import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { env } from '../src/config/env.js'

it('grants only the required-password function explicitly to the runtime role', () => {
  const sql = readFileSync(new URL('../database/migrations/002_required_password_function_execute.sql', import.meta.url), 'utf8')
  expect(sql).toMatch(/REVOKE EXECUTE ON FUNCTION public\.complete_required_password_change\(\) FROM PUBLIC;/)
  expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.complete_required_password_change\(\) TO armada_app_dev;/)
  expect(sql).not.toMatch(/claim_employee_account|GRANT ALL/i)
})

it('pins a safe search path for the exact security-definer signature', () => {
  const sql = readFileSync(new URL('../database/migrations/003_harden_required_password_function.sql', import.meta.url), 'utf8')
  expect(sql).toMatch(/ALTER FUNCTION public\.complete_required_password_change\(\)\s+SET search_path = pg_catalog, pg_temp;/)
  expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION|claim_employee_account/i)
})

it.skipIf(env.DB_NAME !== 'armada_ass_dev' || env.DB_USER !== 'armada_app_dev')
('has the hardened function and grants in the local development database', async () => {
  const client = new pg.Client({
    host: env.DB_HOST, port: env.DB_PORT, database: env.DB_NAME,
    user: env.DB_USER, password: env.DB_PASSWORD,
    connectionTimeoutMillis: 5000
  })
  try {
    await client.connect()
    await client.query('BEGIN READ ONLY')
    const result = await client.query(`
      SELECT current_database() AS database, p.prosecdef AS security_definer,
             pg_get_userbyid(p.proowner) AS owner,
             pg_get_function_identity_arguments(p.oid) AS arguments,
             p.proconfig,
             has_function_privilege(current_user, p.oid, 'EXECUTE') AS app_can_execute,
             EXISTS (SELECT 1 FROM aclexplode(p.proacl) acl
                     WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') AS public_can_execute
      FROM pg_proc p
      WHERE p.oid = 'public.complete_required_password_change()'::regprocedure
    `)
    expect(result.rows[0]).toEqual({
      database: 'armada_ass_dev', security_definer: true, owner: 'postgres',
      arguments: '', proconfig: ['search_path=pg_catalog, pg_temp'],
      app_can_execute: true, public_can_execute: false
    })
    await client.query('ROLLBACK')
  } finally {
    await client.end()
  }
}, 15000)
