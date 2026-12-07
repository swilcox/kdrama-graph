import * as cheerio from 'cheerio'
import { commonsImageUrl } from './artwork-source.js'
import { artworkCreditSchema, qidSchema, type WikiLanguage, type WikimediaArticle, type WikimediaCast, type WikimediaPreview } from './wikimedia-types.js'

const WIKIDATA = 'www.wikidata.org'
const COMMONS = 'commons.wikimedia.org'
const languages = ['en', 'ko'] as const
const userAgent = 'SceneMap/0.4 (https://github.com/swilcox/kdrama-graph)'
const castLimit = 100
const seriesTypes = new Set(['Q5398426', 'Q1259759', 'Q581714', 'Q15416'])
const filmTypes = new Set(['Q11424', 'Q506240', 'Q24862'])

type WikiInput = { qid: string } | { language: WikiLanguage; title: string }
type Value = { id?: string; time?: string; amount?: string; text?: string } | string
type Snak = { datavalue?: { value: Value } }
type Statement = { rank?: string; mainsnak: Snak; qualifiers?: Record<string, Snak[]> }
type Entity = {
  id: string; missing?: string;
  labels?: Record<string, { value: string }>;
  aliases?: Record<string, Array<{ value: string }>>;
  sitelinks?: Record<string, { title: string }>;
  claims?: Record<string, Statement[]>;
}
type Role = WikimediaCast['role']
type ArticleCredit = { actorTitle: string; characterName: string; role: Role }
type ArticleData = { article: WikimediaArticle; credits: ArticleCredit[] }
type Wikipage = { title: string; pageprops?: { wikibase_item?: string }; imageinfo?: CommonsImage[] }
type WikiQuery = { query?: { pages?: Wikipage[]; normalized?: Array<{ from: string; to: string }>; redirects?: Array<{ from: string; to: string }> } }
type CommonsImage = { thumburl?: string; descriptionurl?: string; mime?: string; extmetadata?: Record<string, { value?: string }> }

export class WikimediaError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

export function parseWikimediaInput(input: string): WikiInput {
  const text = input.trim()
  const qid = text.toUpperCase()
  if (qidSchema.safeParse(qid).success) return { qid }
  let url: URL
  try { url = new URL(text) } catch { throw invalidInput() }
  if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password) throw invalidInput()
  if (['www.wikidata.org', 'wikidata.org'].includes(url.hostname)) {
    const id = /^\/(?:wiki|entity)\/(Q[1-9]\d{0,15})\/?$/i.exec(url.pathname)?.[1].toUpperCase()
    if (id) return { qid: id }
  }
  const language = /^(en|ko)(?:\.m)?\.wikipedia\.org$/.exec(url.hostname)?.[1] as WikiLanguage | undefined
  if (language) {
    const title = url.pathname === '/w/index.php' ? url.searchParams.get('title') : decodedWikiTitle(url.pathname)
    if (title && !title.includes('|') && title.length <= 300) return { language, title }
  }
  throw invalidInput()
}

function invalidInput() { return new WikimediaError('Enter an English or Korean Wikipedia article URL or a Wikidata ID such as Q65258113.') }
const wikiHost = (language: WikiLanguage) => `${language}.wikipedia.org`

function decodedWikiTitle(path: string) {
  if (!path.startsWith('/wiki/')) return undefined
  try { return decodeURIComponent(path.slice(6)).replaceAll('_', ' ') } catch { return undefined }
}

async function request<T>(host: string, params: Record<string, string>): Promise<T> {
  const query = new URLSearchParams({ format: 'json', formatversion: '2', ...params })
  try {
    const response = await fetch(`https://${host}/w/api.php?${query}`, {
      headers: { 'User-Agent': userAgent, Accept: 'application/json' }, signal: AbortSignal.timeout(9000), redirect: 'error',
    })
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status === 429) throw new WikimediaError('Wikimedia is rate-limiting requests. Try again in a moment.', 429)
      throw new WikimediaError(`Wikimedia returned HTTP ${response.status}. Try again in a moment.`, 502)
    }
    const data = await response.json() as T & { error?: { code?: string } }
    if (data.error?.code === 'missingtitle') throw new WikimediaError('This Wikipedia article could not be found.', 404)
    if (data.error) throw new WikimediaError('Wikimedia could not complete this lookup.', 502)
    return data
  } catch (error) {
    if (error instanceof WikimediaError) throw error
    throw new WikimediaError('Could not reach Wikimedia. Try again in a moment.', 502)
  }
}

