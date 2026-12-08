import assert from 'node:assert/strict'
import { once } from 'node:events'
import test from 'node:test'
import { parseWikimediaInput } from './wikimedia.js'
import type { WikimediaPreview } from './wikimedia-types.js'

process.env.DB_PATH = ':memory:'
process.env.NODE_ENV = 'test'
const { app } = await import('./index.js')
const db = await import('./db.js')

const item = (id: string) => ({ id })
const snak = (value: unknown) => ({ datavalue: { value } })
const claim = (value: unknown) => ({ mainsnak: snak(value) })
const photoUrl = 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/a0/Profile.png/250px-Profile.png'
const photoFile = 'https://commons.wikimedia.org/wiki/File:Profile.png'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')

test('accepts Wikimedia item IDs and English and Korean article links', () => {
  assert.deepEqual(parseWikimediaInput(' q10 '), { qid: 'Q10' })
  assert.deepEqual(parseWikimediaInput('https://www.wikidata.org/entity/Q15'), { qid: 'Q15' })
  assert.deepEqual(parseWikimediaInput('https://en.wikipedia.org/wiki/Example_Drama#Cast'), { language: 'en', title: 'Example Drama' })
  assert.deepEqual(parseWikimediaInput('https://ko.m.wikipedia.org/w/index.php?title=%EC%98%88%EC%A0%9C'), { language: 'ko', title: '예제' })
  assert.throws(() => parseWikimediaInput('https://en.wikipedia.org.example.net/wiki/Fake'), /Wikipedia article URL/)
  assert.throws(() => parseWikimediaInput('https://en.wikipedia.org/wiki/One%7CTwo'), /Wikipedia article URL/)
})

