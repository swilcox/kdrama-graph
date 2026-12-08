import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { localArtworkId, type ArtworkKind } from './artwork-source.js'
import type { ArtworkCredit, WikimediaArticle, WikimediaCast, WikimediaPreview } from './wikimedia-types.js'

export type TitleInput = {
  name: string
  type: 'series' | 'movie'
  year?: number | null
  status: 'watchlist' | 'watching' | 'completed' | 'paused' | 'dropped'
  episodesWatched?: number
  episodesTotal?: number | null
  rating?: number | null
  posterUrl?: string
  asianwikiUrl?: string
  notes?: string
  tags?: string[]
}

export type PersonInput = {
  name: string
  photoUrl?: string
  asianwikiUrl?: string
  notes?: string
  favorite?: boolean
}

const dbPath = process.env.DB_PATH || resolve('data/scene-map.db')
mkdirSync(dirname(dbPath), { recursive: true })
export const db = new DatabaseSync(dbPath)
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;')

db.exec(`
  CREATE TABLE IF NOT EXISTS images (
    id TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    data BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS titles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('series', 'movie')),
    year INTEGER,
    status TEXT NOT NULL CHECK(status IN ('watchlist', 'watching', 'completed', 'paused', 'dropped')),
    episodes_watched INTEGER NOT NULL DEFAULT 0,
    episodes_total INTEGER,
    rating REAL,
    poster_url TEXT NOT NULL DEFAULT '',
    asianwiki_url TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS people (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    photo_url TEXT NOT NULL DEFAULT '',
    asianwiki_url TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    favorite INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS credits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
    person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    character_name TEXT NOT NULL DEFAULT '',
    role TEXT NOT NULL DEFAULT 'Cast',
    billing_order INTEGER NOT NULL DEFAULT 9999,
    UNIQUE(title_id, person_id)
  );
  CREATE TABLE IF NOT EXISTS tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
  );
  CREATE TABLE IF NOT EXISTS title_tags (
    title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY(title_id, tag_id)
  );
  CREATE TABLE IF NOT EXISTS title_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
    target_title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
    episode INTEGER,
    note TEXT NOT NULL DEFAULT '',
    CHECK(source_title_id != target_title_id)
  );
  CREATE TABLE IF NOT EXISTS wikimedia_titles (
    title_id INTEGER PRIMARY KEY REFERENCES titles(id) ON DELETE CASCADE,
    qid TEXT NOT NULL UNIQUE,
    articles TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS wikimedia_people (
    person_id INTEGER PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
    qid TEXT NOT NULL UNIQUE
  );
  CREATE TABLE IF NOT EXISTS artwork_credits (
    url TEXT PRIMARY KEY,
    file_url TEXT NOT NULL,
    author TEXT NOT NULL,
    license TEXT NOT NULL,
    license_url TEXT
  );
`)

const creditColumns = db.prepare('PRAGMA table_info(credits)').all() as Array<{ name: string }>
if (!creditColumns.some((column) => column.name === 'billing_order')) {
  db.exec('ALTER TABLE credits ADD COLUMN billing_order INTEGER NOT NULL DEFAULT 9999')
  // Credit ids reflect insertion order for libraries created before billing order was stored.
  db.exec('UPDATE credits SET billing_order = id')
}

const personColumns = db.prepare('PRAGMA table_info(people)').all() as Array<{ name: string }>
if (!personColumns.some((column) => column.name === 'favorite')) {
  db.exec('ALTER TABLE people ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0')
}

const titleCount = db.prepare('SELECT COUNT(*) AS count FROM titles').get() as { count: number }
if (titleCount.count === 0) seed()