const entityId = (value?: Value) => typeof value === 'object' && value.id && qidSchema.safeParse(value.id).success ? value.id : undefined
const textValue = (value?: Value) => typeof value === 'string' ? value : value?.text
const clean = (text: string) => text.replace(/\s+/g, ' ').trim()
const titleKey = (title: string) => clean(title.replaceAll('_', ' ')).normalize('NFC')
const statements = (entity: Entity, property: string) =>
  (entity.claims?.[property] ?? []).filter((item) => item.rank !== 'deprecated' && item.mainsnak.datavalue)
    .sort((a, b) => Number(b.rank === 'preferred') - Number(a.rank === 'preferred'))
const values = (entity: Entity, property: string) => statements(entity, property).flatMap((item) => item.mainsnak.datavalue!.value)

async function getEntities(ids: string[], props = 'labels|aliases|sitelinks|claims') {
  const out = new Map<string, Entity>()
  const unique = [...new Set(ids)]
  for (let start = 0; start < unique.length; start += 50) {
    const data = await request<{ entities?: Record<string, Entity>; redirects?: Array<{ from: string; to: string }> }>(WIKIDATA, {
      action: 'wbgetentities', ids: unique.slice(start, start + 50).join('|'), props,
      languages: 'en|ko', sitefilter: 'enwiki|kowiki', redirects: 'yes',
    })
    for (const [id, entity] of Object.entries(data.entities ?? {})) {
      if (entity.missing === undefined && entity.id) out.set(id, entity)
    }
    for (const { from, to } of data.redirects ?? []) {
      const entity = out.get(to)
      if (entity) out.set(from, entity)
    }
  }
  return out
}

async function getPageIds(language: WikiLanguage, titles: string[]) {
  const ids = new Map<string, string>()
  const unique = [...new Set(titles)].filter((title) => title && !title.includes('|'))
  for (let start = 0; start < unique.length; start += 50) {
    const batch = unique.slice(start, start + 50)
    const { query } = await request<WikiQuery>(wikiHost(language), {
      action: 'query', redirects: '1', titles: batch.join('|'), prop: 'pageprops', ppprop: 'wikibase_item',
    })
    const pages = new Map(query?.pages?.map((page) => [titleKey(page.title), page.pageprops?.wikibase_item]) ?? [])
    const redirects = new Map([...(query?.normalized ?? []), ...(query?.redirects ?? [])].map(({ from, to }) => [titleKey(from), titleKey(to)]))
    for (const title of batch) {
      let key = titleKey(title)
      for (let hop = 0; hop < 8 && redirects.has(key); hop++) key = redirects.get(key)!
      const id = pages.get(key)
      if (id && qidSchema.safeParse(id).success) ids.set(titleKey(title), id)
    }
  }
  return ids
}