test('previews bilingual cast, preserves edits, and retains Commons credit when the photo is saved locally', async (t) => {
  const server = app.listen(0, '127.0.0.1')
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const localFetch = globalThis.fetch
  const post = (path: string, body: unknown) => localFetch(`http://127.0.0.1:${address.port}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const title = { name: 'Example Drama', type: 'series' as const, year: 2026, status: 'watching' as const, rating: 9, notes: 'My notes' }
  const portrait = db.storeImage(png, 'image/png')
  const titleId = db.createTitle({ ...title, posterUrl: portrait, episodesWatched: 2, asianwikiUrl: 'https://asianwiki.com/Example_Drama' })
  const legacyActor = db.createPerson({ name: 'Actor One', photoUrl: portrait, favorite: true, notes: 'My cast notes' })
  db.setCredit(titleId, legacyActor, 'My character name', 'Special guest', 8)

  const entities = {
    Q10: {
      id: 'Q10', labels: { en: { value: 'Example Drama' }, ko: { value: '예제' } },
      sitelinks: { enwiki: { title: 'Example Drama' }, kowiki: { title: '예제' } },
      claims: { P31: [claim(item('Q5398426'))], P580: [claim({ time: '+2026-02-01T00:00:00Z' })], P1113: [claim({ amount: '+8' })], P161: [claim(item('Q11'))] },
    },
    Q11: { id: 'Q11', labels: { en: { value: 'Actor One' } }, sitelinks: { enwiki: { title: 'Actor One' } } },
    Q12: { id: 'Q12', labels: { en: { value: 'Actor Two' } }, claims: { P31: [claim(item('Q5'))], P18: [claim('Profile.png')] } },
  }
  const english = '<div class="mw-heading mw-heading2"><h2>Cast and characters</h2></div><h3>Main</h3><ul><li><a href="/wiki/Actor_One">Actor One</a> as Detective Han: <ul><li>Related notes</li></ul></li></ul><h2>Production</h2><ul><li><a href="/wiki/Producer">Producer</a> as Producer</li></ul>'
  const korean = '<h2>등장 인물</h2><h3>특별 출연</h3><ul><li><a href="/wiki/두_배우">두 배우</a> : 김 형사 역</li></ul>'
  t.mock.method(globalThis, 'fetch', async (input: URL | string) => {
    const url = new URL(input)
    const params = url.searchParams
    if (url.href === photoUrl) return new Response(new Uint8Array(png))
    if (url.hostname === 'www.wikidata.org') {
      const ids = params.get('ids')?.split('|') ?? []
      return Response.json({ entities: Object.fromEntries(Object.entries(entities).filter(([id]) => ids.includes(id))) })
    }
    if (url.hostname === 'commons.wikimedia.org') {
      return Response.json({ query: { pages: [{ title: 'File:Profile.png', imageinfo: [{
        thumburl: photoUrl + '?tracking=1', descriptionurl: photoFile, mime: 'image/png',
        extmetadata: { Artist: { value: '<b>Photo Author</b>' }, LicenseShortName: { value: 'CC BY 4.0' }, LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0' } },
      }] }] } })
    }
    if (params.get('action') === 'parse') {
      return Response.json({ parse: url.hostname === 'en.wikipedia.org'
        ? { title: 'Example Drama', revid: 201, text: english }
        : { title: '예제', revid: 202, text: korean } })
    }
    if (url.hostname === 'ko.wikipedia.org' && params.get('titles') === '예제') {
      return Response.json({ query: { pages: [{ title: '예제', pageprops: { wikibase_item: 'Q10' } }] } })
    }
    if (url.hostname === 'ko.wikipedia.org' && params.get('titles') === '두 배우') {
      return Response.json({ query: { redirects: [{ from: '두 배우', to: '배우 두' }], pages: [{ title: '배우 두', pageprops: { wikibase_item: 'Q12' } }] } })
    }
    throw new Error(`Unexpected request ${url}`)
  })

  const before = db.getSnapshot()
  const response = await post('/api/import/wikimedia/preview', { input: 'https://ko.wikipedia.org/wiki/예제' })
  assert.equal(response.status, 200)
  const preview = await response.json() as WikimediaPreview
  assert.equal(preview.qid, 'Q10')
  assert.equal(preview.episodesTotal, 8)
  assert.deepEqual(preview.articles.map(({ revision }) => revision), [201, 202])
  assert.deepEqual(preview.cast.map(({ qid, characterName, role }) => [qid, characterName, role]), [
    ['Q11', 'Detective Han', 'Lead'], ['Q12', '김 형사', 'Cameo'],
  ])
  assert.equal(preview.cast[1].photo?.credit.author, 'Photo Author')
  assert.deepEqual(db.getSnapshot(), before)
  const add = (data: WikimediaPreview) => post('/api/import/wikimedia', { preview: data, status: 'completed', castLimit: 2 })
  const imported = await add(preview)
  assert.deepEqual(await imported.json(), { titleId, created: false, peopleCreated: 1, creditsCreated: 1 })
  let snapshot = db.getSnapshot()
  const record = snapshot.titles.find(({ id }) => id === titleId)
  assert.equal(record?.status, 'watching')
  assert.equal(record?.notes, title.notes)
  assert.equal(record?.episodesWatched, 2)
  assert.equal(record?.episodesTotal, 8)
  assert.equal(record?.posterUrl, portrait)
  assert.equal(record?.wikidataId, 'Q10')
  assert.equal(record?.asianwikiUrl, 'https://asianwiki.com/Example_Drama')
  assert.equal(snapshot.people.find(({ id }) => id === legacyActor)?.favorite, true)
  assert.equal(snapshot.credits.find(({ personId, titleId: id }) => personId === legacyActor && id === titleId)?.characterName, 'My character name')
  const newActor = snapshot.people.find(({ wikidataId }) => wikidataId === 'Q12')!
  assert.equal(newActor.photoUrl, photoUrl)
  const saved = await post('/api/artwork/save', { kind: 'person', id: newActor.id, expectedUrl: photoUrl })
  assert.equal(saved.status, 200)
  snapshot = db.getSnapshot()
  const localPhoto = snapshot.people.find(({ id }) => id === newActor.id)
  assert.match(localPhoto?.photoUrl ?? '', /^\/api\/images\//)
  assert.equal(localPhoto?.artworkCredit?.fileUrl, photoFile)
  db.updatePerson(newActor.id, { name: 'My actor name', photoUrl: localPhoto?.photoUrl })
  const repeated = await add({ ...preview, articles: [preview.articles[0]] })
  assert.deepEqual(await repeated.json(), { titleId, created: false, peopleCreated: 0, creditsCreated: 0 })
  snapshot = db.getSnapshot()
  assert.equal(snapshot.people.find(({ id }) => id === newActor.id)?.name, 'My actor name')
  assert.equal(snapshot.people.find(({ id }) => id === newActor.id)?.photoUrl, localPhoto?.photoUrl)
  assert.deepEqual(snapshot.titles.find(({ id }) => id === titleId)?.wikimediaArticles, preview.articles)
})

test('keeps different Wikidata actors with the same name distinct', () => {
  const unnamed = { name: 'Shared Actor', aliases: [], characterName: '', role: 'Cast' as const, billingOrder: 0, photo: null }
  const first: WikimediaPreview = { source: 'wikimedia', qid: 'Q31', name: 'First Movie', aliases: [], type: 'movie', year: 2022, episodesTotal: null, articles: [], warnings: [], cast: [{ ...unnamed, qid: 'Q30' }] }
  db.importWikimedia(first, 'watchlist', 1)
  db.importWikimedia({ ...first, qid: 'Q32', name: 'Second Movie', cast: [{ ...unnamed, qid: 'Q40' }] }, 'watchlist', 1)
  const people = db.getSnapshot().people
  assert.equal(people.find(({ wikidataId }) => wikidataId === 'Q30')?.name, 'Shared Actor')
  assert.equal(people.find(({ wikidataId }) => wikidataId === 'Q40')?.name, 'Shared Actor (Q40)')
})
