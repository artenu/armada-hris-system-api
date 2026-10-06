import { LoginError } from '../auth/auth.service.js'
import { call as defaultCall } from './travel.repository.js'
import { storage as defaultStorage, safeFileName, assertObjectPath } from '../../storage/storage.js'
import { signedFileUrl } from '../../shared/files.js'

const BUCKET = 'dinas-files'
const json = value => JSON.stringify(value)
// LPJ documentation must reference objects uploaded for this trip only.
const tripPath = (tripId, path, folder = '') => {
  try { assertObjectPath(BUCKET, path) } catch { return false }
  return path.startsWith(`${tripId}/${folder}`)
}

export function travelService(call = defaultCall, storage = defaultStorage, now = () => Date.now()) {
  return {
    mine: ({ client }) => call(client, 'mine'),
    workspace: ({ client }) => call(client, 'workspace'),
    createTrip: async ({ client, body }) => ({ id: await call(client, 'saveTrip', [json(body)]) }),
    decideTrip: decision => ({ client, params, body }) => call(client, 'decideTrip', [params.id, decision, body.note, body.takeover_reason]),
    cashAdvance: async ({ client, params, body }) => ({ id: await call(client, 'cashAdvance', [params.id, json(body)]) }),
    decideCashAdvance: decision => ({ client, params }) => call(client, 'decideCashAdvance', [params.id, decision]),
    reimbursement: async ({ client, params, body }) => ({ id: await call(client, 'reimbursement', [params.id, json(body)]) }),
    decideReimbursement: decision => ({ client, params }) => call(client, 'decideReimbursement', [params.id, decision]),
    approveEntertain: ({ client, params }) => call(client, 'approveEntertain', [params.id]),
    meeting: ({ client, params, body }) => call(client, 'meeting', [params.id, json(body)]),
    report: ({ client, params, body }) => {
      if (!body.documentation_photos.every(path => tripPath(params.id, path, 'lpj/'))) throw new LoginError(400, 'INVALID_REQUEST')
      return call(client, 'report', [params.id, json(body)])
    },
    upload: async ({ client, params, file, cleanup }) => {
      const access = await call(client, 'tripAccess', [params.id])
      if (!access.owner) throw new LoginError(404, 'NOT_FOUND')
      const path = `${params.id}/lpj/${now()}_${safeFileName(file.name)}`
      await storage.put(BUCKET, path, file.buffer)
      cleanup.push(() => storage.remove(BUCKET, path))
      return { path }
    },
    link: async ({ client, params, body, request }) => {
      if (!tripPath(params.id, body.path)) throw new LoginError(400, 'INVALID_REQUEST')
      await call(client, 'tripAccess', [params.id])
      const extension = /\.([a-z0-9]+)$/i.exec(body.path)?.[1]?.toLowerCase()
      const contentType = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[extension] ?? null
      return signedFileUrl(request, { bucket: BUCKET, path: body.path, fileName: body.path.split('/').pop(), contentType, ttlSeconds: 300 })
    }
  }
}

export const travel = travelService()
