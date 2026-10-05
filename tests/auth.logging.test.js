import { expect, it } from 'vitest'
import Fastify from 'fastify'
import { PassThrough } from 'node:stream'
import { AUTH_LOG_REDACTIONS } from '../src/app.js'

it('redacts password, hash, and token fields from auth logs', async () => {
  const output = new PassThrough()
  let logged = ''
  output.on('data', (chunk) => { logged += chunk.toString() })
  const app = Fastify({ logger: { redact: AUTH_LOG_REDACTIONS, stream: output } })
  app.log.info({
    password: 'test-password-value',
    new_password: 'test-new-password-value',
    encrypted_password: 'test-encrypted-hash-value',
    passwordHash: 'test-hash-value',
    refreshToken: 'test-refresh-value',
    accessToken: 'test-access-value',
    req: { headers: { authorization: 'test-bearer-value', cookie: 'test-cookie-value' } }
  }, 'auth redaction test')

  expect(logged).toContain('auth redaction test')
  for (const secret of ['test-password-value', 'test-new-password-value',
    'test-encrypted-hash-value', 'test-hash-value', 'test-refresh-value',
    'test-access-value', 'test-bearer-value', 'test-cookie-value']) {
    expect(logged).not.toContain(secret)
  }
  await app.close()
})
