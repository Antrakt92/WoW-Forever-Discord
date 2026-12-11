import assert from 'node:assert/strict'
import test from 'node:test'
import worker, { NewsStore, parseSource, refresh, renderFeed, translateArticle } from './worker.mjs'

const old = 'Tue, 01 Dec 2026 22:03:48 GMT'
const fresh = 'Wed, 02 Dec 2026 06:35:00 GMT'
const cutoff = '2026-12-01T22:03:49Z'
const now = Date.parse('2026-12-02T06:40:00Z')
const item = (id, title, date) => '<item><title>' + title + '</title><link>https://www.wowhead.com/news=' +
  id + '/story</link><pubDate>' + date + '</pubDate><content:encoded><![CDATA[</item><item>]]></content:encoded></item>'
const xml = (...items) => '<?xml version="1.0"?><rss version="2.0"><channel>' + items.join('') + '</channel></rss>'
const store = () => ({
  values: new Map(),
  async get(key) { return structuredClone(this.values.get(key)) },
  async put(key, value) { this.values.set(key, structuredClone(value)) },
})

test('parses both escaped titles and CDATA, ignores fake nested entries and keeps original links', () => {
  const entries = parseSource(xml(item(2, '<![CDATA[Alpha & Beta]]>', fresh), item(1, 'Raid &amp; PvP &#x2014; new', old),
    item(2, '<![CDATA[Alpha & Beta]]>', fresh)))
  assert.deepEqual(entries.map(row => [row.id, row.title]), [['1', 'Raid & PvP — new'], ['2', 'Alpha & Beta']])
  assert.equal(entries[1].link, 'https://www.wowhead.com/news=2/story')
  assert.throws(() => parseSource(xml(item(3, 'News', 'wrong'))), /Invalid Wowhead RSS item/)
})

test('rejects concatenated RSS documents and RSS roots with more than one channel', () => {
  const first = item(1, 'First story', fresh)
  const second = item(2, 'Second story', fresh)
  assert.throws(() => parseSource(xml(first) + xml(second)), /Invalid Wowhead RSS structure/)
  assert.throws(() => parseSource(`<rss><channel>${first}</channel><channel>${second}</channel></rss>`),
    /Invalid Wowhead RSS structure/)
  assert.deepEqual(parseSource(`<!-- Comment -->${xml(first)}<!-- End of feed -->`).map(row => row.id), ['1'])
})

test('starts after the last Discord article and translates each new source ID once', async () => {
  const storage = store()
  let calls = 0
  const ai = { run: async (_model, input) => {
    calls++
    assert.equal(JSON.parse(input.messages[1].content), 'Season news')
    return { response: 'Новости сезона' }
  } }
  const transport = async () => new Response(xml(item(1, 'Previously posted', old), item(2, 'Season news', fresh)))
  assert.deepEqual(await refresh(storage, ai, cutoff, transport, now), { found: 1, translated: 1, pending: 0 })
  assert.deepEqual(await refresh(storage, ai, cutoff, transport, now + 300000), { found: 0, translated: 0, pending: 0 })
  assert.equal(calls, 1)
  const saved = await storage.get('news')
  assert.equal(saved.sourceCount, 2)
  assert.equal(saved.published[0].date, Date.parse(fresh))
  assert.match(renderFeed(saved.published, 'https://feed.example/rss.xml', now), /<title>Новости сезона<\/title>/)
})

test('uses Wowhead context and article artwork for news cards without replaying older entries', async () => {
  const storage = store()
  const prior = { id: '1', date: Date.parse(fresh), title: 'Старая новость WoW', link: 'https://www.wowhead.com/news=1/story' }
  await storage.put('news', { queue: [], published: [prior], attempts: 0 })
  const image = 'https://wow.zamimg.com/uploads/blog/images/56325-weekly-lockouts.jpg'
  const media = '<media:content type="image/jpeg" url="' + image + '" medium="image"/>'
  const story = (id, title, extra) => item(id, title, fresh).replace(/<\/item>$/, extra + '</item>')
  const transport = async () => new Response(xml(
    story(1, 'Previously sent', media),
    story(2, 'Reputation-Gated Bosses Confirmed', '<description>Boss access requires reputation.&lt;br&gt;' +
      '&lt;em&gt;&lt;a href="https://www.wowhead.com/news=2"&gt;Continue reading »&lt;/a&gt;&lt;/em&gt;</description>' + media),
  ))
  let calls = 0
  const ai = { run: async (_model, input) => {
    calls++
    assert.deepEqual(JSON.parse(input.messages[1].content), {
      headline: 'Reputation-Gated Bosses Confirmed', context: 'Boss access requires reputation.',
    })
    assert.match(input.messages[0].content, /для доступа к боссам нужна репутация/)
    return { response: 'Blizzard подтвердила требования к репутации\nДля доступа к боссам понадобится репутация.' }
  } }
  await refresh(storage, ai, cutoff, transport, now)
  await refresh(storage, ai, cutoff, transport, now)
  const { published } = await storage.get('news')
  assert.equal(calls, 1)
  assert.deepEqual(published[1], { ...prior, image })
  const rss = renderFeed(published, 'https://feed.example/rss.xml', now)
  assert.match(rss, /<description>Для доступа к боссам понадобится репутация\.<\/description>/)
  assert.ok(rss.includes('<media:content url="' + image + '" medium="image"/>'))
  assert.ok(rss.includes('<media:thumbnail url="' + image + '"/>'))
  assert.ok(rss.includes('<guid isPermaLink="false">wowhead-forever-1</guid>'))
})

