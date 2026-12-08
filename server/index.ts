import express from 'express'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import {
  closeDatabase, createPerson, createTitle, createTitleLink, databaseHealth, deleteCredit, deleteTitle, deleteTitleLink,
  attachArtwork, copyArtworkCredit, getArtworkUrl, getImage, getSnapshot, hasArtworkCredit, hasStoredArtwork,
  importAsianWiki, importWikimedia, setCredit, storeImage, updatePerson, updateTitle,
} from './db.js'
import { AsianWikiBlockedError, previewAsianWiki } from './asianwiki.js'
import { ArtworkDownloadError, downloadArtwork, imageContentType } from './images.js'
import { asianWikiImageUrl, commonsImageUrl } from './artwork-source.js'
import { previewWikimedia, WikimediaError } from './wikimedia.js'
import { wikimediaPreviewSchema } from './wikimedia-types.js'

const app = express()
const port = Number(process.env.PORT || 8787)
const appVersion = process.env.APP_VERSION || 'dev'
const appRevision = process.env.APP_REVISION || 'unknown'
// Allow JSON escaping overhead for the preview's 2 MB saved HTML limit.
app.use('/api/import/asianwiki/preview', express.json({ limit: '12mb' }))
app.use(express.json({ limit: '1mb' }))
let shuttingDown = false

