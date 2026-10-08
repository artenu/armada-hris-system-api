import { randomUUID } from 'node:crypto'
import { extname } from 'node:path'
import { z } from 'zod'
import { routeTable, encodedFileName } from '../../shared/domain.js'
import { uploadRoute, signedFileUrl } from '../../shared/files.js'
import { LoginError } from '../auth/auth.service.js'
import { storage, safeFileName } from '../../storage/storage.js'

const BUCKET = 'payroll-accountability-files'
const base = '/api/payroll/runs/:id/accountability/attachments'
const runParams = z.object({ id: z.uuid() }).strict()
const attachmentParams = z.object({ id: z.uuid(), attachmentId: z.uuid() }).strict()
const allowed = {
  '.pdf': 'application/pdf', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.png': 'image/png', '.webp': 'image/webp',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
}
const headers = z.object({
  'x-file-name': encodedFileName.refine(name => !/[\\/]/.test(name) && Object.hasOwn(allowed, extname(name).toLowerCase())),
  'x-file-type': z.string().min(1).max(100)
}).passthrough()

function validMagic(ext, buffer) {
  if (ext === '.pdf') return buffer.subarray(0, 5).toString() === '%PDF-'
  if (ext === '.png') return buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  if (ext === '.jpg' || ext === '.jpeg') return buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
  if (ext === '.webp') return buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP'
  if (ext === '.docx') return buffer.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))
  return false
}

export function payrollFileRoutes(app) {
  routeTable(app, [
    { method: 'POST', url: base + '/:attachmentId/link', access: 'view', params: attachmentParams,
      body: z.object({ download: z.boolean().optional() }).strict(),
      handler: async ({ client, params, body, request }) => {
        const result = (await client.query('SELECT public.p5_accountability_attachment($1::uuid,$2::uuid) AS result', [params.id, params.attachmentId])).rows[0].result
        return signedFileUrl(request, { bucket: BUCKET, path: result.file_path, fileName: result.file_name,
          contentType: result.content_type, ttlSeconds: 300, download: body.download === true })
      } },
    { method: 'DELETE', url: base + '/:attachmentId', access: 'hcga', params: attachmentParams,
      handler: async ({ client, params, afterCommit }) => {
        const path = (await client.query('SELECT public.p5_delete_accountability_attachment($1::uuid,$2::uuid) AS result', [params.id, params.attachmentId])).rows[0].result
        afterCommit.push(() => storage.remove(BUCKET, path))
        return { deleted: true }
      } }
  ], { unavailable: 'PAYROLL_FILES_UNAVAILABLE' })
  uploadRoute(app, { url: base, access: 'hcga', params: runParams, headers, maxBytes: 10 * 1024 * 1024,
    unavailable: 'PAYROLL_FILES_UNAVAILABLE', handler: async ({ client, params, file, cleanup }) => {
      const ext = extname(file.name).toLowerCase()
      if (file.type !== allowed[ext] || !validMagic(ext, file.buffer)) throw new LoginError(400, 'INVALID_FILE')
      const report = (await client.query('SELECT public.p4_payroll_accountability($1::uuid) AS result', [params.id])).rows[0].result
      if (!report.report) throw new LoginError(409, 'REPORT_REQUIRED')
      const path = `${params.id}/${randomUUID()}-${safeFileName(file.name)}`
      await storage.put(BUCKET, path, file.buffer)
      cleanup.push(() => storage.remove(BUCKET, path))
      const result = (await client.query('SELECT public.p5_add_accountability_attachment($1::uuid,$2::text,$3::text,$4::text) AS result',
        [params.id, path, file.name, file.type])).rows[0].result
      return { id: result.id, file_name: result.file_name, uploaded_at: result.uploaded_at }
    } })
}
