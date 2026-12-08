import { useEffect, useRef, useState } from 'react'
import { Check, Download, ExternalLink, LoaderCircle, X } from 'lucide-react'
import { api, ApiError } from '../api'
import type { AsianWikiPreview, WatchStatus } from '../types'
import { Artwork } from './Artwork'
import { resolveSavedImages } from '../saved-images'
import type { WikimediaPreview } from '../../server/wikimedia-types'
import { CommonsCredit, WikimediaSources } from './WikimediaSources'

export function ImportTitle({ onClose, onImported }: { onClose: () => void; onImported: (titleId: number) => Promise<void> }) {
  const [url, setUrl] = useState('')
  const [savedFile, setSavedFile] = useState<File | null>(null)
  const [savedImages, setSavedImages] = useState<File[]>([])
  const [localImages, setLocalImages] = useState(new Map<string, File>())
  const [missingImages, setMissingImages] = useState(0)
  const [preview, setPreview] = useState<AsianWikiPreview | WikimediaPreview | null>(null)
  const [status, setStatus] = useState<WatchStatus>('watchlist')
  const [castLimit, setCastLimit] = useState(500)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [blockedUrl, setBlockedUrl] = useState('')
  const [result, setResult] = useState<{ created: boolean; peopleCreated: number; creditsCreated: number } | null>(null)
  const savedDetails = useRef<HTMLDetailsElement>(null)
  useEffect(() => () => { for (const url of localImages.keys()) URL.revokeObjectURL(url) }, [localImages])
  const isWikimedia = wikimediaInput(url)
  const wiki = preview && 'qid' in preview ? preview : null
  const asian = preview && 'posterUrl' in preview ? preview : null
  const selectedImages = asian ? [...new Set([asian.posterUrl, ...asian.cast.slice(0, castLimit).map((person) => person.photoUrl)])].filter((source) => localImages.has(source)) : []

  const loadPreview = async (file?: File) => {
    setBusy(true); setError(''); setResult(null); setPreview(null); setMissingImages(0); setBlockedUrl('')
    const images = new Map<string, File>()
    try {
      if (!file && isWikimedia) {
        const data = await api.previewWikimedia(url.trim())
        setPreview(data)
        setCastLimit(data.cast.length)
        return
      }
      if (!URL.canParse(url.trim())) throw new Error('Enter a title URL or a Wikidata ID.')
      if (file && file.size > 2 * 1024 * 1024) throw new Error('Choose an HTML file smaller than 2 MB')
      const data = await api.previewAsianWiki(url, file ? await file.text() : undefined)
      const resolved = resolveSavedImages(data, file ? savedImages : [], (image) => {
        for (const [url, existing] of images) if (existing === image) return url
        const url = URL.createObjectURL(image)
        images.set(url, image)
        return url
      })
      setPreview(resolved.preview)
      setMissingImages(resolved.missing)
      setCastLimit(Math.min(500, data.cast.length))
    } catch (err) {
      setError(message(err))
      if (!isWikimedia && err instanceof ApiError && err.status === 403) {
        setBlockedUrl(url.trim())
        if (savedDetails.current) savedDetails.current.open = true
      }
    }
    finally { setLocalImages(images); setBusy(false) }
  }
  const runImport = async () => {
    if (!preview) return
    setBusy(true); setError('')
    try {
      if (wiki) {
        const imported = await api.importWikimedia(wiki, status, castLimit)
        setResult(imported)
        await onImported(imported.titleId)
        return
      }
      if (!asian) return
      const uploaded = new Map<string, string>()
      for (const source of selectedImages) {
        const file = localImages.get(source)
        if (!file) continue
        if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} is larger than the 5 MB image limit`)
        uploaded.set(source, (await api.uploadImage(file)).url)
      }
      const importedPreview = {
        ...asian, posterUrl: uploaded.get(asian.posterUrl) ?? asian.posterUrl,
        cast: asian.cast.slice(0, castLimit).map((person) => ({ ...person, photoUrl: uploaded.get(person.photoUrl) ?? person.photoUrl })),
      }
      const imported = await api.importAsianWiki(importedPreview, status, castLimit)
      setResult(imported)
      await onImported(imported.titleId)
    } catch (err) { setError(message(err)) }
    finally { setBusy(false) }
  }

  return <div className="scrim" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
    <aside className="drawer import-drawer" aria-label="Import a title">
      <header className="drawer-header"><h2>Import a title</h2><button className="icon-button" onClick={onClose} aria-label="Close"><X /></button></header>
      <div className="import-body">
        <form className="import-url" onSubmit={(event) => { event.preventDefault(); loadPreview() }}>
          <div className="field"><label htmlFor="import-title-url">Title URL or Wikidata ID</label><div className="import-url-row"><input id="import-title-url" autoFocus required disabled={busy} value={url} onChange={(event) => { setUrl(event.target.value); setPreview(null); setResult(null); setError(''); setBlockedUrl('') }} placeholder="AsianWiki, Wikipedia, or Q65258113" /><button className="button secondary" disabled={busy}>{busy && !preview ? <LoaderCircle className="spin" /> : <Download />}Preview</button></div></div>
        </form>
        {error && <div className="inline-error">{error}</div>}
        {!isWikimedia && <details className="import-saved" ref={savedDetails}>
          <summary>Blocked? Import a saved AsianWiki page</summary>
          {/^https?:\/\//i.test(blockedUrl) && <p><a href={blockedUrl} target="_blank" rel="noreferrer">Open on AsianWiki <ExternalLink /></a></p>}
          <p>In your browser, use <strong>Save Page As → Webpage, Complete</strong> to include images. Enter the same title URL above, select the .html file (up to 2 MB), and choose its companion folder below. HTML-only pages also work.</p>
          <form onSubmit={(event) => { event.preventDefault(); if (savedFile) loadPreview(savedFile) }}>
            <div className="field"><label htmlFor="asianwiki-html">Saved AsianWiki page</label><input id="asianwiki-html" type="file" accept=".html,.htm,text/html" required disabled={busy} onChange={(event) => { setSavedFile(event.target.files?.[0] ?? null); setPreview(null); setResult(null); setError('') }} /></div>
            <div className="field"><label htmlFor="asianwiki-images">Downloaded image folder (optional)</label><input id="asianwiki-images" type="file" {...{ webkitdirectory: '' }} multiple disabled={busy} onChange={(event) => { setSavedImages(Array.from(event.target.files ?? [])); setPreview(null); setResult(null); setError(''); setMissingImages(0) }} /><small>Choose the folder saved beside the HTML, often ending in “_files”. Only matching poster and cast images are imported. JPEG, PNG, GIF, and WebP are supported, up to 5 MB each.</small></div>
            <button className="button secondary" disabled={busy || !savedFile || !url.trim()}><Download />Preview saved HTML</button>
          </form>
        </details>}
        {preview && missingImages > 0 && <div className="inline-error">{missingImages} downloaded {missingImages === 1 ? 'image was' : 'images were'} not found. Select the companion image folder and preview again to include them.</div>}
        {preview && !result && localImages.size > 0 && <p className="import-image-count">{selectedImages.length} downloaded {selectedImages.length === 1 ? 'image is' : 'images are'} ready to upload for this selection. Existing local artwork is kept.</p>}
        {!preview && !busy && <div className="import-empty"><Download /><h3>Import a film or series</h3><p>Paste an AsianWiki, English Wikipedia, or Korean Wikipedia title link, or enter a Wikidata ID.</p></div>}
        {busy && !preview && <div className="import-empty"><LoaderCircle className="spin" /><h3>Reading {isWikimedia ? 'Wikimedia' : 'AsianWiki'}…</h3></div>}
        {preview && <>
          <section className="import-preview-head"><Artwork src={asian?.posterUrl} name={preview.name} /><div><span>{preview.type} · {preview.year ?? 'Year unknown'}</span><h3>{preview.name}</h3><small>{preview.episodesTotal ? `${preview.episodesTotal} episodes · ` : ''}${preview.cast.length} cast members found</small>{wiki ? <WikimediaSources qid={wiki.qid} articles={wiki.articles} /> : asian && <a href={asian.sourceUrl} target="_blank" rel="noreferrer">View source <ExternalLink /></a>}</div></section>
          {wiki?.warnings.map((warning) => <p className="import-image-count" key={warning}>{warning}</p>)}
          <section className="import-settings">
            <div className="field"><label>Add to</label><select value={status} onChange={(event) => setStatus(event.target.value as WatchStatus)}><option value="watchlist">Watchlist</option><option value="watching">Watching</option><option value="completed">Completed</option><option value="paused">Paused</option><option value="dropped">Dropped</option></select></div>
            <div className="field"><label>Cast depth</label><select value={castLimit} onChange={(event) => setCastLimit(Number(event.target.value))}>
              {wiki && <option value={0}>Title only</option>}
              {preview.cast.length > 10 && <option value={10}>First 10</option>}
              {preview.cast.length > 25 && <option value={25}>First 25</option>}
              {preview.cast.length > 0 && <option value={Math.min(500, preview.cast.length)}>{preview.cast.length > 500 ? 'First 500' : `Everyone (${preview.cast.length})`}</option>}
            </select></div>
          </section>
          {castLimit > 0 && <section className="import-cast"><div className="section-heading"><h3>Cast preview</h3><span>Importing {castLimit}</span></div><div>{preview.cast.slice(0, castLimit).map((person, index) => {
            const photo = 'photo' in person ? person.photo : null
            return <div className="import-person" key={'qid' in person ? person.qid : person.asianwikiUrl}><span>{index + 1}</span><Artwork kind="person" src={'photoUrl' in person ? person.photoUrl : photo?.url} name={person.name} loading="lazy" /><div><strong>{person.name}</strong><small>{person.characterName || person.role}</small>{photo && <CommonsCredit credit={photo.credit} />}</div><em>{person.role}</em></div>
          })}</div></section>}
          {result && <div className="import-success"><Check /><div><strong>{result.created ? 'Title imported' : 'Existing title updated'}</strong><span>{result.peopleCreated} new people and {result.creditsCreated} new connections added.</span></div></div>}
          <footer className="drawer-actions"><button className="button primary" type="button" disabled={busy || !!result} onClick={runImport}>{busy ? <LoaderCircle className="spin" /> : <Download />}{busy ? 'Importing…' : castLimit ? `Import ${castLimit} cast ${castLimit === 1 ? 'member' : 'members'}` : 'Import title'}</button></footer>
        </>}
      </div>
    </aside>
  </div>
}

const message = (error: unknown) => error instanceof Error ? error.message : 'Could not import this page'

function wikimediaInput(input: string) {
  const value = input.trim()
  if (/^q\d+$/i.test(value)) return true
  if (!URL.canParse(value)) return false
  const host = new URL(value).hostname
  return /^(?:en|ko)(?:\.m)?\.wikipedia\.org$|^(?:www\.)?wikidata\.org$/.test(host)
}
