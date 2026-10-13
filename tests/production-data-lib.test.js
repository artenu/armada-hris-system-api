import { describe, expect, it } from 'vitest'
import { cents, fileValues, objectKey, parseCsv, parsePgCopy } from '../scripts/production-data-lib.mjs'

describe('archived data parsing', () => {
  it('parses quoted CSV metadata without shifting columns', () => {
    expect(parseCsv('id,email,meta\r\n"a","a@example.test","{""x"":""two, parts""}"\r\n'))
      .toEqual([{ id: 'a', email: 'a@example.test', meta: '{"x":"two, parts"}' }])
    expect(() => parseCsv('id,email\na')).toThrow('wrong column count')
  })

  it('parses PostgreSQL COPY nulls and escapes', () => {
    const tables = parsePgCopy('COPY auth.users (id, email, note) FROM stdin;\na\ta@example.test\t\\N\n' +
      'b\tb@example.test\ttwo\\tparts\n\\.\n', 'auth')
    expect(tables.get('users')).toEqual([
      { id: 'a', email: 'a@example.test', note: null },
      { id: 'b', email: 'b@example.test', note: 'two\tparts' }
    ])
  })

  it('compares money exactly and extracts nested attachment keys', () => {
    expect(cents('123.40')).toBe(12340n)
    expect(cents('-0.03')).toBe(-3n)
    expect(() => cents('1.234')).toThrow('Invalid exact numeric')
    expect(fileValues({ images: ['vehicle/a.jpg', 'unrelated'] })).toEqual(['vehicle/a.jpg'])
    expect(objectKey('office-vehicle-photos', '/vehicle/a.jpg'))
      .toBe('office-vehicle-photos/vehicle/a.jpg')
  })
})
