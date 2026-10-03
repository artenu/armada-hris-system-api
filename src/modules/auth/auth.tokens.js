import { createHash, randomBytes } from 'node:crypto'
import { env } from '../../config/env.js'

const unitSeconds = { s: 1, m: 60, h: 3600, d: 86400 }
export const ACCESS_TOKEN_SECONDS = Number(env.JWT_ACCESS_TTL.slice(0, -1)) *
  unitSeconds[env.JWT_ACCESS_TTL.at(-1)]
export const REFRESH_TOKEN_SECONDS = env.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60

export function createRefreshToken() {
  const raw = randomBytes(32).toString('base64url')
  const hash = createHash('sha256').update(raw).digest('hex')
  return { raw, hash }
}

export function hashRefreshToken(raw) {
  return createHash('sha256').update(raw).digest('hex')
}
