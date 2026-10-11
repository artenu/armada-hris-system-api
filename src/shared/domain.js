import { z } from 'zod'
import { authenticate } from '../middleware/authenticate.js'
import { getMe, LoginError } from '../modules/auth/auth.service.js'
import { withTransaction, withUserContext } from '../database/transaction.js'
import { StorageError } from '../storage/storage.js'

// Shared boundary for the Phase 2 domain modules (route -> controller -> service
// -> repository). Every route declares an access level; capabilities are read
// from PostgreSQL in the same user-context transaction as the operation, and
// the legacy SQL functions repeat their own checks in depth.
export const empty = z.object({}).strict()
export const idParams = z.object({ id: z.uuid() }).strict()

const ACCESS = {
  self: viewer => Boolean(viewer.employee_id),
  member: viewer => Boolean(viewer.employee_id) || viewer.hcga,
  hcga: viewer => viewer.hcga,
  view: viewer => viewer.hcga || viewer.director,
  director: viewer => viewer.director || viewer.super_admin,
  // V17 "Akun" and "Organisasi" master screens are Super Admin only.
  superAdmin: viewer => viewer.super_admin,
  // Legacy fleet_is_editor() (HCGA or FULL fleet grant) / fleet_can_view() (+ director).
  fleetEdit: viewer => viewer.fleet_editor,
  fleetView: viewer => viewer.fleet_view
}

export async function readViewer(client) {
  const { rows } = await client.query('SELECT public.p2_viewer() AS result')
  const value = rows[0].result
  return { employee_id: value.employee_id ?? null, hcga: value.hcga === true,
    director: value.director === true, super_admin: value.super_admin === true,
    fleet_editor: value.fleet_editor === true, fleet_view: value.fleet_view === true }
}

export const defaultDeps = { authorize: getMe, withUserContext, withTransaction, readViewer }

export async function runAuthorized(userId, access, operation, deps = defaultDeps) {
  if (!Object.hasOwn(ACCESS, access)) throw new LoginError(500, 'ACCESS_NOT_DECLARED')
  const user = await deps.authorize(userId)
  if (user.must_change_password) throw new LoginError(403, 'PASSWORD_CHANGE_REQUIRED')
  return deps.withUserContext(userId, async client => {
    const viewer = await deps.readViewer(client)
    if (!ACCESS[access](viewer)) {
      if ((access === 'self' || access === 'member') && !viewer.employee_id && !viewer.hcga) throw new LoginError(422, 'EMPLOYEE_NOT_LINKED')
      throw new LoginError(403, 'FORBIDDEN')
    }
    return operation(client, viewer)
  })
}

// Anonymous candidate links: no app.user_id is set; scope comes only from the token.
export function runPublic(operation, deps = defaultDeps) {
  return deps.withTransaction(client => operation(client))
}

const RULES = [
  [/^Akun (belum|tidak) terhubung|^Akun ini tidak terhubung|^Sesi karyawan tidak ditemukan/i, 422, 'EMPLOYEE_NOT_LINKED'],
  [/^Tautan tidak valid/i, 404, 'LINK_INVALID'],
  [/kedaluwarsa/i, 410, 'LINK_EXPIRED'],
  [/^OPS_FORBIDDEN$|ditolak|^Hanya (HCGA|Direktur)|Tidak memiliki akses|bukan milik Anda|tidak berhak/i, 403, 'FORBIDDEN'],
  [/^OPS_NOT_FOUND$|tidak ditemukan|tidak ditugaskan/i, 404, 'NOT_FOUND'],
  [/sudah (diproses|diputuskan|diverifikasi|dikirim|dikerjakan|dibatalkan|diterbitkan|pernah|selesai)|belum disetujui|tidak berstatus|tidak dapat (diubah|ditandai|dihapus)|^Hanya (penyerahan|aset)|masih terkunci|sudah punya data/i, 409, 'STATE_CONFLICT']
]

