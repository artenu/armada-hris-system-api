import { expect, it } from 'vitest'
import { loginSchema, normalizeLoginIdentifier } from '../src/modules/auth/auth.schema.js'

it.each([
  ['Director', 'director@auth.ass.armada.internal'],
  ['  Jane Doe  ', 'jane.doe@auth.ass.armada.internal'],
  ['..Jane---Doe!!', 'jane.doe@auth.ass.armada.internal'],
  ['Élodie', 'elodie@auth.ass.armada.internal'],
  ['A...__---B', 'a.b@auth.ass.armada.internal'],
  ['  User@Example.COM  ', 'user@example.com']
])('normalizes login identifier %j', (input, expected) => {
  expect(normalizeLoginIdentifier(input)).toBe(expected)
})

it.each(['...', '---', '   ', '@example.com', 'name@@example.com',
  'name@example', 'a'.repeat(129), 'a'.repeat(321) + '@example.com'])
('rejects malformed or oversized identifier %j', (input) => {
  if (input.length > 320) {
    expect(loginSchema.safeParse({ identifier: input, password: 'x' }).success).toBe(false)
  } else {
    expect(normalizeLoginIdentifier(input)).toBeNull()
  }
})

it('requires the canonical identifier field', () => {
  expect(loginSchema.safeParse({ email: 'user@example.com', password: 'x' }).success).toBe(false)
})