test('ignores off-site or nested image URLs and unsafe translated descriptions', async () => {
  const extra = '<description>Boss access requires reputation.</description>' +
    '<media:content url="https://wow.zamimg.com.evil.example/uploads/blog/images/fake.jpg"/>' +
    '<other><media:thumbnail url="https://wow.zamimg.com/uploads/blog/images/fake.jpg"/></other>'
  const source = xml(item(2, 'Raid news', fresh).replace(/<\/item>$/, extra + '</item>'))
  const storage = store()
  const ai = { run: async () => ({ response: 'Новости рейдов\nЧитайте подробности: https://bad.example' }) }
  await refresh(storage, ai, cutoff, async () => new Response(source), now)
  const { published } = await storage.get('news')
  assert.equal(published[0].title, 'Новости рейдов')
  assert.equal(published[0].image, undefined)
  assert.equal(published[0].description, undefined)
})

test('reads item artwork with nested Media RSS metadata and falls back to image enclosures', () => {
  const image = 'https://wow.zamimg.com/uploads/blog/images/56354-hunter-hotfix.jpg'
  const story = (id, markup) => item(id, 'Raid news', fresh).replace(/<\/item>$/, markup + '</item>')
  const records = parseSource(xml(
    story(1, '<media:thumbnail url="https://wow.zamimg.com/uploads/blog/images/56354-square.jpg"/>' +
      `<media:content url="${image}" medium="image"><media:title>Banner</media:title></media:content>`),
    story(2, `<enclosure url="${image}" type="image/jpeg" length="123"/>`),
    story(3, `<enclosure url="${image}" type="video/mp4" length="123"/>`),
  ))
  assert.deepEqual(records.map(row => row.image), [image, image, undefined])
})

test('repairs the recorded Shaper’s Terrace headline and preserves the location’s Russian cases', async () => {
  const result = await translateArticle({ run: async (_model, input) => {
    assert.match(input.messages[0].content, /Shaper’s Terrace = Терраса Создателя/)
    return { response: 'Новый подземелье: Терраса Формирователей\nТерраса Формирователей доступна игрокам 57–60-го уровня.\n' +
      '- Вход на Террасу Формирователей находится в кратере Ун\'Горо.' }
  } }, { title: 'Discover the Shapers’ Terrace: New Dungeon in WoW: Forever',
    body: 'The Shaper’s Terrace is a new dungeon for levels 57–60.' })
  assert.equal(result.title, 'Новое подземелье: Терраса Создателя')
  assert.match(result.description, /^Терраса Создателя доступна/)
  assert.match(result.highlights[0], /Вход на Террасу Создателя/)
})

test('backs up failed translations and retries them even while upstream is down', async () => {
  const storage = store()
  const upstream = async () => new Response(xml(item(2, 'Season news', fresh)))
  const fail = { run: async () => ({ response: 'Untranslated English' }) }
  const success = { run: async () => ({ response: 'Новости нового сезона' }) }
  assert.deepEqual(await refresh(storage, fail, cutoff, upstream, now, () => 0), { found: 1, translated: 0, pending: 1 })
  assert.deepEqual(await refresh(storage, success, cutoff, async () => new Response(null, { status: 503 }), now + 300000),
    { found: 0, translated: 1, pending: 0 })
  assert.equal((await storage.get('news')).sourceCheckedAt, now)
  await assert.rejects(translateArticle({ run: async () => ({ response: 'Смотрите [рейды](https://bad.example)' }) },
    { title: 'Raids' }), /Invalid/)
})