function seed() {
  const addTitle = db.prepare(`
    INSERT INTO titles (name, type, year, status, episodes_watched, episodes_total, rating, poster_url, asianwiki_url, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const addPerson = db.prepare('INSERT INTO people (name, photo_url, asianwiki_url) VALUES (?, ?, ?)')
  const addCredit = db.prepare('INSERT INTO credits (title_id, person_id, character_name, role, billing_order) VALUES (?, ?, ?, ?, ?)')

  db.exec('BEGIN')
  try {
    const crash = Number(addTitle.run('Crash Landing on You', 'series', 2019, 'completed', 16, 16, 9,
      'https://images.unsplash.com/photo-1534274988757-a28bf1a57c17?auto=format&fit=crop&w=600&q=85',
      'https://asianwiki.com/Crash_Landing_on_You', 'Warm, funny, and unusually strong supporting characters.').lastInsertRowid)
    const parasite = Number(addTitle.run('Parasite', 'movie', 2019, 'completed', 0, null, 9.5,
      'https://images.unsplash.com/photo-1534274867514-d5b47ef89ed7?auto=format&fit=crop&w=600&q=85',
      'https://asianwiki.com/Parasite_(Korean_Movie)', 'A razor-sharp rewatch. The production design does half the storytelling.').lastInsertRowid)
    const myMister = Number(addTitle.run('My Mister', 'series', 2018, 'watching', 7, 16, 8.5,
      'https://images.unsplash.com/photo-1535189043414-47a3c49a0bed?auto=format&fit=crop&w=600&q=85',
      'https://asianwiki.com/My_Mister', 'Quiet and heavy. Best watched one episode at a time.').lastInsertRowid)
    const queen = Number(addTitle.run('Queen of Tears', 'series', 2024, 'watchlist', 0, 16, null,
      'https://images.unsplash.com/photo-1546874177-9e664107314e?auto=format&fit=crop&w=600&q=85',
      'https://asianwiki.com/Queen_Of_Tears', '').lastInsertRowid)

    const hyunBin = Number(addPerson.run('Hyun Bin', 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&w=300&q=85', 'https://asianwiki.com/Hyun-Bin').lastInsertRowid)
    const sonYeJin = Number(addPerson.run('Son Ye-Jin', 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?auto=format&fit=crop&w=300&q=85', 'https://asianwiki.com/Son_Ye-Jin').lastInsertRowid)
    const songKangHo = Number(addPerson.run('Song Kang-Ho', 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?auto=format&fit=crop&w=300&q=85', 'https://asianwiki.com/Song_Kang-Ho').lastInsertRowid)
    const leeSunKyun = Number(addPerson.run('Lee Sun-Kyun', 'https://images.unsplash.com/photo-1506794778202-cad84cf45f1d?auto=format&fit=crop&w=300&q=85', 'https://asianwiki.com/Lee_Sun-Kyun').lastInsertRowid)
    const iu = Number(addPerson.run('IU', 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=300&q=85', 'https://asianwiki.com/IU').lastInsertRowid)
    const kimSooHyun = Number(addPerson.run('Kim Soo-Hyun', 'https://images.unsplash.com/photo-1501196354995-cbb51c65aaea?auto=format&fit=crop&w=300&q=85', 'https://asianwiki.com/Kim_Soo-Hyun').lastInsertRowid)

    addCredit.run(crash, hyunBin, 'Ri Jeong-Hyeok', 'Lead', 0)
    addCredit.run(crash, sonYeJin, 'Yoon Se-Ri', 'Lead', 1)
    addCredit.run(parasite, songKangHo, 'Kim Ki-Taek', 'Lead', 0)
    addCredit.run(parasite, leeSunKyun, 'Park Dong-Ik', 'Supporting', 1)
    addCredit.run(myMister, leeSunKyun, 'Park Dong-Hoon', 'Lead', 0)
    addCredit.run(myMister, iu, 'Lee Ji-An', 'Lead', 1)
    addCredit.run(queen, kimSooHyun, 'Baek Hyun-Woo', 'Lead', 0)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

const titleSelect = `
  SELECT t.*, COUNT(c.id) AS cast_count, w.qid AS wikidata_id, w.articles
  FROM titles t LEFT JOIN credits c ON c.title_id = t.id
  LEFT JOIN wikimedia_titles w ON w.title_id = t.id
  GROUP BY t.id ORDER BY t.updated_at DESC, t.name
`

export function getSnapshot() {
  const tags = db.prepare('SELECT name FROM tags ORDER BY name COLLATE NOCASE').all() as Array<{ name: string }>
  const tagsByTitle = new Map<number, string[]>()
  const titleTagRows = db.prepare(`
    SELECT tt.title_id, tags.name FROM title_tags tt JOIN tags ON tags.id = tt.tag_id
    ORDER BY tags.name COLLATE NOCASE
  `).all() as Array<{ title_id: number; name: string }>
  titleTagRows.forEach((row) => {
    const titleTags = tagsByTitle.get(row.title_id)
    if (titleTags) titleTags.push(row.name)
    else tagsByTitle.set(row.title_id, [row.name])
  })
  const titles = db.prepare(titleSelect).all().map((row: any) => ({ ...mapTitle(row), tags: tagsByTitle.get(row.id) || [] }))
  const people = db.prepare(`
    SELECT p.*, COUNT(c.id) AS title_count, w.qid AS wikidata_id, a.file_url, a.author, a.license, a.license_url
    FROM people p LEFT JOIN credits c ON c.person_id = p.id
    LEFT JOIN wikimedia_people w ON w.person_id = p.id
    LEFT JOIN artwork_credits a ON a.url = p.photo_url
    GROUP BY p.id ORDER BY p.name
  `).all().map(mapPerson)
  const credits = db.prepare(`
    SELECT c.id, c.title_id, c.person_id, c.character_name, c.role, c.billing_order,
           t.name AS title_name, p.name AS person_name
    FROM credits c JOIN titles t ON t.id = c.title_id JOIN people p ON p.id = c.person_id
    ORDER BY c.title_id,
      CASE c.role WHEN 'Lead' THEN 0 WHEN 'Supporting' THEN 1 WHEN 'Cast' THEN 2 WHEN 'Cameo' THEN 3 ELSE 4 END,
      c.billing_order, p.name
  `).all().map((row: any) => ({
    id: row.id, titleId: row.title_id, personId: row.person_id,
    characterName: row.character_name, role: row.role, billingOrder: row.billing_order,
    titleName: row.title_name, personName: row.person_name,
  }))
  const titleLinks = db.prepare(`
    SELECT l.*, source.name AS source_title_name, target.name AS target_title_name
    FROM title_links l
    JOIN titles source ON source.id = l.source_title_id
    JOIN titles target ON target.id = l.target_title_id
    ORDER BY l.id
  `).all().map((row: any) => ({
    id: row.id, sourceTitleId: row.source_title_id, targetTitleId: row.target_title_id,
    sourceTitleName: row.source_title_name, targetTitleName: row.target_title_name,
    episode: row.episode, note: row.note,
  }))
  return { titles, people, credits, tags: tags.map((tag) => tag.name), titleLinks }
}

export function createTitle(input: TitleInput) {
  const result = db.prepare(`
    INSERT INTO titles (name, type, year, status, episodes_watched, episodes_total, rating, poster_url, asianwiki_url, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(input.name, input.type, input.year ?? null, input.status, input.episodesWatched ?? 0,
    input.episodesTotal ?? null, input.rating ?? null, input.posterUrl ?? '', input.asianwikiUrl ?? '', input.notes ?? '')
  const id = Number(result.lastInsertRowid)
  setTitleTags(id, input.tags || [])
  return id
}

export function updateTitle(id: number, input: TitleInput) {
  db.prepare(`
    UPDATE titles SET name=?, type=?, year=?, status=?, episodes_watched=?, episodes_total=?, rating=?,
      poster_url=?, asianwiki_url=?, notes=?, updated_at=CURRENT_TIMESTAMP WHERE id=?
  `).run(input.name, input.type, input.year ?? null, input.status, input.episodesWatched ?? 0,
    input.episodesTotal ?? null, input.rating ?? null, input.posterUrl ?? '', input.asianwikiUrl ?? '', input.notes ?? '', id)
  setTitleTags(id, input.tags || [])
}

export function deleteTitle(id: number) {
  db.prepare('DELETE FROM titles WHERE id = ?').run(id)
}

export function createPerson(input: PersonInput) {
  const result = db.prepare('INSERT INTO people (name, photo_url, asianwiki_url, notes, favorite) VALUES (?, ?, ?, ?, ?)')
    .run(input.name, input.photoUrl ?? '', input.asianwikiUrl ?? '', input.notes ?? '', input.favorite ? 1 : 0)
  return Number(result.lastInsertRowid)
}

export function updatePerson(id: number, input: PersonInput) {
  db.prepare('UPDATE people SET name=?, photo_url=?, asianwiki_url=?, notes=?, favorite=? WHERE id=?')
    .run(input.name, input.photoUrl ?? '', input.asianwikiUrl ?? '', input.notes ?? '', input.favorite ? 1 : 0, id)
}

function setTitleTags(titleId: number, inputTags: string[]) {
  const tags = [...new Set(inputTags.map(normalizeTag).filter(Boolean))]
  db.prepare('DELETE FROM title_tags WHERE title_id = ?').run(titleId)
  const addTag = db.prepare('INSERT INTO tags (name) VALUES (?) ON CONFLICT(name) DO NOTHING')
  const findTag = db.prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE')
  const linkTag = db.prepare('INSERT OR IGNORE INTO title_tags (title_id, tag_id) VALUES (?, ?)')
  tags.forEach((tag) => {
    addTag.run(tag)
    const row = findTag.get(tag) as { id: number }
    linkTag.run(titleId, row.id)
  })
  db.exec('DELETE FROM tags WHERE NOT EXISTS (SELECT 1 FROM title_tags WHERE title_tags.tag_id = tags.id)')
}

export function createTitleLink(sourceTitleId: number, targetTitleId: number, episode: number | null, note: string) {
  if (sourceTitleId === targetTitleId) throw new Error('A title cannot reference itself')
  const result = db.prepare(`
    INSERT INTO title_links (source_title_id, target_title_id, episode, note) VALUES (?, ?, ?, ?)
  `).run(sourceTitleId, targetTitleId, episode, note)
  return Number(result.lastInsertRowid)
}

export function deleteTitleLink(id: number) {
  db.prepare('DELETE FROM title_links WHERE id = ?').run(id)
}

export function setCredit(titleId: number, personId: number, characterName: string, role: string, billingOrder = 9999) {
  db.prepare(`
    INSERT INTO credits (title_id, person_id, character_name, role, billing_order) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(title_id, person_id) DO UPDATE SET character_name=excluded.character_name,
      role=excluded.role, billing_order=excluded.billing_order
  `).run(titleId, personId, characterName, role, billingOrder)
}

export function deleteCredit(id: number) {
  db.prepare('DELETE FROM credits WHERE id = ?').run(id)
}

export function databaseHealth() {
  const result = db.prepare('SELECT 1 AS ok').get() as { ok: number }
  return result.ok === 1
}

export function closeDatabase() {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  db.close()
}

export function storeImage(data: Buffer, contentType: string) {
  const id = createHash('sha256').update(data).digest('hex')
  db.prepare('INSERT OR IGNORE INTO images (id, content_type, data) VALUES (?, ?, ?)').run(id, contentType, data)
  return `/api/images/${id}`
}

export function getImage(id: string) {
  return db.prepare('SELECT content_type, data FROM images WHERE id = ?').get(id) as { content_type: string; data: Uint8Array } | undefined
}

export function hasStoredArtwork(url: string) {
  const id = localArtworkId(url)
  return !!id && !!db.prepare('SELECT 1 FROM images WHERE id = ?').get(id)
}

export function getArtworkUrl(kind: ArtworkKind, id: number) {
  const sql = kind === 'title' ? 'SELECT poster_url AS url FROM titles WHERE id = ?' : 'SELECT photo_url AS url FROM people WHERE id = ?'
  return (db.prepare(sql).get(id) as { url: string } | undefined)?.url
}

export function attachArtwork(kind: ArtworkKind, id: number, expectedUrl: string, url: string) {
  const sql = kind === 'title'
    ? 'UPDATE titles SET poster_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND poster_url = ?'
    : 'UPDATE people SET photo_url = ? WHERE id = ? AND photo_url = ?'
  return db.prepare(sql).run(url, id, expectedUrl).changes === 1
}

export function hasArtworkCredit(url: string) {
  return !!db.prepare('SELECT 1 FROM artwork_credits WHERE url = ?').get(url)
}

export function copyArtworkCredit(source: string, target: string) {
  db.prepare(`INSERT OR IGNORE INTO artwork_credits (url, file_url, author, license, license_url)
    SELECT ?, file_url, author, license, license_url FROM artwork_credits WHERE url = ?`).run(target, source)
}

function storeArtworkCredit(url: string, credit: ArtworkCredit) {
  db.prepare('INSERT OR IGNORE INTO artwork_credits (url, file_url, author, license, license_url) VALUES (?, ?, ?, ?, ?)')
    .run(url, credit.fileUrl, credit.author, credit.license, credit.licenseUrl)
}

type IdRow = { id: number }
const matchingNames = (name: string, aliases: string[]) => [...new Set([name, ...aliases].map((name) => name.toLowerCase()))]
const placeholders = (values: string[]) => values.map(() => '?').join(', ')

function matchWikimediaTitle(preview: WikimediaPreview) {
  const known = db.prepare('SELECT title_id AS id FROM wikimedia_titles WHERE qid = ?').get(preview.qid) as IdRow | undefined
  if (known || preview.year === null) return known
  const names = matchingNames(preview.name, preview.aliases)
  const matches = db.prepare(`SELECT t.id FROM titles t LEFT JOIN wikimedia_titles w ON w.title_id = t.id
    WHERE w.title_id IS NULL AND t.type = ? AND (t.year = ? OR t.year IS NULL)
      AND lower(t.name) IN (${placeholders(names)}) LIMIT 2`).all(preview.type, preview.year, ...names) as IdRow[]
  return matches.length === 1 ? matches[0] : undefined
}

function matchWikimediaPerson(member: WikimediaCast, nameOwners: Map<string, Set<string>>) {
  const known = db.prepare('SELECT person_id AS id FROM wikimedia_people WHERE qid = ?').get(member.qid) as IdRow | undefined
  if (known) return known
  const names = matchingNames(member.name, member.aliases).filter((name) => nameOwners.get(name)?.size === 1)
  if (!names.length) return undefined
  const matches = db.prepare(`SELECT p.id, w.qid FROM people p LEFT JOIN wikimedia_people w ON w.person_id = p.id
    WHERE lower(p.name) IN (${placeholders(names)}) LIMIT 2`).all(...names) as Array<IdRow & { qid: string | null }>
  if (matches.length !== 1) return undefined
  return matches[0].qid ? undefined : matches[0]
}

function createWikimediaPerson(member: WikimediaCast) {
  const inUse = db.prepare('SELECT 1 FROM people WHERE name = ? COLLATE NOCASE')
  let name = member.name
  for (let suffix = 1; inUse.get(name); suffix++) {
    const tag = suffix === 1 ? member.qid : `${member.qid}, ${suffix}`
    name = `${member.name.slice(0, 120 - tag.length - 3)} (${tag})`
  }
  return createPerson({ name, photoUrl: member.photo?.url })
}

export function importWikimedia(preview: WikimediaPreview, status: TitleInput['status'], castLimit: number) {
  db.exec('BEGIN')
  try {
    const matchedTitle = matchWikimediaTitle(preview)
    const titleId = matchedTitle?.id ?? createTitle({ ...preview, status })
    if (matchedTitle) {
      db.prepare(`UPDATE titles SET year=COALESCE(year, ?), episodes_total=COALESCE(episodes_total, ?),
        updated_at=CURRENT_TIMESTAMP WHERE id=?`).run(preview.year, preview.episodesTotal, titleId)
    }
    const previous = db.prepare('SELECT articles FROM wikimedia_titles WHERE title_id = ?').get(titleId) as { articles: string } | undefined
    const articles = new Map<string, WikimediaArticle>()
    for (const article of [...(previous ? JSON.parse(previous.articles) as WikimediaArticle[] : []), ...preview.articles]) {
      const known = articles.get(article.language)
      if (!known || known.revision <= article.revision) articles.set(article.language, article)
    }
    db.prepare(`INSERT INTO wikimedia_titles (title_id, qid, articles) VALUES (?, ?, ?)
      ON CONFLICT(title_id) DO UPDATE SET articles=excluded.articles`).run(titleId, preview.qid, JSON.stringify([...articles.values()]))

    const nameOwners = new Map<string, Set<string>>()
    for (const member of preview.cast) for (const name of matchingNames(member.name, member.aliases)) {
      const owners = nameOwners.get(name) ?? new Set<string>()
      owners.add(member.qid)
      nameOwners.set(name, owners)
    }
    let peopleCreated = 0
    let creditsCreated = 0
    const linkPerson = db.prepare('INSERT OR IGNORE INTO wikimedia_people (person_id, qid) VALUES (?, ?)')
    const linkCredit = db.prepare(`INSERT INTO credits (title_id, person_id, character_name, role, billing_order)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(title_id, person_id) DO NOTHING`)
    const fillCharacter = db.prepare("UPDATE credits SET character_name=? WHERE title_id=? AND person_id=? AND character_name=''")
    for (const member of preview.cast.slice(0, castLimit)) {
      const matchedPerson = matchWikimediaPerson(member, nameOwners)
      const personId = matchedPerson?.id ?? createWikimediaPerson(member)
      if (!matchedPerson) peopleCreated++
      linkPerson.run(personId, member.qid)
      if (member.photo) {
        if (matchedPerson) attachArtwork('person', personId, '', member.photo.url)
        if (getArtworkUrl('person', personId) === member.photo.url) storeArtworkCredit(member.photo.url, member.photo.credit)
      }
      const inserted = linkCredit.run(titleId, personId, member.characterName, member.role, member.billingOrder)
      if (inserted.changes) creditsCreated++
      else if (member.characterName) fillCharacter.run(member.characterName, titleId, personId)
    }
    db.exec('COMMIT')
    return { titleId, created: !matchedTitle, peopleCreated, creditsCreated }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function importAsianWiki(preview: {
  sourceUrl: string
  name: string
  type: 'series' | 'movie'
  year: number | null
  episodesTotal: number | null
  posterUrl: string
  cast: Array<{ name: string; asianwikiUrl: string; photoUrl: string; characterName: string; role: string; billingOrder: number }>
}, status: TitleInput['status'], castLimit: number) {
  db.exec('BEGIN')
  try {
    const existingTitle = db.prepare(`
      SELECT id, poster_url FROM titles WHERE asianwiki_url = ? OR (lower(name) = lower(?) AND year IS ?)
      ORDER BY asianwiki_url = ? DESC LIMIT 1
    `).get(preview.sourceUrl, preview.name, preview.year, preview.sourceUrl) as { id: number; poster_url: string } | undefined
    let titleId: number
    if (existingTitle) {
      titleId = existingTitle.id
      db.prepare(`UPDATE titles SET name=?, type=?, year=?, episodes_total=?, poster_url=?, asianwiki_url=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
        .run(preview.name, preview.type, preview.year, preview.episodesTotal, importedArtwork(existingTitle.poster_url, preview.posterUrl), preview.sourceUrl, titleId)
    } else {
      titleId = createTitle({
        name: preview.name, type: preview.type, year: preview.year, status,
        episodesWatched: 0, episodesTotal: preview.episodesTotal,
        posterUrl: preview.posterUrl, asianwikiUrl: preview.sourceUrl,
      })
    }

    let peopleCreated = 0
    let creditsCreated = 0
    for (const castMember of preview.cast.slice(0, castLimit)) {
      const existingPerson = db.prepare(`
        SELECT id, photo_url FROM people WHERE asianwiki_url = ? OR lower(name) = lower(?)
        ORDER BY asianwiki_url = ? DESC LIMIT 1
      `).get(castMember.asianwikiUrl, castMember.name, castMember.asianwikiUrl) as { id: number; photo_url: string } | undefined
      let personId: number
      if (!existingPerson) {
        personId = createPerson(castMember)
        peopleCreated++
      } else {
        personId = existingPerson.id
        db.prepare(`UPDATE people SET photo_url=?,
          asianwiki_url=CASE WHEN ? != '' THEN ? ELSE asianwiki_url END WHERE id=?`)
          .run(importedArtwork(existingPerson.photo_url, castMember.photoUrl), castMember.asianwikiUrl, castMember.asianwikiUrl, personId)
      }
      const prior = db.prepare('SELECT id FROM credits WHERE title_id=? AND person_id=?').get(titleId, personId)
      setCredit(titleId, personId, castMember.characterName, castMember.role, castMember.billingOrder)
      if (!prior) creditsCreated++
    }
    db.exec('COMMIT')
    return { titleId, created: !existingTitle, peopleCreated, creditsCreated }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function importedArtwork(current: string, incoming: string) {
  return !incoming || hasStoredArtwork(current) || /^data:image\//i.test(current) ? current : incoming
}

function mapTitle(row: any) {
  return {
    id: row.id, name: row.name, type: row.type, year: row.year, status: row.status,
    episodesWatched: row.episodes_watched, episodesTotal: row.episodes_total, rating: row.rating,
    posterUrl: row.poster_url, asianwikiUrl: row.asianwiki_url, notes: row.notes,
    castCount: row.cast_count, updatedAt: row.updated_at,
    wikidataId: row.wikidata_id ?? undefined,
    wikimediaArticles: row.articles ? JSON.parse(row.articles) as WikimediaArticle[] : undefined,
  }
}

function mapPerson(row: any) {
  return {
    id: row.id, name: row.name, photoUrl: row.photo_url, asianwikiUrl: row.asianwiki_url,
    notes: row.notes, favorite: Boolean(row.favorite), titleCount: row.title_count,
    wikidataId: row.wikidata_id ?? undefined,
    artworkCredit: row.file_url ? { fileUrl: row.file_url, author: row.author, license: row.license, licenseUrl: row.license_url } : undefined,
  }
}

const normalizeTag = (tag: string) => tag.trim().toLowerCase().replace(/\s+/g, '-')
