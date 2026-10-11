import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { routeTable, idParams, encodedFileName } from '../../shared/domain.js'
import { operation } from '../../shared/ops.js'
import { uploadRoute, signedFileUrl } from '../../shared/files.js'
import { LoginError } from '../auth/auth.service.js'
import { storage as defaultStorage } from '../../storage/storage.js'

// V17 ESS portal remainder (migration 027). Every SQL function scopes rows to
// auth.uid()/my_employee_id(); employee photos follow V17's fixed object path.
const PHOTO_BUCKET = 'employee-photos'
const photoTypes = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const photoHeaders = z.object({
  'x-file-name': encodedFileName.refine(name => !/[\\/]/.test(name) && /\.(jpe?g|png|webp)$/i.test(name)),
  'x-file-type': z.enum(Object.keys(photoTypes))
})
const peerParams = z.object({ id: z.uuid() }).strict()
const call = async (client, sql, values = []) => (await client.query(sql, values)).rows[0]?.result ?? null

async function photoLink(storage, request, path) {
  // No photo, or a historical object not yet migrated (Phase 5): a normal empty state, not an error.
  if (!path || !(await storage.exists(PHOTO_BUCKET, path))) return { url: null }
  const extension = path.split('.').pop()
  return signedFileUrl(request, { bucket: PHOTO_BUCKET, path, fileName: 'profile.' + extension,
    contentType: Object.keys(photoTypes).find(type => photoTypes[type] === extension), ttlSeconds: 3600 })
}

export function essRouteTable(storage = defaultStorage) {
  return [
    // get_my_notifications() is set-returning; aggregate it in the same fixed query.
    { method: 'GET', url: '/api/me/notifications', access: 'member', handler: async ({ client }) => ({ result: await call(client,
      "SELECT coalesce(jsonb_agg(to_jsonb(n) ORDER BY n.created_at DESC), '[]'::jsonb) AS result FROM public.get_my_notifications() n") }) },
    operation({ method: 'POST', url: '/api/me/notifications/read', access: 'member', fn: 'mark_my_notifications_read' }),
    operation({ method: 'POST', url: '/api/me/notifications/read-requests', access: 'member', fn: 'mark_layanan_saya_notifications_read' }),
    operation({ method: 'GET', url: '/api/me/portal-settings', access: 'member', fn: 'api_my_portal_settings' }),
    { method: 'PUT', url: '/api/me/portal-preferences', access: 'self',
      body: z.object({ theme: z.enum(['armada', 'ocean', 'forest', 'graphite']), compact_mode: z.boolean() }).strict(),
      handler: async ({ client, body }) => ({ result: await call(client, 'SELECT public.save_my_ess_preferences($1::text,$2::boolean) AS result', [body.theme, body.compact_mode]) }) },
    { method: 'PUT', url: '/api/me/preferred-name', access: 'member', body: z.object({ preferred_name: z.string().max(200) }).strict(),
      handler: async ({ client, body }) => ({ result: await call(client, 'SELECT public.api_set_my_preferred_name($1::text) AS result', [body.preferred_name]) }) },
    operation({ method: 'GET', url: '/api/me/birthdays-today', access: 'member', fn: 'get_employee_birthdays_today' }),
    operation({ method: 'GET', url: '/api/me/attendance/periods', access: 'self', fn: 'get_my_attendance_periods' }),
    { method: 'GET', url: '/api/me/profile-photo-link', access: 'self', handler: async ({ client, request }) =>
      photoLink(storage, request, await call(client, 'SELECT public.api_my_profile_photo_path() AS result')) },
    { method: 'GET', url: '/api/employees/:id/photo-link', access: 'hcga', params: idParams, handler: async ({ client, params, request }) =>
      photoLink(storage, request, await call(client, 'SELECT public.api_employee_photo_path($1::uuid) AS result', [params.id])) },
    // Coworkers with last activity and a 2-minute online flag (migration 031).
    operation({ method: 'GET', url: '/api/me/chat/coworkers', access: 'self', fn: 'api_my_chat_coworkers' }),
    // Authenticated heartbeat; the SQL writes at most once per 30 s.
    operation({ method: 'POST', url: '/api/me/presence', access: 'member', fn: 'api_touch_presence' }),
    // V17 loadChatMessages() read the thread and then marked it read.
    { method: 'GET', url: '/api/me/chat/:id/messages', access: 'self', params: peerParams, handler: async ({ client, params }) => {
      const messages = await call(client, 'SELECT public.get_my_chat_messages($1::uuid) AS result', [params.id])
      await client.query('SELECT public.mark_my_chat_read($1::uuid)', [params.id])
      return { result: messages }
    } },
    { method: 'POST', url: '/api/me/chat/:id/messages', access: 'self', params: peerParams,
      body: z.object({ body: z.string().trim().min(1).max(2000) }).strict(),
      handler: async ({ client, params, body }) => ({ result: await call(client, 'SELECT public.send_employee_chat($1::uuid,$2::text) AS result', [params.id, body.body]) }) }
  ]
}

// V17 replaced <employee>/profile.<ext> (upsert). The new object is written
// first, the V17 path rule is applied in SQL, and the previous file is kept
// aside until the replacement is in place. A previous file with another
// extension is left in place rather than removed before COMMIT.
async function replaceProfilePhoto({ client, viewer, file, cleanup }, storage) {
  const extension = photoTypes[file.type]
  if (!viewer.employee_id || !extension) throw new LoginError(400, 'INVALID_REQUEST')
  const target = `${viewer.employee_id}/profile.${extension}`
  const temporary = `${viewer.employee_id}/upload-${randomUUID()}.${extension}`
  await storage.put(PHOTO_BUCKET, temporary, file.buffer)
  cleanup.push(() => storage.remove(PHOTO_BUCKET, temporary))
  await call(client, 'SELECT public.save_my_profile_photo_path($1::text) AS result', [target])
  let backup = null
  if (await storage.exists(PHOTO_BUCKET, target)) {
    backup = `${viewer.employee_id}/previous-${randomUUID()}.${extension}`
    await storage.move(PHOTO_BUCKET, target, backup)
    cleanup.push(async () => { await storage.remove(PHOTO_BUCKET, target); await storage.move(PHOTO_BUCKET, backup, target) })
  }
  await storage.move(PHOTO_BUCKET, temporary, target)
  if (backup) await storage.remove(PHOTO_BUCKET, backup).catch(() => {})
  return { path: target }
}

export async function essRoutes(app, { storage = defaultStorage } = {}) {
  routeTable(app, essRouteTable(storage), { unavailable: 'ESS_UNAVAILABLE' })
  uploadRoute(app, { url: '/api/me/profile-photo', access: 'self', params: z.object({}).strict(), headers: photoHeaders,
    maxBytes: 2 * 1024 * 1024, unavailable: 'ESS_UNAVAILABLE', handler: input => replaceProfilePhoto(input, storage) })
}