test('cannot trigger translation from a public request', async () => {
  const requests = []
  const env = { NEWS: { idFromName: name => name, get: () => ({ fetch: (...args) => {
    requests.push(args)
    return new Response('OK')
  } }) } }
  for (const [url, method, status] of [
    ['/refresh', 'POST', 404],
    ['/rss.xml', 'POST', 405],
    ['/rss.xml?refresh=true', 'GET', 200],
    ['/rss.xml', 'HEAD', 200],
  ]) {
    assert.equal((await worker.fetch(new Request('https://feed.example' + url, { method }), env)).status, status)
  }
  assert.deepEqual(requests, [
    ['https://feed.example/rss.xml', { method: 'GET' }],
    ['https://feed.example/rss.xml', { method: 'HEAD' }],
  ])
})


test('a malformed or future source entry does not block the valid news in the same RSS', async () => {
  const storage = store()
  const transport = async () => new Response(xml(
    item(1, 'Valid raid headline', fresh),
    item(2, 'Malformed article', 'invalid'),
    item(3, 'Premature article', 'Wed, 02 Dec 2026 10:00:00 GMT'),
  ))
  const ai = { run: async (_model, input) => {
    assert.equal(JSON.parse(input.messages[1].content), 'Valid raid headline')
    return { response: 'Свежие новости про рейд' }
  } }
  assert.deepEqual(await refresh(storage, ai, cutoff, transport, now), { found: 1, translated: 1, pending: 0 })
  assert.equal((await storage.get('news')).sourceCount, 1)
})

test('an upstream window larger than the Discord output window is still ingested', () => {
  const larger = xml(...Array.from({ length: 41 }, (_, index) => item(index + 1, 'Real headline', fresh)))
  assert.equal(parseSource(larger).length, 41)
})

test('a full translation queue drains and admits the deferred source item on the next check', async () => {
  const storage = store()
  await storage.put('news', {
    queue: Array.from({ length: 80 }, (_, index) => ({ id: String(index + 1), title: 'Pending headline', date: Date.parse(fresh) })),
    published: [],
    attempts: 0,
  })
  const transport = async () => new Response(xml(item(100, 'New headline', fresh)))
  const ai = { run: async () => ({ response: 'Обновление на русском языке' }) }
  const first = await refresh(storage, ai, cutoff, transport, now)
  assert.equal(first.translated, 5)
  assert.equal(first.pending, 75)
  const next = await refresh(storage, ai, cutoff, transport, now + 300000)
  assert.equal(next.found, 1)
  assert.ok((await storage.get('news')).queue.some(entry => entry.id === '100'))
})

test('translation failures are spaced out and a new article can be translated while one waits', async () => {
  const storage = store()
  const ai = { run: async (_model, input) => ({
    response: JSON.parse(input.messages[1].content) === 'Difficult headline' ? 'Untranslated' : 'Свежая новость по игре',
  }) }
  const failed = item(1, 'Difficult headline', fresh)
  await refresh(storage, ai, cutoff, async () => new Response(xml(failed)), now)
  const second = await refresh(storage, ai, cutoff, async () => new Response(xml(failed, item(2, 'Another headline', fresh))), now + 1000)
  assert.equal(second.translated, 1)
  const saved = await storage.get('news')
  assert.equal(saved.attempts, 2)
  assert.equal(saved.queue[0].id, '1')
  assert.equal(saved.published[0].id, '2')
})

test('a stale outage is reported to BotGG, while a recent finished translation is still delivered', async () => {
  const storage = store()
  const storeObject = new NewsStore({ storage }, {})
  const get = method => storeObject.fetch(new Request('https://feed.example/rss.xml', { method }))
  const stale = Date.now() - 31 * 60 * 1000
  assert.equal((await get('GET')).status, 503)
  const published = [{ id: '1', title: 'Русские новости', link: 'https://www.wowhead.com/news=1/story', date: stale }]
  await storage.put('news', { sourceCheckedAt: stale, published })
  const bad = await get('GET')
  assert.equal(bad.status, 503)
  assert.equal(bad.headers.get('cache-control'), 'no-store')
  assert.equal(bad.headers.get('x-feed-source-checked'), new Date(stale).toISOString())
  await storage.put('news', { sourceCheckedAt: stale, translatedAt: Date.now(), published })
  const ready = await get('GET')
  assert.equal(ready.status, 200)
  assert.match(await ready.text(), /wowhead-forever-1/)
  assert.equal(await (await get('HEAD')).text(), '')
})


