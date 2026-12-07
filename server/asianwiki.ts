import * as cheerio from 'cheerio'

const BASE = 'https://asianwiki.com'
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/125 Safari/537.36 SceneMap/0.1'

export class AsianWikiBlockedError extends Error {}

export type AsianWikiPreview = {
  sourceUrl: string
  name: string
  type: 'series' | 'movie'
  year: number | null
  episodesTotal: number | null
  posterUrl: string
  cast: Array<{
    name: string
    asianwikiUrl: string
    photoUrl: string
    characterName: string
    role: string
    billingOrder: number
  }>
}

export async function previewAsianWiki(inputUrl: string, savedHtml?: string): Promise<AsianWikiPreview> {
  const sourceUrl = normalizeAsianWikiUrl(inputUrl)
  if (savedHtml !== undefined) {
    if (Buffer.byteLength(savedHtml, 'utf8') > 2 * 1024 * 1024) throw new Error('Choose an HTML file smaller than 2 MB')
    return parseAsianWikiHtml(savedHtml, sourceUrl, true)
  }
  const pageName = decodeURIComponent(new URL(sourceUrl).pathname.slice(1))
  const printableUrl = `${BASE}/index.php?title=${encodeURIComponent(pageName)}&printable=yes`
  const response = await fetch(printableUrl, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' },
    signal: AbortSignal.timeout(20_000),
  })
  if (response.status === 403 || response.headers.get('cf-mitigated') === 'challenge') {
    await response.body?.cancel()
    const reason = response.status === 403 ? 'AsianWiki blocked the automatic request (HTTP 403).' : 'AsianWiki returned a browser challenge.'
    throw new AsianWikiBlockedError(`${reason} Save the complete page in your browser and use “Preview saved HTML” below.`)
  }
  if (!response.ok) throw new Error(`AsianWiki returned HTTP ${response.status}`)
  const html = await response.text()
  return parseAsianWikiHtml(html, sourceUrl)
}

export function normalizeAsianWikiUrl(input: string) {
  let url: URL
  try { url = new URL(input.trim()) } catch { throw new Error('Enter a complete AsianWiki URL') }
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  if (host !== 'asianwiki.com') throw new Error('Only asianwiki.com URLs can be imported')
  let pageName = url.pathname.replace(/^\/+|\/+$/g, '')
  if (pageName === 'index.php') pageName = url.searchParams.get('title') || ''
  if (!pageName || pageName.includes('/')) throw new Error('This does not look like an AsianWiki title page')
  return new URL(`/${pageName}`, BASE).toString()
}

