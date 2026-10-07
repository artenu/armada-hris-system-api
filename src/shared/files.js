import { env } from '../config/env.js'
import { signObjectLink } from '../storage/storage.js'
import { authenticate } from '../middleware/authenticate.js'
import { runAuthorized, domainError, defaultDeps } from './domain.js'

export function apiOrigin(request) {
  if (env.PUBLIC_API_ORIGIN) return new URL(env.PUBLIC_API_ORIGIN).origin
  return `${request.protocol}://${request.host}`
}

export function signedFileUrl(request, object, sign = signObjectLink) {
  const name = encodeURIComponent((object.fileName || object.path.split('/').pop()).replace(/[^A-Za-z0-9._-]+/g, '_').slice(-80))
  return { url: apiOrigin(request) + '/api/files/' + name + '?token=' + sign(object), expires_in: object.ttlSeconds }
}

// Binary upload route: raw body (application/octet-stream) plus encoded file
// name/type headers. The handler stores the object and records metadata in the
// same authorized transaction; any failure (including COMMIT) removes the object.
export function uploadRoute(app, { url, access, params, headers, maxBytes, handler, unavailable, deps = defaultDeps }) {
  app.register(async scope => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: maxBytes }, (_request, body, done) => done(null, body))
    scope.post(url, { preHandler: authenticate, bodyLimit: maxBytes }, async (request, reply) => {
      const p = params.safeParse(request.params ?? {})
      const h = headers.safeParse(request.headers ?? {})
      if (!p.success || !h.success || !Buffer.isBuffer(request.body) || !request.body.length || Object.keys(request.query ?? {}).length) {
        return reply.code(400).send({ error: 'INVALID_REQUEST' })
      }
      const cleanup = []
      try {
        return await runAuthorized(request.authUserId, access, (client, viewer) =>
          handler({ client, viewer, request, params: p.data, file: { name: h.data['x-file-name'], type: h.data['x-file-type'] || null, buffer: request.body }, cleanup }), deps)
      } catch (error) {
        for (const undo of cleanup) await undo().catch(() => {})
        const safe = domainError(error, unavailable)
        if (safe.statusCode >= 500) request.log.error({ sqlstate: error?.code ?? null }, 'upload failed')
        return reply.code(safe.statusCode).send(safe.body)
      }
    })
  })
}

// Inline-safe types inferred from the stored object name (legacy signed URLs
// served the original object type); anything else is downloaded.
export function contentTypeFor(name) {
  const extension = /\.([a-z0-9]+)$/i.exec(name ?? '')?.[1]?.toLowerCase()
  return { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[extension] ?? null
}