test('a corrected source title can recover immediately and does not create a duplicate', async () => {
  const storage = store()
  const transport = title => async () => new Response(xml(item(1, title, fresh)))
  const ai = { run: async (_model, input) => ({
    response: JSON.parse(input.messages[1].content) === 'Broken headline' ? 'Untranslated' : 'Исправленная новость',
  }) }
  await refresh(storage, ai, cutoff, transport('Broken headline'), now)
  assert.deepEqual(await refresh(storage, ai, cutoff, transport('Correct headline'), now + 1000),
    { found: 0, translated: 1, pending: 0 })
  assert.deepEqual(await refresh(storage, ai, cutoff, transport('Another edit'), now + 2000),
    { found: 0, translated: 0, pending: 0 })
  assert.equal((await storage.get('news')).published.length, 1)
})

test('the daily budget survives an old state and resets at midnight UTC', async () => {
  const storage = store()
  await storage.put('news', { queue: [], published: [], day: '2026-12-02', attempts: 40 })
  const transport = async () => new Response(xml(item(1, 'Real news', fresh)))
  const ai = { run: async () => ({ response: 'Новости игрового мира' }) }
  assert.deepEqual(await refresh(storage, ai, cutoff, transport, now), { found: 1, translated: 0, pending: 1 })
  assert.deepEqual(await refresh(storage, ai, cutoff, transport, Date.parse('2026-12-03T00:00:00Z')),
    { found: 0, translated: 1, pending: 0 })
  assert.equal((await storage.get('news')).attempts, 1)
})


test('retains translation receipts across a source window larger than the cached output', async () => {
  const storage = store()
  const transport = async () => new Response(xml(...Array.from({ length: 81 }, (_, index) =>
    item(index + 1, 'Headline ' + (index + 1), fresh))))
  const translatedSources = []
  const ai = { run: async (_model, input) => {
    translatedSources.push(JSON.parse(input.messages[1].content))
    return { response: 'Свежие новости про рейд' }
  } }
  for (let day = 0; day < 3; day++) {
    for (let tick = 0; tick < 10; tick++) {
      await refresh(storage, ai, cutoff, transport, now + day * 86400000 + tick * 300000)
    }
  }
  assert.equal(translatedSources.length, 81)
  assert.equal(new Set(translatedSources).size, 81)
  assert.equal((await storage.get('news')).published.length, 40)
})

test('an accepted upcoming headline waits for its publication time', async () => {
  const storage = store()
  const release = 'Wed, 02 Dec 2026 06:55:00 GMT'
  const transport = async () => new Response(xml(item(1, 'Upcoming news', release)))
  const ai = { run: async () => ({ response: 'Будущие новости игрового мира' }) }
  assert.deepEqual(await refresh(storage, ai, cutoff, transport, now), { found: 1, translated: 0, pending: 1 })
  assert.deepEqual(await refresh(storage, ai, cutoff, transport, Date.parse(release)),
    { found: 0, translated: 1, pending: 0 })
})

test('a stuck eligible translation causes a temporary error even while Wowhead responds', async () => {
  const storage = store()
  const storeObject = new NewsStore({ storage }, {})
  const fetchRSS = () => storeObject.fetch(new Request('https://feed.example/rss.xml'))
  const waitStart = Date.now() - 31 * 60 * 1000
  const queue = [{ id: '1', date: waitStart, firstSeenAt: waitStart }]
  const state = { queue, published: [], sourceCheckedAt: Date.now() }
  await storage.put('news', state)
  assert.equal((await fetchRSS()).status, 503)
  await storage.put('news', { ...state, translatedAt: Date.now() })
  assert.equal((await fetchRSS()).status, 200)
  await storage.put('news', { ...state, queue: [{ id: '1', date: Date.now() + 300000, firstSeenAt: waitStart }] })
  assert.equal((await fetchRSS()).status, 200)
})


test('ignores phantom fields inside markup comments or CDATA and isolates conflicting scalar fields', () => {
  const withComment = item(1, 'Real story', fresh).replace('<title>', '<!-- <title>Comment text</title> --><title>')
  const withCdata = item(2, 'Real raid', fresh).replace('<title>', '<description><![CDATA[<title>Embedded text</title>]]></description><title>')
  const conflicting = item(3, 'First title', fresh).replace('</title>', '</title><title>Other title</title>')
  assert.deepEqual(parseSource(xml(withComment, withCdata, conflicting)).map(row => row.title), ['Real story', 'Real raid'])
})