export function parseWikipediaCast(html: string, language: WikiLanguage): ArticleCredit[] {
  const $ = cheerio.load(html)
  const heading = $('h2').filter((_, node) => /^(?:cast(?: and characters)?|characters|등장\s*인물|출연\s*진|출연)$/i.test(clean($(node).text()))).first()
  const wrapper = heading.parent('.mw-heading')
  const section = (wrapper.length ? wrapper : heading).nextUntil('.mw-heading2, h2')
  const cast: ArticleCredit[] = []
  let role: Role = 'Cast'

  section.each((_, node) => {
    const element = $(node)
    const subtitle = element.is('h3, h4') ? element : element.children('h3, h4').first()
    if (subtitle.length) {
      const text = clean(subtitle.text())
      if (/^(main|starring|주요\s*인물)$/i.test(text)) role = 'Lead'
      else if (/supporting|조연|주변\s*인물/i.test(text)) role = 'Supporting'
      else if (/guest|cameo|special appearance|특별\s*출연/i.test(text)) role = 'Cameo'
      else role = 'Cast'
    } else if (element.is('ul, ol, dl')) {
      element.children('li, dt').each((_, item) => {
        const row = $(item).clone()
        row.find('sup, .reference, ul, ol, dl').remove()
        const link = row.find('a[href^="/wiki/"]').first()
        const actorTitle = decodedWikiTitle((link.attr('href') ?? '').split(/[?#]/)[0])
        const actor = clean(link.text())
        if (!actorTitle || actorTitle.includes(':') || !actor) return
        const text = clean(row.text())
        if (!text.startsWith(actor)) return
        const rest = text.slice(actor.length).trim()
        const match = language === 'en' ? /^as\s+(.+?)(?:,\s|:\s|\s+[–—]\s|$)/i.exec(rest) : /^[:：]\s*(.+?)\s*역(?:\s|[.:(\-]|$)/.exec(rest)
        if (match) cast.push({ actorTitle, characterName: clean(match[1]).replace(/[:：]$/, '').trim().slice(0, 120), role })
      })
    }
  })
  return cast
}

async function getArticle(language: WikiLanguage, title: string): Promise<ArticleData> {
  const { parse } = await request<{ parse: { title: string; revid: number; text: string } }>(wikiHost(language), {
    action: 'parse', page: title, prop: 'text|revid', redirects: '1',
  })
  return { article: { language, title: parse.title, revision: parse.revid }, credits: parseWikipediaCast(parse.text, language) }
}

function entityName(entity?: Entity) {
  return clean(entity?.labels?.en?.value || entity?.labels?.ko?.value || '').slice(0, 160)
}

function entityAliases(entity: Entity | undefined, name: string) {
  const all = languages.flatMap((lang) => [
    entity?.labels?.[lang]?.value,
    entity?.sitelinks?.[`${lang}wiki`]?.title,
    ...(entity?.aliases?.[lang] ?? []).map((alias) => alias.value),
  ])
  return [...new Set(all.flatMap((item) => item ? [clean(item).slice(0, 160)] : []))].filter((value) => value && value !== name).slice(0, 30)
}

async function getCommonsPhotos(filenames: string[]) {
  const photos = new Map<string, NonNullable<WikimediaCast['photo']>>()
  const unique = [...new Set(filenames)].filter((name) => name && !name.includes('|'))
  for (let start = 0; start < unique.length; start += 40) {
    const { query } = await request<WikiQuery>(COMMONS, {
      action: 'query', titles: unique.slice(start, start + 40).map((name) => `File:${name}`).join('|'),
      prop: 'imageinfo', iiprop: 'url|mime|extmetadata', iiurlwidth: '250', iilimit: '1',
      iiextmetadatafilter: 'Artist|Attribution|LicenseShortName|LicenseUrl',
    })
    for (const page of query?.pages ?? []) {
      const image = page.imageinfo?.[0]
      if (!image || !/^(image\/(jpeg|png|gif|webp))$/.test(image.mime ?? '')) continue
      const url = commonsImageUrl(image.thumburl ?? '')?.href
      const meta = image.extmetadata ?? {}
      const license = meta.LicenseShortName?.value ?? ''
      if (!/^(?:CC BY(?:-SA)? \d(?:\.\d)?(?: [A-Z]{2})?|CC0(?: 1\.0)?|Public domain)$/i.test(license)) continue
      const credit = artworkCreditSchema.safeParse({
        fileUrl: image.descriptionurl,
        author: clean(cheerio.load(meta.Attribution?.value || meta.Artist?.value || '', {}, false).text()).slice(0, 350) || (/^CC BY/i.test(license) ? '' : 'See file page'),
        license, licenseUrl: meta.LicenseUrl?.value?.replace(/^http:/, 'https:') || null,
      })
      if (url && credit.success) photos.set(titleKey(page.title.replace(/^File:/, '')), { url, credit: credit.data })
    }
  }
  return photos
}

function releaseYear(entity: Entity, type: WikimediaPreview['type']) {
  for (const property of type === 'series' ? ['P580', 'P577'] : ['P577']) {
    const dates = values(entity, property).flatMap((value) => {
      const year = typeof value === 'object' ? Number(/^\+(\d{4})-/.exec(value.time ?? '')?.[1]) : NaN
      return year >= 1900 && year <= 2100 ? [year] : []
    })
    if (dates.length) return Math.min(...dates)
  }
  return null
}

export async function previewWikimedia(input: string): Promise<WikimediaPreview> {
  const parsed = parseWikimediaInput(input)
  const qid = 'qid' in parsed ? parsed.qid : (await getPageIds(parsed.language, [parsed.title])).get(titleKey(parsed.title))
  if (!qid) throw new WikimediaError('This Wikipedia article has no Wikidata item.', 404)
  const entity = (await getEntities([qid])).get(qid)
  if (!entity) throw new WikimediaError('This Wikidata item could not be found.', 404)
  const types = values(entity, 'P31').map(entityId)
  const type = types.some((id) => id && seriesTypes.has(id)) ? 'series' : types.some((id) => id && filmTypes.has(id)) ? 'movie' : null
  const name = entityName(entity)
  if (!type || !name) throw new WikimediaError('Choose a Wikidata item for a film or television series.')
  const warnings: string[] = []
  const castRows = statements(entity, 'P161')
  const actorIds = castRows.flatMap((row) => entityId(row.mainsnak.datavalue?.value) ?? []).slice(0, castLimit)
  const characterIds = castRows.slice(0, castLimit).flatMap((row) => (row.qualifiers?.P453 ?? []).flatMap((q) => entityId(q.datavalue?.value) ?? []))
  const [actors, articles] = await Promise.all([
    getEntities([...actorIds, ...characterIds]),
    Promise.all(languages.map(async (language) => {
      const title = entity.sitelinks?.[`${language}wiki`]?.title
      if (!title) return null
      try { return await getArticle(language, title) } catch {
        warnings.push(`${language === 'en' ? 'English' : 'Korean'} Wikipedia could not be read. Its cast details are omitted.`)
        return null
      }
    })),
  ])
  const credits = new Map<string, { characterName: string; role: Role }>()
  for (const row of castRows.slice(0, castLimit)) {
    const id = entityId(row.mainsnak.datavalue?.value)
    if (!id) continue
    const fields = ['P4633', 'P13187'].flatMap((p) => (row.qualifiers?.[p] ?? []).flatMap((q) => textValue(q.datavalue?.value) ?? []))
    if (!fields.length) for (const q of row.qualifiers?.P453 ?? []) {
      const character = entityId(q.datavalue?.value)
      const label = character && entityName(actors.get(character))
      if (label) fields.push(label)
    }
    const names = [credits.get(id)?.characterName, ...fields].filter(Boolean)
    credits.set(id, { characterName: [...new Set(names)].join(' / ').slice(0, 120), role: 'Cast' })
  }
  const validArticles = articles.filter((item): item is ArticleData => item !== null)
  for (const { article, credits: articleCredits } of validArticles) {
    const resolved = new Map<string, string>()
    for (const [id, actor] of actors) {
      const title = actor.sitelinks?.[`${article.language}wiki`]?.title
      if (title) resolved.set(titleKey(title), id)
    }
    const pending = articleCredits.filter(({ actorTitle }) => !resolved.has(titleKey(actorTitle))).slice(0, castLimit)
    if (pending.length) try {
      for (const [title, id] of await getPageIds(article.language, pending.map((credit) => credit.actorTitle))) resolved.set(title, id)
    } catch { warnings.push('Some Wikipedia cast links could not be matched to Wikidata.') }
    for (const credit of articleCredits) {
      const id = resolved.get(titleKey(credit.actorTitle))
      if (!id) continue
      const prior = credits.get(id)
      credits.set(id, {
        characterName: prior?.characterName || credit.characterName,
        role: prior && prior.role !== 'Cast' ? prior.role : credit.role,
      })
    }
  }
  const billing = { Lead: 0, Supporting: 1, Cast: 2, Cameo: 3 }
  const ranked = [...credits].sort((a, b) => billing[a[1].role] - billing[b[1].role]).slice(0, castLimit)
  const added = ranked.filter(([id]) => !actors.has(id)).map(([id]) => id)
  if (added.length) try {
    for (const [id, actor] of await getEntities(added)) actors.set(id, actor)
  } catch { warnings.push('Some additional actors could not be loaded from Wikidata.') }
  const filenames = new Map(ranked.flatMap(([id]) => {
    const actor = actors.get(id)
    const filename = actor && values(actor, 'P18').map(textValue).find(Boolean)
    return filename ? [[id, filename] as const] : []
  }))
  let photos = new Map<string, NonNullable<WikimediaCast['photo']>>()
  if (filenames.size) try { photos = await getCommonsPhotos([...filenames.values()]) }
  catch { warnings.push('Wikimedia Commons could not be reached. The preview omits profile photos.') }
  const cast = ranked.flatMap(([qid, credit], billingOrder) => {
    const actor = actors.get(qid)
    const name = entityName(actor).slice(0, 120).trimEnd()
    const photo = photos.get(titleKey(filenames.get(qid) ?? '')) ?? null
    if (!actor || !name || (!actorIds.includes(qid) && !values(actor, 'P31').some((value) => entityId(value) === 'Q5'))) return []
    return [{ qid: actor.id, name, aliases: entityAliases(actor, name), ...credit, billingOrder, photo }]
  })
  if (castRows.length > castLimit || credits.size > castLimit) warnings.push(`This preview includes up to ${castLimit} cast members.`)
  const episodeValue = values(entity, 'P1113')[0]
  const episodes = typeof episodeValue === 'object' ? Number(episodeValue.amount) : NaN
  return {
    source: 'wikimedia', qid: entity.id, name, aliases: entityAliases(entity, name), type,
    year: releaseYear(entity, type), episodesTotal: type === 'series' && Number.isSafeInteger(episodes) && episodes > 0 ? episodes : null,
    articles: validArticles.map(({ article }) => article), warnings: [...new Set(warnings)].slice(0, 6),
    cast: [...new Map(cast.map((person) => [person.qid, person])).values()],
  }
}
