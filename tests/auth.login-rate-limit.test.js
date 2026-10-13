import { expect, it } from 'vitest'
import { createLoginLimiter } from '../src/modules/auth/login-rate-limit.js'

function harness() {
  let time = 0
  const limit = createLoginLimiter(() => time)
  return {
    advance: ms => { time += ms },
    attempt: (identifier, ip = '198.51.100.1') => {
      let result = 200
      const reply = { code(status) { result = status; return this }, send() {} }
      limit({ body: { identifier }, ip }, reply, () => {})
      return result
    }
  }
}

it('caps repeated attempts per account and client IP, then resets after a minute', () => {
  const limiter = harness()
  for (let i = 0; i < 5; i++) expect(limiter.attempt('person@example.test')).toBe(200)
  expect(limiter.attempt('PERSON@example.test')).toBe(429)
  expect(limiter.attempt('other@example.test')).toBe(200)
  limiter.advance(60_000)
  expect(limiter.attempt('person@example.test')).toBe(200)
})

it('caps one account distributed across client IPs without blocking other accounts', () => {
  const limiter = harness()
  for (let i = 0; i < 30; i++) expect(limiter.attempt('person@example.test', `198.51.100.${i + 1}`)).toBe(200)
  expect(limiter.attempt('person@example.test', '198.51.100.31')).toBe(429)
  expect(limiter.attempt('other@example.test', '198.51.100.31')).toBe(200)
})

it('uses broad IP and global ceilings for one-off identifiers', () => {
  const ipLimiter = harness()
  for (let i = 0; i < 300; i++) expect(ipLimiter.attempt(`person${i}@example.test`)).toBe(200)
  expect(ipLimiter.attempt('person300@example.test')).toBe(429)

  const globalLimiter = harness()
  for (let i = 0; i < 3000; i++) {
    expect(globalLimiter.attempt(`person${i}@example.test`, `198.51.${Math.floor(i / 200)}.${i % 200}`)).toBe(200)
  }
  expect(globalLimiter.attempt('person3000@example.test', '203.0.113.1')).toBe(429)
  globalLimiter.advance(60_000)
  expect(globalLimiter.attempt('person3000@example.test', '203.0.113.1')).toBe(200)
})