test('a late successful translation is exposed ahead of an already full RSS window', async () => {
  const storage = store()
  const url = id => 'https://www.wowhead.com/news=' + id + '/story'
  const queue = [{ id: '1', title: 'Older retry', link: url(1), date: Date.parse(fresh) }]
  const published = Array.from({ length: 40 }, (_, index) => ({
    id: String(index + 2), title: 'Свежие новости', link: url(index + 2), date: Date.parse(fresh) + 60000,
  }))
  await storage.put('news', { queue, published, sourceCheckedAt: now, attempts: 0 })
  const ai = { run: async () => ({ response: 'Запоздавшая новость игрового мира' }) }
  const transport = async () => new Response(xml(item(1, 'Older retry', fresh)))
  assert.equal((await refresh(storage, ai, cutoff, transport, now)).translated, 1)
  const updated = await storage.get('news')
  assert.equal(updated.published.length, 40)
  assert.equal(updated.published[0].id, '1')
  assert.equal(updated.published[0].date, Date.parse(fresh))
})


test('a healthy feed keeps its completed articles while translation is deliberately quota limited', async () => {
  const storage = store()
  const realNow = Date.now()
  const waitStart = realNow - 31 * 60 * 1000
  const queue = [{ id: '2', date: waitStart, firstSeenAt: waitStart }]
  const published = [{ id: '1', title: 'Русские новости', link: 'https://www.wowhead.com/news=1/story', date: waitStart }]
  const state = { queue, published, sourceCheckedAt: realNow, day: new Date(realNow).toISOString().slice(0, 10), attempts: 40 }
  const storeObject = new NewsStore({ storage }, {})
  const fetchRSS = () => storeObject.fetch(new Request('https://feed.example/rss.xml'))
  await storage.put('news', state)
  const response = await fetchRSS()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-feed-status'), 'translation-quota')
  assert.match(await response.text(), /wowhead-forever-1/)
  await storage.put('news', { ...state, lastTranslationFailed: true })
  assert.equal((await fetchRSS()).status, 503)
})

test('invisible line separators and characters forbidden by XML cannot poison the entire RSS', async () => {
  for (const response of ['Новости\u2028нового сезона', 'Новости\uFFFE нового сезона']) {
    await assert.rejects(translateArticle({ run: async () => ({ response }) }, { title: 'Season news' }),
      /Invalid Russian headline/)
  }
})


test('only the next imminent translation is charged to the persisted daily budget', async () => {
  const storage = store()
  const reservations = []
  const ai = { run: async () => {
    reservations.push((await storage.get('news')).attempts)
    return { response: 'Новости игрового мира' }
  } }
  const transport = async () => new Response(xml(item(1, 'First story', fresh), item(2, 'Second story', fresh)))
  assert.equal((await refresh(storage, ai, cutoff, transport, now)).translated, 2)
  assert.deepEqual(reservations, [1, 2])
})


test('legacy saved output hides future articles and repairs unusable XML without changing IDs', async () => {
  const storage = store()
  const realNow = Date.now()
  const newer = new Date(realNow + 600000).toUTCString()
  const older = new Date(realNow - 600000).toUTCString()
  const inputs = xml(item(1, 'Scheduled title', newer), item(2, 'Corrupted title', older))
  await storage.put('news', {
    queue: [], receipts: ['1', '2'], attempts: 0, sourceCheckedAt: realNow,
    published: [
      { id: '1', title: 'Будущие новости игрового мира', link: 'https://www.wowhead.com/news=1/story', date: Date.parse(newer) },
      { id: '2', title: 'Невалидный \uFFFF заголовок', link: 'https://www.wowhead.com/news=2/story', date: Date.parse(older) },
    ],
  })
  const storeObject = new NewsStore({ storage }, {})
  const fetchRSS = async () => (await storeObject.fetch(new Request('https://feed.example/rss.xml'))).text()
  assert.doesNotMatch(await fetchRSS(), /wowhead-forever-[12]/)
  const ai = { run: async () => ({ response: 'Исправленные новости игры' }) }
  const rechecked = await refresh(storage, ai, '2026-01-01T00:00:00Z', async () => new Response(inputs), realNow)
  assert.equal(rechecked.translated, 1)
  assert.match(await fetchRSS(), /wowhead-forever-2/)
  assert.doesNotMatch(await fetchRSS(), /wowhead-forever-1/)
})