const titleSchema = z.object({
  name: z.string().trim().min(1).max(160),
  type: z.enum(['series', 'movie']),
  year: z.number().int().min(1900).max(2100).nullable().optional(),
  status: z.enum(['watchlist', 'watching', 'completed', 'paused', 'dropped']),
  episodesWatched: z.number().int().min(0).optional(),
  episodesTotal: z.number().int().positive().nullable().optional(),
  rating: z.number().min(0).max(10).nullable().optional(),
  posterUrl: z.string().max(1000).optional(),
  asianwikiUrl: z.union([z.string().url(), z.literal('')]).optional(),
  notes: z.string().max(10000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
})
const personSchema = z.object({
  name: z.string().trim().min(1).max(120),
  photoUrl: z.string().max(1000).optional(),
  asianwikiUrl: z.union([z.string().url(), z.literal('')]).optional(),
  notes: z.string().max(5000).optional(),
  favorite: z.boolean().optional(),
})

app.get('/api/health', (_req, res) => {
  try {
    if (shuttingDown || !databaseHealth()) return res.status(503).json({ status: 'unhealthy' })
    res.json({ status: 'ok', version: appVersion, revision: appRevision })
  } catch {
    res.status(503).json({ status: 'unhealthy' })
  }
})
app.get('/api/snapshot', (_req, res) => res.json(getSnapshot()))
app.post('/api/images', express.raw({ type: 'application/octet-stream', limit: '5mb' }), (req, res) => {
  const data = req.body
  const contentType = Buffer.isBuffer(data) ? imageContentType(data) : null
  if (!contentType) return res.status(400).json({ error: 'Choose a JPEG, PNG, GIF, or WebP image (up to 5 MB each)' })
  res.json({ url: storeImage(data, contentType) })
})
app.get('/api/images/:id', (req, res) => {
  const image = /^[a-f0-9]{64}$/.test(req.params.id) ? getImage(req.params.id) : undefined
  if (!image) return res.status(404).end()
  res.set({ 'Content-Type': image.content_type, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' })
  res.send(Buffer.from(image.data))
})
app.post('/api/artwork/save', route(z.object({
  kind: z.enum(['title', 'person']), id: z.number().int().positive(),
  expectedUrl: z.string(), imageUrl: z.string().optional(),
}), async ({ kind, id, expectedUrl, imageUrl }) => {
  const current = getArtworkUrl(kind, id)
  if (current === undefined) throw new ArtworkDownloadError('This library entry no longer exists.', 404)
  if (current !== expectedUrl) throw new ArtworkDownloadError('This artwork changed. Try again with the latest library data.', 409)
  let url = imageUrl
  if (url !== undefined) {
    if (!hasStoredArtwork(url)) throw new ArtworkDownloadError('This image file has not been saved.', 400)
  } else {
    const asianWiki = asianWikiImageUrl(current)
    const remote = asianWiki ?? (hasArtworkCredit(current) ? commonsImageUrl(current) : null)
    if (!remote) throw new ArtworkDownloadError('Choose an image file to save this artwork.', 400)
    const { data, contentType } = await downloadArtwork(remote, asianWiki ? 'AsianWiki' : 'Wikimedia Commons')
    if (getArtworkUrl(kind, id) !== current) throw new ArtworkDownloadError('This artwork changed during the download. Try again with the latest library data.', 409)
    url = storeImage(data, contentType)
  }
  if (!attachArtwork(kind, id, expectedUrl, url)) throw new ArtworkDownloadError('This artwork changed. Try again with the latest library data.', 409)
  if (imageUrl === undefined) copyArtworkCredit(current, url)
  return { url }
}))
app.post('/api/titles', route(titleSchema, (body) => ({ id: createTitle(body) })))
app.put('/api/titles/:id', route(titleSchema, (body, req) => {
  updateTitle(Number(req.params.id), body)
  return { ok: true }
}))
app.delete('/api/titles/:id', (req, res) => {
  deleteTitle(Number(req.params.id))
  res.json({ ok: true })
})
app.post('/api/title-links', route(z.object({
  sourceTitleId: z.number().int().positive(), targetTitleId: z.number().int().positive(),
  episode: z.number().int().positive().nullable(), note: z.string().trim().max(500),
}), (body) => ({ id: createTitleLink(body.sourceTitleId, body.targetTitleId, body.episode, body.note) })))
app.delete('/api/title-links/:id', (req, res) => {
  deleteTitleLink(Number(req.params.id))
  res.json({ ok: true })
})
app.post('/api/people', route(personSchema, (body) => ({ id: createPerson(body) })))
app.put('/api/people/:id', route(personSchema, (body, req) => {
  updatePerson(Number(req.params.id), body)
  return { ok: true }
}))
app.put('/api/credits', route(z.object({
  titleId: z.number().int().positive(), personId: z.number().int().positive(),
  characterName: z.string().max(120).default(''), role: z.string().max(60).default('Cast'),
}), (body) => {
  setCredit(body.titleId, body.personId, body.characterName, body.role)
  return { ok: true }
}))
app.delete('/api/credits/:id', (req, res) => {
  deleteCredit(Number(req.params.id))
  res.json({ ok: true })
})
app.post('/api/import/asianwiki/preview', route(z.object({ url: z.string().url(), html: z.string().min(1).max(2 * 1024 * 1024).optional() }), async (body) => {
  return await previewAsianWiki(body.url, body.html)
}))
app.post('/api/import/asianwiki', route(z.object({
  preview: z.object({
    sourceUrl: z.string().url(), name: z.string().min(1), type: z.enum(['series', 'movie']),
    year: z.number().int().nullable(), episodesTotal: z.number().int().positive().nullable(),
    posterUrl: z.string(),
    cast: z.array(z.object({ name: z.string().min(1), asianwikiUrl: z.string().url(), photoUrl: z.string(), characterName: z.string(), role: z.string(), billingOrder: z.number().int().min(0) })),
  }),
  status: z.enum(['watchlist', 'watching', 'completed', 'paused', 'dropped']),
  castLimit: z.number().int().min(1).max(500),
}), (body) => importAsianWiki(body.preview, body.status, body.castLimit)))
app.post('/api/import/wikimedia/preview', route(z.object({ input: z.string().trim().min(1).max(1500) }),
  (body) => previewWikimedia(body.input)))
app.post('/api/import/wikimedia', route(z.object({
  preview: wikimediaPreviewSchema,
  status: z.enum(['watchlist', 'watching', 'completed', 'paused', 'dropped']),
  castLimit: z.number().int().min(0).max(100),
}), (body) => importWikimedia(body.preview, body.status, body.castLimit)))

const dist = resolve('dist')
if (existsSync(dist)) {
  app.use(express.static(dist))
  app.get('*splat', (_req, res) => res.sendFile(resolve(dist, 'index.html')))
}

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof AsianWikiBlockedError) return res.status(403).json({ error: error.message })
  if (error instanceof ArtworkDownloadError) return res.status(error.status).json({ error: error.message })
  if (error instanceof WikimediaError) return res.status(error.status).json({ error: error.message })
  if (error && typeof error === 'object' && 'type' in error && error.type === 'entity.too.large') {
    return res.status(413).json({ error: 'The selected file is too large. HTML is limited to 2 MB and each image to 5 MB.' })
  }
  console.error(error)
  res.status(500).json({ error: error instanceof Error ? error.message : 'Unexpected error' })
})

if (process.env.NODE_ENV !== 'test') {
  const server = app.listen(port, () => console.log(`Scene Map listening on http://0.0.0.0:${port}`))
  const shutdown = (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    console.log(`${signal} received; finishing active requests`)
    const deadline = setTimeout(() => {
      console.error('Graceful shutdown timed out')
      process.exit(1)
    }, 10_000)
    deadline.unref()
    server.close(() => {
      try {
        closeDatabase()
        console.log('SQLite checkpoint complete')
        process.exit(0)
      } catch (error) {
        console.error('Could not close SQLite cleanly', error)
        process.exit(1)
      }
    })
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))
}

function route<T extends z.ZodTypeAny>(schema: T, handler: (body: z.infer<T>, req: express.Request) => unknown) {
  return async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const parsed = schema.safeParse(req.body)
      if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() })
      res.json(await handler(parsed.data, req))
    } catch (error) {
      next(error)
    }
  }
}

export { app }
