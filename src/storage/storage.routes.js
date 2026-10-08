import { storage as defaultStorage, verifyObjectLink, StorageError } from './storage.js'

// Types a browser could execute on the API origin are always downloaded.
const ACTIVE = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|application\/javascript|text\/javascript)/i

export function storageRoutes(app, { storage = defaultStorage } = {}) {
  // Shape mirrors legacy signed storage URLs: /<name>?token=…; the name is cosmetic.
  app.get('/api/files/:name', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (request, reply) => {
    let link
    try { link = verifyObjectLink(typeof request.query?.token === 'string' ? request.query.token : '') } catch { link = null }
    if (!link) return reply.code(404).send({ error: 'NOT_FOUND' })
    try {
      const file = await storage.open(link.bucket, link.path)
      const type = !link.contentType || ACTIVE.test(link.contentType) ? 'application/octet-stream' : link.contentType
      const name = link.fileName || link.path.split('/').pop()
      // Browser PDF viewers refuse sandboxed documents; PDFs are not scriptable on this origin.
      if (type !== 'application/pdf') reply.header('Content-Security-Policy', "sandbox; default-src 'none'")
      return reply
        .header('Content-Type', type)
        .header('Content-Length', file.size)
        .header('Content-Disposition', (type === 'application/octet-stream' || link.download ? 'attachment' : 'inline') +
          "; filename=\"" + name.replace(/[^A-Za-z0-9._-]/g, '_') + "\"; filename*=UTF-8''" + encodeURIComponent(name))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store')
        .send(file.stream)
    } catch (error) {
      if (error instanceof StorageError) return error.code === 'STORAGE_UNAVAILABLE'
        ? reply.code(503).send({ error: 'STORAGE_UNAVAILABLE' })
        : reply.code(404).send({ error: 'NOT_FOUND' })
      return reply.code(500).send({ error: 'STORAGE_UNAVAILABLE' })
    }
  })
}