test('AI attempts started after midnight reserve against the new UTC day immediately', async () => {
  const storage = store()
  const before = Date.parse('2026-12-02T23:59:55Z')
  let clock = before
  await storage.put('news', { queue: [], published: [], day: '2026-12-02', attempts: 40 })
  const transport = async () => {
    clock = before + 10000
    return new Response(xml(item(1, 'New day story', fresh), item(2, 'Another headline', fresh)))
  }
  const ai = { run: async () => ({ response: 'Новости игрового мира' }) }
  const result = await refresh(storage, ai, cutoff, transport, before, () => clock)
  assert.equal(result.translated, 2)
  const updated = await storage.get('news')
  assert.equal(updated.day, '2026-12-03')
  assert.equal(updated.attempts, 2)
})


test('a pinned older story cannot lose its receipt while Wowhead still includes it', async () => {
  const storage = store()
  await storage.put('news', { queue: [], published: [], receipts: Array.from({ length: 240 }, (_, index) => String(index + 1)), attempts: 0 })
  const ai = { run: async (_model, input) => {
    assert.equal(JSON.parse(input.messages[1].content), 'New article')
    return { response: 'Свежие новости игрового мира' }
  } }
  const input = xml(item(1, 'Pinned story', fresh), item(241, 'New article', fresh))
  const transport = async () => new Response(input)
  assert.equal((await refresh(storage, ai, cutoff, transport, now)).translated, 1)
  assert.equal((await refresh(storage, ai, cutoff, transport, now + 300000)).found, 0)
  assert.equal((await storage.get('news')).receipts.length, 240)
})


test('crossing midnight during the reservation itself counts the invocation on the new day', async () => {
  const storage = store()
  const before = Date.parse('2026-12-02T23:59:55Z')
  let clock = before
  await storage.put('news', { queue: [], published: [], day: '2026-12-02', attempts: 35 })
  const put = storage.put.bind(storage)
  storage.put = async (key, state) => {
    if (state.day === '2026-12-02' && state.attempts === 36) clock = before + 10000
    await put(key, state)
  }
  const reservations = []
  const ai = { run: async () => {
    const { day, attempts } = await storage.get('news')
    reservations.push([day, attempts])
    return { response: 'Новости игрового мира' }
  } }
  const transport = async () => new Response(xml(item(1, 'First story', fresh), item(2, 'Second story', fresh)))
  assert.equal((await refresh(storage, ai, cutoff, transport, before, () => clock)).translated, 2)
  assert.deepEqual(reservations, [['2026-12-03', 1], ['2026-12-03', 2]])
})

test('the retry delay starts when a slow provider call fails', async () => {
  const storage = store()
  let clock = now
  const ai = { run: async () => {
    clock = now + 290000
    throw new Error('Temporary provider error')
  } }
  const transport = async () => new Response(xml(item(1, 'First story', fresh)))
  await refresh(storage, ai, cutoff, transport, now, () => clock)
  assert.equal((await storage.get('news')).queue[0].retryAt, now + 590000)
})


test('a queued story stays delayed after Wowhead postpones it outside the admission window', async () => {
  const storage = store()
  const original = now + 15 * 60000
  const postponed = now + 120 * 60000
  const storyAt = time => item(2, 'Upcoming release', new Date(time).toUTCString())
  const regular = item(1, 'Prior release', old)
  let calls = 0
  const ai = { run: async () => {
    calls++
    return { response: 'Скоро новости игрового мира' }
  } }
  const check = (time, date) => refresh(storage, ai, cutoff,
    async () => new Response(xml(regular, storyAt(date))), time, () => 0)
  assert.equal((await check(now, original)).pending, 1)
  await check(now + 300000, postponed)
  assert.equal((await check(original, postponed)).translated, 0)
  assert.equal(calls, 0)
  assert.equal((await check(postponed, postponed)).translated, 1)
})

test('conflicting source rows hold a queued story across an outage until the source resolves it', async () => {
  const storage = store()
  const release = now + 300000
  const date = new Date(release).toUTCString()
  const posted = item(1, 'Prior release', old)
  const first = item(2, 'Original announcement', date)
  const revised = item(2, 'Correct announcement', date)
  let calls = 0
  const ai = { run: async (_model, input) => {
    calls++
    assert.equal(JSON.parse(input.messages[1].content), 'Correct announcement')
    return { response: 'Исправленные новости игры' }
  } }
  await refresh(storage, ai, cutoff, async () => new Response(xml(posted, first)), now, () => 0)
  assert.equal((await refresh(storage, ai, cutoff, async () => new Response(xml(posted, first, revised)), release, () => 0)).translated, 0)
  assert.equal((await refresh(storage, ai, cutoff, async () => new Response(null, { status: 503 }), release + 300000, () => 0)).translated, 0)
  assert.equal(calls, 0)
  assert.equal((await refresh(storage, ai, cutoff, async () => new Response(xml(posted, revised)), release + 600000, () => 0)).translated, 1)
})

