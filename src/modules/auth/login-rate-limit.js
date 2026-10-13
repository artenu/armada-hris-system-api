import { createHash } from 'node:crypto'
import { normalizeLoginIdentifier } from './auth.schema.js'

const WINDOW_MS = 60_000
const LIMITS = { accountAndIp: 5, account: 30, ip: 300, global: 3000 }

// The staging backend is one process. Keep counters local to each Fastify
// instance, as @fastify/rate-limit does for the other public routes.
export function createLoginLimiter(now = Date.now) {
  const windows = new Map()
  let globalWindow = { until: 0, count: 0 }

  function consume(key, max, time) {
    let window = windows.get(key)
    if (!window || time >= window.until) {
      window = { until: time + WINDOW_MS, count: 0 }
      windows.set(key, window)
    }
    window.count++
    return window.count <= max
  }

  return function limitLogin(request, reply, done) {
    const time = now()
    if (time >= globalWindow.until) {
      globalWindow = { until: time + WINDOW_MS, count: 0 }
      for (const [key, window] of windows) if (time >= window.until) windows.delete(key)
    }
    globalWindow.count++
    if (globalWindow.count > LIMITS.global) {
      reply.code(429).send({ error: 'RATE_LIMITED' })
      return
    }

    // A high IP ceiling protects the endpoint without grouping ordinary users
    // behind a NAT or reverse proxy into the five-attempt account bucket.
    const ip = request.ip
    const ipAllowed = consume(`ip:${ip}`, LIMITS.ip, time)
    const identifier = request.body?.identifier
    const account = typeof identifier === 'string' ? normalizeLoginIdentifier(identifier) : null
    let accountAllowed = true
    let pairAllowed = true
    if (account) {
      const digest = createHash('sha256').update(account).digest('hex')
      accountAllowed = consume(`account:${digest}`, LIMITS.account, time)
      pairAllowed = consume(`pair:${digest}:${ip}`, LIMITS.accountAndIp, time)
    }

    // Never include account existence in the reply.
    if (!ipAllowed || !accountAllowed || !pairAllowed) {
      reply.code(429).send({ error: 'RATE_LIMITED' })
      return
    }
    done()
  }
}
