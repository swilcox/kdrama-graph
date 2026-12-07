export type ArtworkKind = 'title' | 'person'

export function localArtworkId(url: string) {
  return /^\/api\/images\/([a-f0-9]{64})$/.exec(url)?.[1]
}

export function asianWikiImageUrl(source: string): URL | null {
  let url: URL
  try { url = new URL(source) } catch { return null }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) return null
  if (url.hostname !== 'asianwiki.com' && url.hostname !== 'www.asianwiki.com') return null
  if (!url.pathname.startsWith('/images/')) return null
  url.protocol = 'https:'
  url.hostname = 'asianwiki.com'
  url.hash = ''
  return url
}

export function commonsImageUrl(source: string): URL | null {
  let url: URL
  try { url = new URL(source) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  if (!['upload.wikimedia.org', 'thumb.wikimedia.org'].includes(url.hostname)) return null
  if (!url.pathname.startsWith('/wikipedia/commons/')) return null
  url.search = ''
  url.hash = ''
  return url
}
