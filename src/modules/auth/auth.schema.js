import { z } from 'zod'

export const loginSchema = z.strictObject({
  identifier: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024)
})

// Match the V17.37 username mapping while rejecting empty or oversized results.
export function normalizeLoginIdentifier(identifier) {
  const value = identifier.trim().toLowerCase()
  if (value.includes('@')) {
    return z.email().max(320).safeParse(value).success ? value : null
  }

  const username = value.normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.|\.$/g, '')

  if (!username || username.length > 128) return null
  return `${username}@auth.ass.armada.internal`
}

export const changeRequiredPasswordSchema = z.strictObject({
  new_password: z.string().min(12).max(1024)
    .regex(/[a-z]/)
    .regex(/[A-Z]/)
    .regex(/\d/)
    .regex(/[^A-Za-z0-9]/)
    .refine((password) => Buffer.byteLength(password, 'utf8') <= 72),
})
