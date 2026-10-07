import { z } from 'zod'
import { date, timestamp, idParams, empty } from './domain.js'

// Operation tables for migrated legacy workflows: each route maps to exactly one
// fixed SQL function with typed named arguments. Argument specs are code
// constants (never request data), so the SQL text is fixed per route and every
// value is a bind parameter. The legacy function then repeats its own checks.
//
// Spec: 'p_name:cast' (from body, or query for GET), 'p_name:cast@id' (path id),
// 'p_name:cast=null' (constant NULL).
const MAX_JSON_NODES = 5000
const MAX_JSON_DEPTH = 8
function jsonBounded(value, depth = 0, counter = { nodes: 0 }) {
  if (++counter.nodes > MAX_JSON_NODES || depth > MAX_JSON_DEPTH) return false
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (typeof value === 'string') return value.length <= 20000
  if (Array.isArray(value)) return value.length <= 1000 && value.every(item => jsonBounded(item, depth + 1, counter))
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.entries(value).every(([key, item]) => key.length <= 100 && jsonBounded(item, depth + 1, counter))
  }
  return false
}
// Plain bounded JSON for legacy jsonb payloads; the SQL functions read only the
// keys they know, and identities/audit fields come from auth.uid() in SQL.
export const boundedJson = z.unknown().refine(value => value === undefined || jsonBounded(value))

const nullable = schema => schema.nullable().optional().transform(value => value ?? null)
const bodyCast = {
  uuid: () => nullable(z.uuid()),
  text: () => nullable(z.string().max(20000)),
  date: () => nullable(date),
  integer: () => nullable(z.number().int().min(-2147483648).max(2147483647)),
  numeric: () => nullable(z.number().finite()),
  boolean: () => nullable(z.boolean()),
  timestamptz: () => nullable(timestamp),
  jsonb: () => boundedJson.transform(value => value ?? null),
  'uuid[]': () => nullable(z.array(z.uuid()).max(1000))
}
const queryCast = {
  uuid: () => z.uuid().optional(),
  text: () => z.string().max(200).optional(),
  date: () => date.optional(),
  integer: () => z.string().regex(/^-?\d{1,9}$/).transform(Number).optional(),
  boolean: () => z.enum(['true', 'false']).transform(value => value === 'true').optional()
}

export function parseArgs(spec) {
  return spec.split(',').map(part => part.trim()).filter(Boolean).map(part => {
    const match = /^(p_[a-z0-9_]+):([a-z]+(?:\[\])?)(@id|=null)?$/.exec(part)
    if (!match || !bodyCast[match[2]]) throw new Error('Invalid operation argument: ' + part)
    return { name: match[1], key: match[1].slice(2), cast: match[2], source: match[3] === '@id' ? 'id' : match[3] === '=null' ? 'null' : 'input' }
  })
}

export function operation({ method, url, access, fn, args = '', guard, shape, bodyLimit }) {
  if (!/^[a-z0-9_]+$/.test(fn)) throw new Error('Invalid function name')
  const parsed = parseArgs(args)
  const inputArgs = parsed.filter(arg => arg.source === 'input')
  const get = method === 'GET'
  if (get && inputArgs.some(arg => !queryCast[arg.cast])) throw new Error('Unsupported query argument type')
  const schema = z.object(Object.fromEntries(inputArgs.map(arg => [arg.key, (get ? queryCast : bodyCast)[arg.cast]()]))).strict()
  const sql = `SELECT public.${fn}(${parsed.map((arg, index) => `${arg.name}=>$${index + 1}::${arg.cast}`).join(',')}) AS result`
  const usesId = parsed.some(arg => arg.source === 'id')
  return {
    method, url, access, bodyLimit, sql,
    params: usesId ? idParams : empty,
    ...(get ? { query: schema } : { body: inputArgs.length ? schema : undefined }),
    handler: async input => {
      const values = get ? input.query ?? {} : input.body ?? {}
      if (guard) await guard({ ...input, values })
      const bind = parsed.map(arg => {
        const value = arg.source === 'id' ? input.params.id : arg.source === 'null' ? null : values[arg.key] ?? null
        return arg.cast === 'jsonb' && value !== null ? JSON.stringify(value) : value
      })
      const { rows } = await input.client.query(sql, bind)
      const result = rows[0]?.result ?? null
      return { result: shape ? shape(result, input) : result }
    }
  }
}