// P0001 messages are the user-facing business messages authored in the legacy
// SQL functions and shown verbatim by the V17.37 UI. Every other database error
// is reduced to a stable code without its text, detail, constraint or SQL.
export function domainError(error, unavailable = 'OPERATIONS_UNAVAILABLE') {
  if (error instanceof LoginError) return { statusCode: error.statusCode, body: { error: error.code } }
  if (error instanceof StorageError) return error.code === 'INVALID_OBJECT_PATH'
    ? { statusCode: 400, body: { error: 'INVALID_REQUEST' } }
    : error.code === 'STORAGE_UNAVAILABLE' || error.code === 'STORAGE_NOT_CONFIGURED'
      ? { statusCode: 503, body: { error: 'STORAGE_UNAVAILABLE' } }
      : { statusCode: 404, body: { error: 'NOT_FOUND' } }
  const code = error?.code
  if (code === 'P0001' && typeof error.message === 'string') {
    const message = error.message.trim().slice(0, 500)
    const rule = RULES.find(([pattern]) => pattern.test(message))
    const internal = /^OPS_(FORBIDDEN|NOT_FOUND)$/.test(message)
    return { statusCode: rule?.[1] ?? 422, body: { error: rule?.[2] ?? 'BUSINESS_RULE', ...(internal ? {} : { message }) } }
  }
  if (code === '23505') return { statusCode: 409, body: { error: 'DUPLICATE' } }
  if (code === '23503') return /still referenced/i.test(error.detail ?? '')
    ? { statusCode: 409, body: { error: 'DATA_IN_USE' } } : { statusCode: 422, body: { error: 'REFERENCE_INVALID' } }
  if (code === '23502') return { statusCode: 422, body: { error: 'REQUIRED_FIELD_MISSING' } }
  if (code === '23514' || /^22/.test(code ?? '')) return { statusCode: 422, body: { error: 'INVALID_VALUE' } }
  return { statusCode: 500, body: { error: unavailable } }
}

// Controller shared by the domain route tables. Inputs are validated by strict
// Zod schemas; path ids never come from the body; no SQL text crosses this layer.
export function domainController({ access, params = empty, query = empty, body, handler, unavailable, deps = defaultDeps }) {
  return async (request, reply) => {
    const p = params.safeParse(request.params ?? {})
    const q = query.safeParse(request.query ?? {})
    const b = body ? body.safeParse(request.body ?? {}) : { success: request.body == null ||
      (typeof request.body === 'object' && !Array.isArray(request.body) && !Object.keys(request.body).length), data: undefined }
    if (!p.success || !q.success || !b.success) return reply.code(400).send({ error: 'INVALID_REQUEST' })
    // afterCommit: best-effort side effects (e.g. object removal) once data is committed.
    const afterCommit = []
    const input = { params: p.data, query: q.data, body: b.data, request, afterCommit }
    try {
      const result = access === 'public'
        ? await runPublic(client => handler({ ...input, client }), deps)
        : await runAuthorized(request.authUserId, access, (client, viewer) => handler({ ...input, client, viewer }), deps)
      for (const task of afterCommit) await task().catch(() => {})
      return result === undefined || result === null ? { ok: true } : result
    } catch (error) {
      const safe = domainError(error, unavailable)
      if (safe.statusCode >= 500) request.log.error({ sqlstate: error?.code ?? null }, 'domain operation failed')
      return reply.code(safe.statusCode).send(safe.body)
    }
  }
}

export function routeTable(app, table, { unavailable, deps } = {}) {
  for (const route of table) {
    app.route({ method: route.method, url: route.url, bodyLimit: route.bodyLimit,
      config: route.access === 'public' ? { rateLimit: { max: route.rateMax ?? 60, timeWindow: '1 minute' } } : undefined,
      preHandler: route.access === 'public' ? undefined : authenticate,
      handler: domainController({ ...route, unavailable, deps }) })
  }
}

// Fixed, parameterized SQL per domain; callers select a key, never a function name.
export function createCaller(queries) {
  return async function call(client, key, values = []) {
    if (!Object.hasOwn(queries, key)) throw new Error('Unsupported operation')
    const { rows } = await client.query(queries[key], values)
    return rows[0]?.result
  }
}

// Shared Zod building blocks.
export const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const parsed = new Date(value + 'T00:00:00Z')
  return !value.startsWith('0000-') && Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
})
export const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
export const timestamp = z.iso.datetime({ offset: true })
export const text = (max = 2000) => z.string().max(max)
export const optionalText = (max = 2000) => z.string().max(max).nullable().optional().transform(value => value ?? null)
export const optionalUuid = z.uuid().nullable().optional().transform(value => value ?? null)
export const optionalDate = date.nullable().optional().transform(value => value ?? null)
export const money = z.number().finite().min(0).max(1e13)
export const optionalMoney = money.nullable().optional().transform(value => value ?? null)
export const jsonRows = (max = 50) => z.array(z.record(z.string().max(64), z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.null()]))).max(max)
// Upload file name arrives URI-encoded in X-File-Name.
export const encodedFileName = z.string().min(1).max(600).transform((value, context) => {
  try { const name = decodeURIComponent(value); if (name.length && name.length <= 255 && !/[\u0000-\u001f]/.test(name)) return name } catch { /* invalid */ }
  context.addIssue({ code: 'custom', message: 'invalid file name' }); return z.NEVER
})