test('a malformed update quarantines a known queued article rather than publishing its saved title', async () => {
  const storage = store()
  const due = now + 300000
  const ai = { run: async () => assert.fail('Conflicting current metadata cannot use an older copy') }
  const good = item(2, 'Original announcement', new Date(due).toUTCString())
  const broken = good.replace('</title>', '</title><title>Another title</title>')
  await refresh(storage, ai, cutoff, async () => new Response(xml(good)), now, () => 0)
  const blocked = await refresh(storage, ai, cutoff, async () => new Response(xml(broken)), due, () => 0)
  assert.equal(blocked.translated, 0)
  assert.equal((await storage.get('news')).queue[0].quarantined, true)
})


test('nested XML extension fields cannot replace the RSS item metadata', () => {
  const valid = item(2, 'Actual short headline', fresh)
    .replace('<title>', '<metadata profile="a>b"><title>Nested title</title><link>https://www.wowhead.com/news=9/story</link></metadata><title>')
  assert.deepEqual(parseSource(xml(valid)).map(({ id, title }) => [id, title]), [['2', 'Actual short headline']])
})


test('health attributes a stale quarantined item to the upstream metadata even at the quota limit', async () => {
  const storage = store()
  const realNow = Date.now()
  const waitStart = realNow - 31 * 60 * 1000
  await storage.put('news', {
    queue: [{ id: '2', date: waitStart, firstSeenAt: waitStart, quarantined: true }],
    published: [], sourceCheckedAt: realNow, day: new Date(realNow).toISOString().slice(0, 10), attempts: 40,
  })
  const storeObject = new NewsStore({ storage }, {})
  const response = await storeObject.fetch(new Request('https://feed.example/rss.xml'))
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('x-feed-status'), 'source-untrusted')
})


test('processing instructions and inert truncated tails cannot manufacture RSS entries', () => {
  const valid = item(1, 'Real story', fresh)
  const fake = item(2, 'The unreadable phantom', fresh).replace(/<content:encoded>[\s\S]*?<\/content:encoded>/, '')
  assert.deepEqual(parseSource(xml(valid, '<?reader ' + fake + ' ?>')).map(row => row.id), ['1'])
  assert.deepEqual(parseSource(xml(valid, '<!-- ' + fake)).map(row => row.id), ['1'])
})


test('direct empty scalars conflict and nested extension items do not change the outer RSS boundary', () => {
  const valid = item(1, 'Real story', fresh)
    .replace('<title>', '<metadata>' + item(900, 'Nested record', fresh) + '</metadata><title>')
  const conflicting = item(2, 'Contradictory title', fresh).replace('</title>', '</title><title/>')
  const quarantined = new Set()
  assert.deepEqual(parseSource(xml(valid, conflicting), Infinity, { quarantined }).map(row => row.id), ['1'])
  assert.deepEqual([...quarantined], ['2'])
})

test('direct scalar text combines CDATA and XML entities without including markup', () => {
  const entries = parseSource(xml(item(1, '<![CDATA[Alpha]]> &amp; <![CDATA[Beta]]>', fresh)))
  assert.equal(entries[0].title, 'Alpha & Beta')
})

test('quarantined articles cannot fill capacity reserved for ordinary active news', async () => {
  const storage = store()
  await storage.put('news', {
    queue: Array.from({ length: 80 }, (_, index) => ({
      id: String(index + 1), date: Date.parse(fresh), firstSeenAt: now, quarantined: true,
    })),
    published: [], attempts: 0,
  })
  const ai = { run: async (_model, input) => {
    assert.equal(JSON.parse(input.messages[1].content), 'Healthy article')
    return { response: 'Свежие новости игрового мира' }
  } }
  const transport = async () => new Response(xml(item(100, 'Healthy article', fresh)))
  assert.deepEqual(await refresh(storage, ai, cutoff, transport, now, () => 0),
    { found: 1, translated: 1, pending: 80 })
})

