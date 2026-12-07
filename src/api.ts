import type { AsianWikiPreview, PersonDraft, Snapshot, TitleDraft, WatchStatus } from './types'
import type { ArtworkKind } from '../server/artwork-source'
import type { WikimediaPreview } from '../server/wikimedia-types'

type ImportResult = { titleId: number; created: boolean; peopleCreated: number; creditsCreated: number }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function request(path: string, init?: RequestInit) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...init,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    throw new ApiError(typeof body.error === 'string' ? body.error : 'Could not save your changes', response.status)
  }
  return response.json()
}

export const api = {
  uploadImage: (file: File) => request('/api/images', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }) as Promise<{ url: string }>,
  saveArtwork: (kind: ArtworkKind, id: number, expectedUrl: string, imageUrl?: string) =>
    request('/api/artwork/save', { method: 'POST', body: JSON.stringify({ kind, id, expectedUrl, imageUrl }) }) as Promise<{ url: string }>,
  snapshot: () => request('/api/snapshot') as Promise<Snapshot>,
  createTitle: (body: TitleDraft) => request('/api/titles', { method: 'POST', body: JSON.stringify(body) }),
  updateTitle: (id: number, body: TitleDraft) => request(`/api/titles/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteTitle: (id: number) => request(`/api/titles/${id}`, { method: 'DELETE' }),
  createTitleLink: (body: { sourceTitleId: number; targetTitleId: number; episode: number | null; note: string }) =>
    request('/api/title-links', { method: 'POST', body: JSON.stringify(body) }),
  deleteTitleLink: (id: number) => request(`/api/title-links/${id}`, { method: 'DELETE' }),
  createPerson: (body: PersonDraft) => request('/api/people', { method: 'POST', body: JSON.stringify(body) }),
  updatePerson: (id: number, body: PersonDraft) => request(`/api/people/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  setCredit: (body: { titleId: number; personId: number; characterName: string; role: string }) =>
    request('/api/credits', { method: 'PUT', body: JSON.stringify(body) }),
  deleteCredit: (id: number) => request(`/api/credits/${id}`, { method: 'DELETE' }),
  previewAsianWiki: (url: string, html?: string) => request('/api/import/asianwiki/preview', { method: 'POST', body: JSON.stringify({ url, html }) }) as Promise<AsianWikiPreview>,
  importAsianWiki: (preview: AsianWikiPreview, status: WatchStatus, castLimit: number) =>
    request('/api/import/asianwiki', { method: 'POST', body: JSON.stringify({ preview, status, castLimit }) }) as Promise<ImportResult>,
  previewWikimedia: (input: string) => request('/api/import/wikimedia/preview', { method: 'POST', body: JSON.stringify({ input }) }) as Promise<WikimediaPreview>,
  importWikimedia: (preview: WikimediaPreview, status: WatchStatus, castLimit: number) =>
    request('/api/import/wikimedia', { method: 'POST', body: JSON.stringify({ preview, status, castLimit }) }) as Promise<ImportResult>,
}
