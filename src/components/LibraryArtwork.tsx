import { useRef, useState } from 'react'
import { Download, ExternalLink, Upload, X } from 'lucide-react'
import { asianWikiImageUrl, commonsImageUrl, localArtworkId, type ArtworkKind } from '../../server/artwork-source'
import type { ArtworkCredit } from '../../server/wikimedia-types'
import { api, ApiError } from '../api'
import type { Snapshot } from '../types'
import { Artwork } from './Artwork'
import { CommonsCredit } from './WikimediaSources'

type ArtworkEntry = { kind: ArtworkKind; id: number; name: string; url: string; artworkCredit?: ArtworkCredit }
const entryKey = ({ kind, id }: ArtworkEntry) => `${kind}-${id}`
const canDownload = ({ url, artworkCredit }: ArtworkEntry) => !!(asianWikiImageUrl(url) || (artworkCredit && commonsImageUrl(url)))
const remoteUrl = (url: string) => /^https?:\/\//i.test(url) && URL.canParse(url)
const artworkStatus = (url: string) => {
  if (localArtworkId(url) || /^data:image\//i.test(url)) return 'Local'
  return remoteUrl(url) ? 'Remote' : 'Missing'
}

export function LibraryArtwork({ data, onClose, onSaved }: {
  data: Snapshot; onClose: () => void; onSaved: () => Promise<void>
}) {
  const [filter, setFilter] = useState('Needs attention')
  const [busy, setBusy] = useState(false)
  const [batch, setBatch] = useState(false)
  const [status, setStatus] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const stop = useRef(false)
  const entries: ArtworkEntry[] = [
    ...data.titles.map(({ id, name, posterUrl }) => ({ kind: 'title' as const, id, name, url: posterUrl })),
    ...data.people.map(({ id, name, photoUrl, artworkCredit }) => ({ kind: 'person' as const, id, name, url: photoUrl, artworkCredit })),
  ]
  const counts = { Local: 0, Remote: 0, Missing: 0 }
  for (const { url } of entries) counts[artworkStatus(url)]++
  const visible = entries.filter(({ url }) => filter === 'Needs attention' ? artworkStatus(url) !== 'Local' : artworkStatus(url) === filter)
  const downloadable = entries.filter(canDownload)
  const close = () => { if (!busy) onClose() }

  const save = async (items: ArtworkEntry[], file?: File) => {
    const multiple = items.length > 1
    stop.current = false
    setBusy(true)
    setBatch(multiple)
    setStatus('Saving artwork…')
    const savedUrls = new Map<string, string>()
    const failures: Record<string, string> = {}
    let saved = 0
    let failed = 0
    let stopped = ''
    let lastDownload = 0
    try {
      for (const item of items) {
        const cached = savedUrls.get(item.url)
        if (!file && !cached) {
          const wait = 750 - (Date.now() - lastDownload)
          if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
        }
        if (stop.current) { stopped = 'Stopped.'; break }
        try {
          const imageUrl = file ? (await api.uploadImage(file)).url : cached
          if (!imageUrl) lastDownload = Date.now()
          const result = await api.saveArtwork(item.kind, item.id, item.url, imageUrl)
          savedUrls.set(item.url, result.url)
          failures[entryKey(item)] = ''
          saved++
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Could not save artwork.'
          failures[entryKey(item)] = message
          failed++
          if (multiple && error instanceof ApiError && (error.status === 403 || error.status === 429)) {
            stopped = message
            break
          }
        }
        if (multiple) setStatus(`Processed ${saved + failed} of ${items.length} images…`)
      }
      setErrors((current) => ({ ...current, ...failures }))
      const remaining = items.length - saved - failed
      setStatus([`${saved} saved`, failed && `${failed} failed`, remaining && `${remaining} remaining`].filter(Boolean).join(' · ') + (stopped ? `. ${stopped}` : ''))
      await onSaved()
    } finally {
      setBatch(false)
      setBusy(false)
    }
  }

  return <div className="scrim" onMouseDown={(event) => event.target === event.currentTarget && close()}>
    <aside className="drawer" aria-label="Library artwork">
      <header className="drawer-header"><h2>Library artwork</h2><button className="icon-button" onClick={close} disabled={busy} aria-label="Close"><X /></button></header>
      <div className="artwork-library">
        <div className="artwork-controls">
          <label>Artwork status <select value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option>Needs attention</option><option>Remote</option><option>Missing</option><option>Local</option>
          </select></label>
          {batch
            ? <button className="button secondary" onClick={() => { stop.current = true }}>Stop after current image</button>
            : <button className="button secondary" disabled={busy || !downloadable.length} onClick={() => void save(downloadable)}><Download />Save linked images ({downloadable.length})</button>}
        </div>
        <p className="artwork-summary">{counts.Local} local · {counts.Remote} remote · {counts.Missing} missing</p>
        {status && <p role="status" className="artwork-summary">{status}</p>}
        <div className="artwork-rows">{visible.map((item) => <div className="artwork-row" key={entryKey(item)}>
          <Artwork src={item.url} name={item.name} kind={item.kind} loading="lazy" />
          <div><strong>{item.name}</strong><small>{item.kind === 'title' ? 'Poster' : 'Profile photo'} · {artworkStatus(item.url)}</small>
            {item.artworkCredit && <CommonsCredit credit={item.artworkCredit} />}
            {errors[entryKey(item)] && <small role="alert">{errors[entryKey(item)]}</small>}
          </div>
          <div className="artwork-row-actions">
            {remoteUrl(item.url) && <a className="icon-button" href={item.url} target="_blank" rel="noreferrer" aria-label={`Open image for ${item.name}`}><ExternalLink /></a>}
            {canDownload(item) && <button className="icon-button" disabled={busy} onClick={() => void save([item])} aria-label={`Save image for ${item.name}`} title="Save image locally"><Download /></button>}
            <label className="icon-button artwork-upload" title="Upload image file"><Upload /><input type="file" accept="image/jpeg,image/png,image/gif,image/webp" disabled={busy} aria-label={`Upload image for ${item.name}`} onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file) void save([item], file)
            }} /></label>
          </div>
        </div>)}</div>
        {!visible.length && <p className="artwork-summary">No artwork matches this status.</p>}
      </div>
    </aside>
  </div>
}
