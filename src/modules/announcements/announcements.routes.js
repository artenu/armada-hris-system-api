import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { routeTable, idParams, encodedFileName, timestamp } from '../../shared/domain.js'
import { operation } from '../../shared/ops.js'
import { uploadRoute, signedFileUrl } from '../../shared/files.js'
import { LoginError } from '../auth/auth.service.js'
import { storage as defaultStorage, safeFileName, signObjectLink, verifyObjectLink } from '../../storage/storage.js'

// V17 "Pengumuman". Visibility, numbering and authorship stay in the V17 SQL
// functions. Attachments follow the V17 flow (upload, then create); the create
// call only accepts the signed token returned by this API's upload, never a path.
const BUCKET = 'announcement-files'
const MAX_BYTES = 10 * 1024 * 1024
const fileTypes = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' }
const extension = name => name.split('.').pop()?.toLowerCase()
const uploadHeaders = z.object({
  'x-file-name': encodedFileName.refine(name => !/[\\/]/.test(name) && Object.hasOwn(fileTypes, extension(name))),
  'x-file-type': z.string().min(1).max(100)
}).superRefine((value, ctx) => {
  if (fileTypes[extension(value['x-file-name'])] !== value['x-file-type']) ctx.addIssue({ code: 'custom', path: ['x-file-type'], message: 'MIME does not match file extension' })
})
const optionalTimestamp = timestamp.nullable().optional().transform(value => value ?? null)
const createBody = z.object({
  title: z.string().trim().min(1).max(300), content: z.string().max(20000).default(''),
  type: z.enum(['announcement', 'internal_memo', 'circular', 'policy', 'invitation']),
  target_type: z.enum(['all', 'company', 'department']), target_id: z.uuid().nullable().optional().transform(value => value ?? null),
  important: z.boolean(), published_at: optionalTimestamp, expires_at: optionalTimestamp,
  document_no: z.string().trim().max(100).nullable().optional().transform(value => value || null),
  attachment_token: z.string().max(3000).nullable().optional().transform(value => value ?? null)
}).strict()

export function announcementRouteTable(storage = defaultStorage) {
  return [
    operation({ method: 'GET', url: '/api/me/announcements', access: 'member', fn: 'get_my_announcements' }),
    operation({ method: 'GET', url: '/api/announcements/next-number', access: 'hcga', fn: 'next_announcement_document_no', args: 'p_type:text',
      guard: ({ values }) => { if (!['announcement', 'internal_memo', 'circular', 'policy', 'invitation'].includes(values.type)) throw new LoginError(400, 'INVALID_REQUEST') } }),
    operation({ method: 'POST', url: '/api/me/announcements/:id/read', access: 'self', fn: 'mark_announcement_read', args: 'p_announcement_id:uuid@id' }),
    { method: 'POST', url: '/api/announcements', access: 'hcga', body: createBody, handler: async ({ client, body }) => {
      const link = body.attachment_token ? verifyObjectLink(body.attachment_token) : null
      if (body.attachment_token && (!link || link.bucket !== BUCKET)) throw new LoginError(400, 'INVALID_REQUEST')
      try {
        const { rows } = await client.query(`SELECT public.create_announcement_v3(p_title=>$1::text,p_content=>$2::text,p_type=>$3::text,
          p_target_type=>$4::text,p_target_id=>$5::uuid,p_important=>$6::boolean,p_published_at=>$7::timestamptz,p_expires_at=>$8::timestamptz,
          p_attachment_path=>$9::text,p_attachment_name=>$10::text,p_attachment_mime=>$11::text,p_document_no=>$12::text) AS result`,
        [body.title, body.content, body.type, body.target_type, body.target_type === 'all' ? null : body.target_id, body.important,
          body.published_at, body.expires_at, link?.path ?? null, link?.fileName ?? null, link?.contentType ?? null, body.document_no])
        return { result: rows[0]?.result ?? null }
      } catch (error) {
        // V17 removed the uploaded attachment when publishing failed.
        if (link) await storage.remove(BUCKET, link.path).catch(() => {})
        throw error
      }
    } },
    // Signed link only for an announcement the caller may read under V17 rules.
    { method: 'GET', url: '/api/me/announcements/:id/attachment-link', access: 'member', params: idParams, handler: async ({ client, params, request }) => {
      const { rows } = await client.query('SELECT public.get_my_announcements() AS result')
      const item = (rows[0]?.result ?? []).find(row => row.id === params.id)
      if (!item?.attachment_path) throw new LoginError(404, 'NOT_FOUND')
      return signedFileUrl(request, { bucket: BUCKET, path: item.attachment_path, fileName: item.attachment_name,
        contentType: item.attachment_mime, ttlSeconds: 900 })
    } }
  ]
}

export async function announcementRoutes(app, { storage = defaultStorage } = {}) {
  routeTable(app, announcementRouteTable(storage), { unavailable: 'ANNOUNCEMENTS_UNAVAILABLE' })
  // Same object naming as V17: <year>/<uuid>-<sanitized name>.
  uploadRoute(app, { url: '/api/announcements/attachments', access: 'hcga', params: z.object({}).strict(), headers: uploadHeaders,
    maxBytes: MAX_BYTES, unavailable: 'ANNOUNCEMENTS_UNAVAILABLE', handler: async ({ file, cleanup }) => {
      const path = `${new Date().getFullYear()}/${randomUUID()}-${safeFileName(file.name)}`
      await storage.put(BUCKET, path, file.buffer)
      cleanup.push(() => storage.remove(BUCKET, path))
      return { attachment_token: signObjectLink({ bucket: BUCKET, path, fileName: file.name, contentType: file.type, ttlSeconds: 3600 }), file_name: file.name }
    } })
}