export function parseAsianWikiHtml(html: string, sourceUrl: string, savedPage = false): AsianWikiPreview {
  const imageUrl = (path: string) => savedPage && path && !/^(https?:|data:|\/)/i.test(path) ? path : absolute(path)
  const $ = cheerio.load(html)
  if ($('#cf-error-details, #challenge-form').length || /Attention Required!|Just a moment/i.test($('title').text())) {
    throw new AsianWikiBlockedError('This is an AsianWiki protection page. Open the title in your browser until its cast is visible, save it as HTML, and use “Preview saved HTML” below.')
  }
  // Browsers may turn actor links into absolute URLs when saving a page.
  $('a[href]').each((_, element) => {
    const href = $(element).attr('href') || ''
    try {
      const url = new URL(href, BASE)
      if (/^https?:$/.test(url.protocol) && url.hostname.replace(/^www\./, '') === 'asianwiki.com') {
        $(element).attr('href', url.pathname + url.search + url.hash)
      }
    } catch { /* Leave unrecognized links for the parser to ignore. */ }
  })
  const content = $('#mw-content-text')
  const pageTitle = $('h1').first().text().trim()
  if (!pageTitle || !content.length || !content.find('#Profile').length) throw new Error('Could not recognize this AsianWiki title page')

  const profile = new Map<string, string>()
  const profileHeading = content.find('#Profile').closest('h2')
  profileHeading.next('ul').find('li').each((_, element) => {
    const key = $(element).find('b').first().text().replace(':', '').trim()
    const value = $(element).clone().find('b').first().remove().end().text().trim()
    if (key) profile.set(key, value)
  })
  const type: 'series' | 'movie' = profile.has('Movie') ? 'movie' : 'series'
  const profileTitle = profile.get(type === 'movie' ? 'Movie' : 'Drama') || pageTitle
  const name = profileTitle.split(/\s+\/\s+|\s+\(/)[0].trim() || pageTitle
  const date = profile.get('Release Date') || profile.get('Release Dates') || ''
  const yearMatch = date.match(/\b(19|20)\d{2}\b/)
  const episodeText = profile.get('Episodes') || ''
  const episodesTotal = type === 'series' ? parsePositiveInt(episodeText) : null
  const posterSrc = content.find('.thumb.tright img.thumbimage').first().attr('src') || content.find('.thumb.tright img').first().attr('src') || ''
  const castHeading = content.find('#Cast').closest('h2')
  const cast: AsianWikiPreview['cast'] = []
  let section = 'Lead'

  castHeading.nextUntil('h2').each((_, element) => {
    if (element.tagName === 'h3') {
      const heading = $(element).text().trim().toLowerCase()
      section = heading.includes('cameo') || heading.includes('special appearance') ? 'Cameo' : 'Supporting'
      return
    }
    if (element.tagName !== 'table') return
    const table = $(element)
    const imageLinks = table.find('a:has(img)').filter((_, anchor) => isPersonPath($(anchor).attr('href')))
    imageLinks.each((index, anchor) => {
      const href = $(anchor).attr('href') || ''
      const photo = $(anchor).find('img').attr('src') || ''
      const nameAnchor = table.find(`a[href="${escapeSelectorValue(href)}"]`).filter((_, candidate) => !$(candidate).find('img').length).first()
      const personName = nameAnchor.text().trim() || $(anchor).attr('title')?.replace(/ \(\d{4}\)$/, '') || ''
      if (!personName || cast.some((person) => person.asianwikiUrl.endsWith(href))) return
      const row = nameAnchor.closest('tr')
      const column = nameAnchor.closest('td').index()
      const characterName = cleanText(row.next('tr').find('td').eq(column).text())
      cast.push({
        name: personName,
        asianwikiUrl: absolute(href),
        photoUrl: imageUrl(photo),
        characterName,
        role: section === 'Lead' && index < 4 ? 'Lead' : section,
        billingOrder: cast.length,
      })
    })
  })
  castHeading.nextUntil('h2').filter('p').each((_, element) => {
    if (!/^Additional Cast Members:/i.test(cleanText($(element).text()))) return
    $(element).next('ul').find('li').each((_, item) => {
      const link = $(item).find('a').filter((_, anchor) => isPersonPath($(anchor).attr('href'))).first()
      const href = link.attr('href') || ''
      const personName = cleanText(link.text())
      if (!personName || cast.some((person) => person.asianwikiUrl === absolute(href))) return
      const characterName = cleanText($(item).clone().find('a').first().remove().end().text())
        .replace(/^[-–—]\s*/, '')
      cast.push({
        name: personName,
        asianwikiUrl: absolute(href),
        photoUrl: '',
        characterName,
        role: 'Supporting',
        billingOrder: cast.length,
      })
    })
  })
  if (!cast.length) throw new Error('No cast table was found on this AsianWiki page')
  return {
    sourceUrl, name, type, year: yearMatch ? Number(yearMatch[0]) : null,
    episodesTotal, posterUrl: imageUrl(posterSrc), cast,
  }
}

function absolute(path: string) {
  if (!path) return ''
  return new URL(path, BASE).toString()
}

function isPersonPath(path?: string) {
  return !!path && path.startsWith('/') && !path.startsWith('/File:') && !path.includes(':')
}

function parsePositiveInt(value: string) {
  const parsed = Number(value.match(/\d+/)?.[0])
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
}

function cleanText(value: string) {
  return value.replace(/\s+/g, ' ').trim()
}

function escapeSelectorValue(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}