test('a recent valid release keeps RSS readable but does not hide an untrusted source diagnostic', async () => {
  const storage = store()
  const realNow = Date.now()
  const waitStart = realNow - 31 * 60 * 1000
  await storage.put('news', {
    queue: [{ id: '2', date: waitStart, firstSeenAt: waitStart, quarantined: true }],
    published: [], translatedAt: realNow, sourceCheckedAt: realNow, day: new Date(realNow).toISOString().slice(0, 10), attempts: 40,
  })
  const workerStore = new NewsStore({ storage }, {})
  const response = await workerStore.fetch(new Request('https://feed.example/rss.xml'))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-feed-status'), 'source-untrusted')
})


test('bulk corrections wait for active capacity and survive disappearing from the source window', async () => {
  const storage = store()
  const date = Date.parse(fresh)
  const active = Array.from({ length: 80 }, (_, i) => ({
    id: String(i + 1), title: 'Active article', date, firstSeenAt: now,
  }))
  const held = Array.from({ length: 30 }, (_, i) => ({
    id: String(i + 81), date, firstSeenAt: now, quarantined: true,
  }))
  await storage.put('news', { queue: [...active, ...held], published: [], day: '2026-12-02', attempts: 40 })
  const ai = { run: async () => ({ response: 'Свежие новости игрового мира' }) }
  const corrected = async () => new Response(xml(...held.map(row => item(row.id, 'Corrected article', fresh))))
  await refresh(storage, ai, cutoff, corrected, now, () => 0)
  let state = await storage.get('news')
  assert.equal(state.queue.filter(row => !row.quarantined && !row.awaitingCapacity).length, 80)
  assert.equal(state.queue.filter(row => row.awaitingCapacity && !row.quarantined).length, 30)
  const newSource = async () => new Response(xml(item(500, 'New article', fresh)))
  const tomorrow = now + 86400000
  await refresh(storage, ai, cutoff, newSource, tomorrow, () => 0)
  await refresh(storage, ai, cutoff, newSource, tomorrow + 300000, () => 0)
  state = await storage.get('news')
  assert.ok(state.queue.some(row => row.id === '500' && !row.awaitingCapacity))
  assert.ok(state.queue.some(row => row.id === '81' && !row.awaitingCapacity))
  assert.equal(state.queue.filter(row => row.awaitingCapacity).length, 26)
})


test('postponed and backing-off articles leave room for due articles', async () => {
  const storage = store()
  const date = Date.parse(fresh)
  const pending = Array.from({ length: 80 }, (_, i) => ({
    id: String(i + 1), title: 'Announced article', date, firstSeenAt: now,
    ...(i >= 40 ? { retryAt: now + 900000 } : {}),
  }))
  await storage.put('news', { queue: pending, published: [], attempts: 0 })
  const later = new Date(now + 7 * 86400000).toUTCString()
  const transport = async () => new Response(xml(
    ...pending.slice(0, 40).map(row => item(row.id, row.title, later)),
    item(500, 'Due article', fresh),
  ))
  const ai = { run: async (_model, input) => {
    assert.equal(JSON.parse(input.messages[1].content), 'Due article')
    return { response: 'Свежие новости игрового мира' }
  } }
  assert.deepEqual(await refresh(storage, ai, cutoff, transport, now, () => 0),
    { found: 1, translated: 1, pending: 80 })
  assert.equal((await storage.get('news')).queue.find(row => row.id === '1').date, Date.parse(later))
})


test('new articles link to the Russian Forever section while existing Discord entries retain their links', async () => {
  const storage = store()
  const original = 'https://www.wowhead.com/news=1/story'
  await storage.put('news', {
    queue: [], receipts: ['1'], attempts: 0,
    published: [{ id: '1', title: 'Новости прошлого выпуска', date: Date.parse(fresh), link: original }],
  })
  const ai = { run: async () => ({ response: 'Свежие новости игрового мира' }) }
  const transport = async () => new Response(xml(item(1, 'Already sent', fresh), item(2, 'New article', fresh)))
  assert.equal((await refresh(storage, ai, cutoff, transport, now, () => 0)).translated, 1)
  const { published } = await storage.get('news')
  assert.deepEqual(published.map(({ id, link }) => [id, link]), [
    ['2', 'https://www.wowhead.com/forever/ru/news/2'], ['1', original],
  ])
  const rendered = renderFeed(published, 'https://feed.example/rss.xml', now)
  assert.match(rendered, /<link>https:\/\/www\.wowhead\.com\/forever\/ru\/news\/2<\/link><guid isPermaLink="false">wowhead-forever-2<\/guid>/)
  assert.match(rendered, /<channel><title>[^<]+<\/title><link>https:\/\/www\.wowhead\.com\/forever\/ru\/news<\/link>/)
})
