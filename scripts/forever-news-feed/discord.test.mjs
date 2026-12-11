import assert from 'node:assert/strict'
import test from 'node:test'
import { newsCard, publishNews, readArchivedReceipt } from './discord.mjs'
import { parseSource, refresh, renderFeed, runNewsCycle } from './worker.mjs'

const now = Date.parse('2026-12-04T20:00:00Z')
const cutoff = '2026-12-04T19:00:00Z'
const channel = '900000000000000003'
const hook = '123456789012345678'
const message = '123456789012345679'
const env = { DISCORD_PUBLISH_SINCE: cutoff, DISCORD_CHANNEL_ID: channel,
  DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/' + hook + '/fixture' }
const banner = 'https://wow.zamimg.com/uploads/blog/images/56325-weekly-lockouts.jpg'
const article = (id, date = now - 1000) => ({ id, date, title: 'Как будут сбрасываться КД рейдов', image: banner,
  highlights: ['Все рейды региона сбрасываются одновременно.', 'В Европе сброс по средам в 04:00 GMT.'] })
const store = () => ({
  values: new Map(),
  async get(key) { return structuredClone(this.values.get(key)) },
  async put(key, value) { this.values.set(key, structuredClone(value)) },
})
const metadata = () => Response.json({ id: hook, channel_id: channel, type: 1 })
const confirmed = extra => Response.json({ id: message, channel_id: channel, webhook_id: hook, ...extra })

test('a real RSS-shaped article produces one quiet card with article details and artwork', async () => {
  const storage = store()
  const input = '<rss><channel><item><title>Weekly Raid Lockouts</title>' +
    '<link>https://www.wowhead.com/news=384084/story</link><pubDate>Fri, 04 Dec 2026 19:56:00 GMT</pubDate>' +
    '<description>Raids have weekly lockouts.</description><media:content url="' + banner + '" medium="image"/>' +
    '<content:encoded><![CDATA[<p>All EU raids reset on Wednesdays at 04:00 GMT. Hyjal Summit takes 20 players, Onyxia takes 40 players and the underground raid takes 10 players. It has eight bosses. Onyxia requires an amulet.<br>' +
    '[url=https://www.wowhead.com/news=384084]More info[/url]]]></content:encoded></item></channel></rss>'
  const ai = { run: async (_model, prompt) => {
    assert.deepEqual(JSON.parse(prompt.messages[1].content), {
      headline: 'Weekly Raid Lockouts', context: 'Raids have weekly lockouts.',
      article: 'All EU raids reset on Wednesdays at 04:00 GMT. Hyjal Summit takes 20 players, Onyxia takes 40 players and the underground raid takes 10 players. It has eight bosses. Onyxia requires an amulet.\nMore info',
    })
    return { response: article('384084').title + '\n' + lead + '\n' +
      points.map(point => '- ' + point).join('\n') + '\n- @everyone https://bad.example' }
  } }
  const lead = 'Для рейдов WoW Forever вводят единое расписание еженедельного сброса КД в каждом регионе.'
  const points = [...article('384084').highlights,
    'На вершине Хиджала нужна группа из 20 игроков.',
    'В Логово Ониксии отправляется группа из 40 игроков.',
    'Подземный рейд рассчитан на 10 игроков.',
    'В подземном рейде восемь боссов.',
    'Для входа в Логово Ониксии нужен амулет.']
  await refresh(storage, ai, cutoff, async () => new Response(input), now)
  const { published, queue } = await storage.get('news')
  assert.equal(published[0].body, undefined)
  assert.deepEqual(queue, [])
  assert.deepEqual(published[0].highlights, points)
  assert.match(renderFeed(published, 'https://feed.example/rss.xml', now), /<guid isPermaLink="false">wowhead-forever-384084/)
  const payloads = []
  const transport = async (url, options) => {
    if (options.method === 'GET') return metadata()
    assert.match(url, /\/api\/v10\/webhooks\/[^?]+\?wait=true$/)
    assert.equal((await storage.get('discord-news')).queue['384084'].sending, true)
    payloads.push(JSON.parse(options.body))
    return confirmed()
  }
  const entries = [article('384081', Date.parse(cutoff) - 1), article('384083'), ...published]
  const config = { ...env, DISCORD_EXISTING_IDS: '384083' }
  assert.deepEqual(await publishNews(storage, config, entries, transport, now), { sent: 1, queued: 0, uncertain: 0 })
  assert.deepEqual(await publishNews(storage, config, entries, transport, now), { sent: 0, queued: 0, uncertain: 0 })
  assert.deepEqual(payloads, [newsCard(published[0])])
  assert.deepEqual(payloads[0].allowed_mentions, { parse: [] })
  assert.equal(payloads[0].flags, 4096)
  assert.equal(payloads[0].embeds[0].image.url, banner)
  assert.equal(payloads[0].embeds[0].footer.text, 'Оригинал на Wowhead · WoW Forever')
  assert.ok(payloads[0].embeds[0].description.startsWith(lead + '\n\n• '))
  assert.match(payloads[0].embeds[0].description, /по средам в 04:00 GMT/)
  assert.match(payloads[0].embeds[0].description, /Для входа в Логово Ониксии нужен амулет\./)
  assert.equal((await storage.get('discord-news')).receipts['384084'].messageId, message)
})

test('preserves useful material in the middle of a long structured Wowhead article', () => {
  const part = 'More confirmed raid details. '.repeat(130)
  const body = '<p>Release date in GMT.<br>' + part + '</p><h2>Requirements</h2>' +
    '<li>Every raider must carry the Drakefire Amulet.</li><p>' + part + '</p>' + part +
    '<style>do not include this</style><p>Loot and rewards.</p>'
  const xml = '<rss><channel><item><title>Raid guide</title><link>https://www.wowhead.com/news=12/raids</link>' +
    '<pubDate>Fri, 04 Dec 2026 19:56:00 GMT</pubDate><content:encoded><![CDATA[' + body +
    ']]></content:encoded></item></channel></rss>'
  const [story] = parseSource(xml)
  assert.ok(story.body.length <= 9600)
  assert.match(story.body, /Release date in GMT\.\n/)
  assert.match(story.body, /Requirements\nEvery raider must carry the Drakefire Amulet\./)
  assert.match(story.body, /Loot and rewards\.$/)
  assert.doesNotMatch(story.body, /do not include this|<li>/)
})

test('an already prepared story can be delivered during a Wowhead outage only once', async () => {
  const storage = store()
  await storage.put('news', { published: [article('384084')], queue: [], attempts: 0 })
  let posts = 0
  const transport = async (url, options) => {
    if (url.startsWith('https://www.wowhead.com/')) return new Response(null, { status: 503 })
    if (options.method === 'GET') return metadata()
    posts++
    return confirmed()
  }
  const config = { ...env, PUBLISH_SINCE: cutoff }
  await assert.rejects(runNewsCycle(storage, config, transport, now), /Wowhead RSS HTTP 503/)
  await assert.rejects(runNewsCycle(storage, config, transport, now + 300000), /Wowhead RSS HTTP 503/)
  assert.equal(posts, 1)
  assert.equal((await storage.get('discord-news')).receipts['384084'].messageId, message)
})

test('a long-absent confirmed article can reappear without sending it twice', async () => {
  const storage = store()
  const story = article('384084')
  const later = now + 15 * 24 * 60 * 60 * 1000
  let posts = 0
  const transport = async (_url, options) => {
    if (options.method === 'GET') return metadata()
    posts++
    return confirmed()
  }

  assert.equal((await publishNews(storage, env, [story], transport, now)).sent, 1)
  assert.equal((await publishNews(storage, env, [], transport, later)).sent, 0)
  assert.equal((await storage.get('discord-news')).receipts[story.id], undefined)
  assert.equal((await publishNews(storage, env, [story], transport, later)).sent, 0)
  assert.equal((await storage.get('discord-news')).receipts[story.id].messageId, message)
  assert.equal(posts, 1)
})

test('a failed archive or hot-table checkpoint preserves the confirmation', async () => {
  const storage = store()
  const story = article('384084')
  const later = now + 15 * 24 * 60 * 60 * 1000
  const transport = async (_url, options) => options.method === 'GET' ? metadata() : confirmed()
  assert.equal((await publishNews(storage, env, [story], transport, now)).sent, 1)

  const put = storage.put.bind(storage)
  storage.put = async (key, value) => {
    if (key !== 'discord-news') throw new Error('injected archive failure')
    return put(key, value)
  }
  await assert.rejects(publishNews(storage, env, [], transport, later), /injected archive failure/)
  assert.equal((await storage.get('discord-news')).receipts[story.id].messageId, message)
  assert.equal((await publishNews(storage, env, [story], transport, later)).sent, 0)
  storage.put = async (key, value) => {
    if (key === 'discord-news') throw new Error('injected hot-table failure')
    return put(key, value)
  }
  await assert.rejects(publishNews(storage, env, [], transport, later), /injected hot-table failure/)
  assert.equal((await readArchivedReceipt(storage, story.id)).messageId, message)
  assert.equal((await storage.get('discord-news')).receipts[story.id].messageId, message)
  storage.put = put

  await publishNews(storage, env, [], transport, later)
  assert.equal((await readArchivedReceipt(storage, story.id)).messageId, message)
  assert.equal((await storage.get('discord-news')).receipts[story.id], undefined)
})

test('a full Discord queue retains an article after its translation leaves the public RSS', async () => {
  const storage = store()
  const pending = Array.from({ length: 120 }, (_, index) => article(String(1000 + index)))
  await storage.put('discord-news', {
    channel, verifiedHook: hook, receipts: {}, reconciled: [],
    queue: Object.fromEntries(pending.map(story => [story.id, {
      date: story.date, card: newsCard(story), sending: true,
    }])),
  })
  const firstCycle = Date.parse('2026-12-04T23:20:00Z')
  const xml = ids => '<rss><channel>' + ids.map(id =>
    '<item><title>Raid guide</title><link>https://www.wowhead.com/news=' + id + '/raids</link><pubDate>' +
    new Date(firstCycle - (100 - id) * 1000).toUTCString() + '</pubDate></item>',
  ).join('') + '</channel></rss>'
  let upstream = xml([1])
  const delivered = []
  const transport = async (url, options) => {
    if (url.startsWith('https://www.wowhead.com/')) return new Response(upstream)
    if (options.method === 'GET') return metadata()
    delivered.push(JSON.parse(options.body).embeds[0].url.split('/').at(-1))
    return confirmed()
  }
  const config = { ...env, PUBLISH_SINCE: cutoff, AI: { run: async () => ({ response: 'Новости о рейдах' }) } }
  await runNewsCycle(storage, config, transport, firstCycle)
  assert.deepEqual((await storage.get('news')).discordPrepared.map(story => story.id), ['1'])
  upstream = xml(Array.from({ length: 40 }, (_, index) => index + 2))
  for (let index = 1; index <= 8; index++) await runNewsCycle(storage, config, transport, firstCycle + index * 300000)
  const save = await storage.get('news')
  assert.equal(save.published.length, 40)
  assert.ok(!save.published.some(story => story.id === '1'))
  assert.ok(save.discordPrepared.some(story => story.id === '1'))
  assert.deepEqual(delivered, [])

  const retry = { ...config, DISCORD_RECONCILE: pending[0].id + ':retry:resume-first' }
  await runNewsCycle(storage, retry, transport, firstCycle + 9 * 300000)
  await runNewsCycle(storage, config, transport, firstCycle + 10 * 300000)
  await runNewsCycle(storage, config, transport, firstCycle + 11 * 300000)
  assert.deepEqual(delivered, [pending[0].id, '1'])
  assert.ok(!((await storage.get('news')).discordPrepared.some(story => story.id === '1')))
  assert.equal((await storage.get('discord-news')).receipts['1'].messageId, message)
})

test('a change in eligibility frees definitively unsent slots without losing pending recovery', async () => {
  const storage = store()
  const pending = Array.from({ length: 118 }, (_, index) => article(String(1000 + index),
    index < 60 ? now - 600000 : now - 1000))
  const uncertain = article('1200', now - 600000)
  const future = article('1201', now + 600000)
  await storage.put('discord-news', {
    channel, verifiedHook: hook, receipts: {}, reconciled: [],
    queue: Object.fromEntries([...pending, uncertain, future].map(story => [story.id, {
      date: story.date, card: newsCard(story), ...(story === uncertain && { sending: true }),
    }])),
  })
  const newerCutover = {
    ...env, DISCORD_PUBLISH_SINCE: new Date(now - 300000).toISOString(),
    DISCORD_EXISTING_IDS: pending.slice(60).map(story => story.id).join(','),
  }
  const delivered = []
  const transport = async (url, options) => {
    if (url.endsWith('/messages/' + message)) return confirmed({ embeds: [{ url: newsCard(uncertain).embeds[0].url }] })
    if (options.method === 'GET') return metadata()
    delivered.push(JSON.parse(options.body).embeds[0].url.split('/').at(-1))
    return confirmed()
  }
  assert.deepEqual(await publishNews(storage, newerCutover, [article('1')], transport, now),
    { sent: 1, queued: 2, uncertain: 1 })
  assert.deepEqual(Object.keys((await storage.get('discord-news')).queue), [uncertain.id, future.id])

  const recover = { ...newerCutover, DISCORD_RECONCILE: uncertain.id + ':' + message + ':confirmed-old' }
  assert.deepEqual(await publishNews(storage, recover, [], transport, now + 600000),
    { sent: 1, queued: 0, uncertain: 0 })
  assert.deepEqual(delivered, ['1', future.id])
  assert.equal((await storage.get('discord-news')).receipts[uncertain.id].messageId, message)
})

test('source withdrawals release slots while leaving uncertain sends recoverable', async () => {
  const storage = store()
  const [unattempted, uncertain, other] = ['101', '102', '103'].map(id => article(id))
  await storage.put('discord-news', {
    channel, verifiedHook: hook, receipts: {}, reconciled: [],
    queue: Object.fromEntries([unattempted, uncertain].map(story => [story.id, {
      date: story.date, card: newsCard(story), ...(story === uncertain && { sending: true }),
    }])),
  })
  const delivered = []
  const transport = async (url, options) => {
    if (url.endsWith('/messages/' + message)) return confirmed({ embeds: [{ url: newsCard(uncertain).embeds[0].url }] })
    if (options.method === 'GET') return metadata()
    delivered.push(JSON.parse(options.body).embeds[0].url.split('/').at(-1))
    return confirmed()
  }
  const withdrawnIds = [unattempted.id, uncertain.id]
  assert.deepEqual(await publishNews(storage, env, [unattempted, uncertain, other], transport, now, undefined,
    { withdrawnIds }), { sent: 1, queued: 1, uncertain: 1 })
  assert.deepEqual(Object.keys((await storage.get('discord-news')).queue), [uncertain.id])

  const recover = { ...env, DISCORD_RECONCILE: uncertain.id + ':' + message + ':confirmed-withdrawn' }
  assert.deepEqual(await publishNews(storage, recover, [uncertain], transport, now, undefined,
    { withdrawnIds }), { sent: 0, queued: 0, uncertain: 0 })
  assert.deepEqual(delivered, [other.id])
  assert.equal((await storage.get('discord-news')).receipts[uncertain.id].messageId, message)
})

test('a removed article body does not leak facts from the previous queued version', async () => {
  const storage = store()
  await storage.put('news', { published: [], attempts: 0, queue: [{
    id: '12', title: 'Raid date', date: now - 240000, body: 'Removed event date.',
  }] })
  const xml = '<rss><channel><item><title>Raid date</title>' +
    '<link>https://www.wowhead.com/news=12/raids</link><pubDate>Fri, 04 Dec 2026 19:56:00 GMT</pubDate>' +
    '<description>Dates will be announced later.</description></item></channel></rss>'
  const ai = { run: async (_model, prompt) => {
    assert.deepEqual(JSON.parse(prompt.messages[1].content), {
      headline: 'Raid date', context: 'Dates will be announced later.',
    })
    return { response: 'Новости о рейдах\nДату объявят позже.' }
  } }
  const result = await refresh(storage, ai, cutoff, async () => new Response(xml), now)
  assert.equal(result.translated, 1)
  assert.equal((await storage.get('news')).published[0].description, 'Дату объявят позже.')
})

test('conflicting article bodies under one Wowhead ID are held for a consistent source', () => {
  const item = (id, body) => '<item><title>Raid guide</title><link>https://www.wowhead.com/news=' + id +
    '/raids</link><pubDate>Fri, 04 Dec 2026 19:56:00 GMT</pubDate><content:encoded><![CDATA[' + body +
    ']]></content:encoded></item>'
  const xml = '<rss><channel>' + item(1, 'Wednesday') + item(1, 'Thursday') + item(2, 'Friday') + '</channel></rss>'
  const quarantined = new Set()
  assert.deepEqual(parseSource(xml, now, { quarantined }).map(story => story.id), ['2'])
  assert.deepEqual([...quarantined], ['1'])
})

test('a stated two-wave rollout retains its date even when the summary omits it', async () => {
  const xml = '<rss><channel><item><title>Class Tuning</title>' +
    '<link>https://www.wowhead.com/news=12/classes</link><pubDate>Fri, 04 Dec 2026 19:56:00 GMT</pubDate>' +
    '<content:encoded><![CDATA[Hotfixes will separately go live today and on Monday, December 7. ' +
    'Righteous Fury bonus threat increases to 80% from 33%.]]></content:encoded></item></channel></rss>'
  const storage = store()
  const ai = { run: async () => ({ response: 'Паладинам увеличат угрозу\nBlizzard анонсировала настройку классов.\n' +
    '- Бонус к угрозе от «Праведного гнева» вырастет с 33% до 80%.' }) }
  await refresh(storage, ai, cutoff, async () => new Response(xml), now)
  const { published } = await storage.get('news')
  const card = newsCard(published[0]).embeds[0].description
  assert.match(card, /• Правки выходят в два этапа: часть в день анонса, часть 7 декабря\./)
  assert.match(card, /33% → \*\*80%\*\* \(\+142,42%\)/)
})

test('one exceptionally long card keeps complete bullets within the Discord limit', () => {
  const points = Array.from({ length: 20 }, (_, i) =>
    'Изменение ' + (i + 1) + '. ' + 'Подробность *эффекта*. '.repeat(17).trim())
  const card = newsCard({ ...article('384084'), highlights: points }).embeds[0]
  assert.ok(card.description.length <= 4096)
  assert.equal(card.url, 'https://www.wowhead.com/forever/ru/news/384084')
  const [body, note] = card.description.split('\n\n')
  const lines = body.split('\n')
  assert.ok(lines.length > 5 && lines.length < points.length)
  assert.deepEqual(lines, points.slice(0, lines.length).map(point => '• ' + point.replaceAll('*', '\\*')))
  assert.equal(note, 'Подробности на Wowhead.')
})

test('the first ambiguous send is held, other articles continue, and adoption needs matching content', async () => {
  const storage = store()
  let sends = 0
  const transport = async (url, options) => {
    if (url.endsWith('/messages/' + message)) return confirmed({ embeds: [{ url: newsCard(article('1')).embeds[0].url }] })
    if (options.method === 'GET') return metadata()
    if (++sends === 1) throw new Error('dropped response')
    return confirmed()
  }
  const rows = [article('1'), article('2')]
  assert.deepEqual(await publishNews(storage, env, rows, transport, now), { sent: 1, queued: 1, uncertain: 1 })
  assert.deepEqual(await publishNews(storage, env, rows, transport, now + 300000), { sent: 0, queued: 1, uncertain: 1 })
  assert.deepEqual(await publishNews(storage, { ...env, DISCORD_RECONCILE: '1:' + message + ':confirm-1' },
    [], transport, now + 300000), { sent: 0, queued: 0, uncertain: 0 })
  assert.equal(sends, 2)
})

test('a confirmed post is held for reconciliation if persisting its receipt fails', async () => {
  const storage = store()
  const put = storage.put.bind(storage)
  let failReceipt = true
  storage.put = async (key, value) => {
    if (key === 'discord-news' && value.receipts['1'] && failReceipt) {
      failReceipt = false
      throw new Error('receipt storage unavailable')
    }
    return put(key, value)
  }
  const first = article('1')
  let posts = 0
  const transport = async (url, options) => {
    if (url.endsWith('/messages/' + message)) return confirmed({ embeds: [{ url: newsCard(first).embeds[0].url }] })
    if (options.method === 'GET') return metadata()
    posts++
    return confirmed()
  }
  await assert.rejects(publishNews(storage, env, [first], transport, now), /receipt storage unavailable/)
  assert.deepEqual(await publishNews(storage, env, [first], transport, now + 300000),
    { sent: 0, queued: 1, uncertain: 1 })
  const recovery = { ...env, DISCORD_RECONCILE: '1:' + message + ':confirm-stored' }
  assert.deepEqual(await publishNews(storage, recovery, [first], transport, now + 600000),
    { sent: 0, queued: 0, uncertain: 0 })
  assert.equal(posts, 1)
  assert.equal((await storage.get('discord-news')).receipts['1'].messageId, message)
})

test('waits after rate limits and refuses a webhook tied to the wrong channel', async () => {
  const storage = store()
  const rows = [article('1'), article('2')]
  await assert.rejects(publishNews(storage, env, rows,
    async () => Response.json({ id: hook, channel_id: '123456789012345699', type: 1 }), now), /different channel/)
  let posts = 0
  const transport = async (_url, options) => options.method === 'GET' ? metadata() :
    ++posts === 1 ? new Response(null, { status: 429, headers: { 'retry-after': '420' } }) : confirmed()
  assert.equal((await publishNews(storage, env, rows, transport, now, () => now)).sent, 0)
  assert.equal((await publishNews(storage, env, rows, transport, now + 300000)).sent, 0)
  assert.equal(posts, 1)
  assert.equal((await publishNews(storage, env, rows, transport, now + 420000)).sent, 2)
})

test('moving the webhook after the first post stops the rest of the batch', async () => {
  const storage = store()
  const rows = [article('1'), article('2'), article('3')]
  let moved = false
  const posts = []
  const transport = async (_url, options) => {
    if (options.method === 'GET') return moved ? Response.json({ id: hook, channel_id: '123456789012345699' }) : metadata()
    posts.push(JSON.parse(options.body).embeds[0].url.split('/').at(-1))
    moved = true
    return confirmed()
  }
  await assert.rejects(publishNews(storage, env, rows, transport, now), /different channel/)
  const state = await storage.get('discord-news')
  assert.deepEqual(posts, ['1'])
  assert.equal(state.verifiedHook, undefined)
  assert.equal(state.receipts['1'].messageId, message)
  assert.deepEqual(Object.keys(state.queue), ['2', '3'])
  assert.ok(Object.values(state.queue).every(item => !item.sending))
})

test('a post response from a different channel halts the batch and holds its attempted card', async () => {
  const storage = store()
  const rows = [article('1'), article('2'), article('3')]
  const posts = []
  const transport = async (_url, options) => {
    if (options.method === 'GET') return metadata()
    posts.push(JSON.parse(options.body).embeds[0].url.split('/').at(-1))
    return posts.length === 2 ? confirmed({ channel_id: '123456789012345699' }) : confirmed()
  }
  await assert.rejects(publishNews(storage, env, rows, transport, now), /different channel/)
  const state = await storage.get('discord-news')
  assert.deepEqual(posts, ['1', '2'])
  assert.equal(state.verifiedHook, undefined)
  assert.equal(state.receipts['1'].messageId, message)
  assert.equal(state.queue['2'].sending, true)
  assert.equal(state.queue['3'].sending, undefined)
})

test('verifies a newly linked webhook without creating a message', async () => {
  const storage = store()
  const checkpoint = Date.now()
  const clock = () => checkpoint
  await storage.put('news', { published: [], queue: [], sourceCheckedAt: checkpoint })
  const methods = []
  const transport = async (_url, options) => {
    methods.push(options.method)
    return metadata()
  }
  const { NewsStore } = await import('./worker.mjs')
  const worker = new NewsStore({ storage }, env)
  const request = new Request('https://feed.example/rss.xml', { method: 'HEAD' })
  assert.equal((await worker.fetch(request)).headers.get('x-feed-discord'), 'awaiting-verification')
  assert.equal((await publishNews(storage, env, [], transport, checkpoint, clock)).sent, 0)
  assert.equal((await publishNews(storage, env, [], transport, checkpoint + 300000, clock)).sent, 0)
  assert.deepEqual(methods, ['GET'])
  assert.equal((await worker.fetch(request)).headers.get('x-feed-discord'), 'verified')
})

test('rechecks an idle webhook when its verification expires and respects retry cooldown', async () => {
  const storage = store()
  let disabled = false
  let requests = 0
  const transport = async (_url, options) => {
    assert.equal(options.method, 'GET')
    requests++
    return disabled ? new Response(null, { status: 401 }) : metadata()
  }
  const cycle = minutes => publishNews(storage, env, [], transport, now + minutes * 60_000, () => now)
  await cycle(0)
  assert.equal((await storage.get('discord-news')).verifiedAt, now)
  await cycle(29)
  assert.equal(requests, 1)

  disabled = true
  await assert.rejects(cycle(30), /destination could not be verified \(401\)/)
  assert.equal(requests, 2)
  const failed = await storage.get('discord-news')
  assert.equal(failed.verifiedHook, undefined)
  assert.equal(failed.verifiedAt, undefined)
  assert.equal(failed.retryAt, now + 90 * 60_000)
  await cycle(89)
  assert.equal(requests, 2)

  disabled = false
  await cycle(90)
  assert.equal(requests, 3)
  assert.equal((await storage.get('discord-news')).verifiedAt, now + 90 * 60_000)
})

test('a bad recovery instruction does not hold a different article or replay an uncertain one', async () => {
  const storage = store()
  await publishNews(storage, env, [article('1')], async (_url, options) => {
    if (options.method === 'GET') return metadata()
    throw new Error('reply lost')
  }, now)
  let posts = 0
  const transport = async (url, options) => {
    if (url.endsWith('/messages/' + message)) {
      return confirmed({ embeds: [{ url: newsCard(article('9')).embeds[0].url }] })
    }
    if (options.method === 'GET') return metadata()
    posts++
    assert.match(JSON.parse(options.body).embeds[0].url, /\/2$/)
    return confirmed()
  }
  const settings = { ...env, DISCORD_RECONCILE: '1:' + message + ':incorrect' }
  const rows = [article('1'), article('2')]
  assert.deepEqual(await publishNews(storage, settings, rows, transport, now + 300000),
    { sent: 1, queued: 1, uncertain: 1 })
  assert.deepEqual(await publishNews(storage, settings, rows, transport, now + 600000),
    { sent: 0, queued: 1, uncertain: 1 })
  assert.equal(posts, 1)
})

test('a Discord rate limit from the JSON body pauses all unrelated sends too', async () => {
  const storage = store()
  const rows = [article('1'), article('2')]
  let requests = 0
  const transport = async (_url, options) => {
    requests++
    if (requests === 1) return Response.json({ retry_after: 420.25 }, { status: 429 })
    return options.method === 'GET' ? metadata() : confirmed()
  }
  await assert.rejects(publishNews(storage, env, rows, transport, now, () => now), /429/)
  assert.equal((await publishNews(storage, env, rows, transport, now + 420000)).sent, 0)
  assert.equal(requests, 1)
  assert.equal((await publishNews(storage, env, rows, transport, now + 420250)).sent, 2)
})

test('Discord retry-after starts when the rejection arrives', async () => {
  const storage = store()
  const rows = [article('1')]
  let elapsed = 0
  let posts = 0
  const transport = async (_url, options) => {
    if (options.method === 'GET') return metadata()
    if (++posts > 1) return confirmed()
    elapsed += 8000
    return new Response(null, { status: 429, headers: { 'retry-after': '420' } })
  }
  assert.equal((await publishNews(storage, env, rows, transport, now, () => elapsed)).sent, 0)
  assert.equal((await publishNews(storage, env, rows, transport, now + 420000)).sent, 0)
  assert.equal(posts, 1)
  assert.equal((await publishNews(storage, env, rows, transport, now + 428000)).sent, 1)
})

test('a rotated webhook cannot adopt an uncertain post attempted by the former webhook', async () => {
  const storage = store()
  const rows = [article('1')]
  await publishNews(storage, env, rows, async (_url, options) => options.method === 'GET' ? metadata() : undefined, now)
  const nextHook = '123456789012345680'
  const rotated = {
    ...env, DISCORD_NEWS_WEBHOOK: env.DISCORD_NEWS_WEBHOOK.replace(hook, nextHook),
    DISCORD_RECONCILE: '1:' + message + ':rotate',
  }
  let reads = 0
  const transport = async (url, options) => {
    if (url.endsWith('/messages/' + message)) {
      reads++
      return confirmed({ webhook_id: nextHook, embeds: [{ url: newsCard(rows[0]).embeds[0].url }] })
    }
    if (options.method === 'GET') return Response.json({ id: nextHook, channel_id: channel })
    assert.match(JSON.parse(options.body).embeds[0].url, /\/2$/)
    return confirmed({ webhook_id: nextHook })
  }
  assert.deepEqual(await publishNews(storage, rotated, [...rows, article('2')], transport, now + 300000),
    { sent: 1, queued: 1, uncertain: 1 })
  assert.equal(reads, 0)
  assert.equal((await storage.get('discord-news')).queue['1'].sendingHook, hook)
})

test('a rejected card defers itself without preventing later articles', async () => {
  const storage = store()
  const rows = [article('1'), article('2')]
  let rejectedAttempts = 0
  const transport = async (_url, options) => {
    if (options.method === 'GET') return metadata()
    if (JSON.parse(options.body).embeds[0].url.endsWith('/1') && ++rejectedAttempts === 1) {
      return Response.json({ code: 50035 }, { status: 400 })
    }
    return confirmed()
  }
  assert.equal((await publishNews(storage, env, rows, transport, now, () => now)).sent, 1)
  assert.equal((await publishNews(storage, env, rows, transport, now + 300000)).sent, 0)
  assert.equal((await publishNews(storage, env, rows, transport, now + 3600000)).sent, 1)
  assert.equal(rejectedAttempts, 2)
})

test('a corrected card replaces a definitively rejected payload but never replaces a pending send', async () => {
  const storage = store()
  const transport = async (_url, options) => {
    if (options.method === 'GET') return metadata()
    const card = JSON.parse(options.body).embeds[0]
    if (card.url.endsWith('/2')) throw new Error('reply lost')
    return card.title === 'Исправленная карточка новости' ? confirmed() : new Response(null, { status: 400 })
  }
  const rows = [article('1'), article('2')]
  await publishNews(storage, env, rows, transport, now)
  const corrected = rows.map(row => ({ ...row, title: 'Исправленная карточка новости' }))
  assert.deepEqual(await publishNews(storage, env, corrected, transport, now + 300000),
    { sent: 1, queued: 1, uncertain: 1 })
  assert.equal((await storage.get('discord-news')).queue['2'].card.embeds[0].title, rows[1].title)
})

test('blocks untrusted cards without losing tracked sends, then applies a trusted revision', async () => {
  const storage = store()
  const [first, second, third] = [article('1'), article('2'), article('3')]
  await storage.put('discord-news', {
    channel, verifiedHook: hook, verifiedAt: now, receipts: {}, reconciled: [],
    queue: {
      '1': { date: first.date, card: newsCard(first) },
      '2': { date: second.date, card: newsCard(second), sending: true, sendingHook: hook },
    },
  })
  const corrected = [first, second, third].map(story => ({
    ...story, sourceHash: 'revision-b', title: 'Исправленная версия новости',
  }))
  const checks = { blockedIds: ['1', '2', '3'] }
  const calls = []
  const transport = async (url, options) => {
    calls.push(options.method)
    if (url.endsWith('/messages/' + message)) return confirmed({ embeds: [{ url: newsCard(second).embeds[0].url }] })
    if (options.method === 'GET') return metadata()
    const body = JSON.parse(options.body)
    assert.equal(body.embeds[0].url, newsCard(first).embeds[0].url)
    assert.equal(body.embeds[0].title, corrected[0].title)
    assert.equal((await storage.get('discord-news')).queue['1'].sourceHash, corrected[0].sourceHash)
    return confirmed()
  }
  assert.deepEqual(await publishNews(storage, env, corrected, transport, now, () => now, checks),
    { sent: 0, queued: 2, uncertain: 1 })
  assert.deepEqual(calls, [])
  const stalled = await storage.get('discord-news')
  assert.deepEqual(stalled.queue['1'].card, newsCard(first))
  assert.deepEqual(stalled.queue['2'].card, newsCard(second))
  assert.equal(stalled.queue['3'], undefined)

  const recovery = { ...env, DISCORD_RECONCILE: '2:' + message + ':confirmed-held' }
  assert.deepEqual(await publishNews(storage, recovery, corrected, transport, now, () => now, checks),
    { sent: 0, queued: 1, uncertain: 0 })
  assert.deepEqual(calls, ['GET', 'GET'])
  assert.deepEqual(await publishNews(storage, env, corrected, transport, now, () => now, { blockedIds: ['3'] }),
    { sent: 1, queued: 0, uncertain: 0 })
})

test('a later webhook check can impose a rate limit before any further posts', async () => {
  const storage = store()
  const rows = [article('1'), article('2')]
  let elapsed = 0
  let checks = 0
  const posts = []
  const transport = async (_url, options) => {
    if (options.method === 'GET') {
      if (++checks !== 2) return metadata()
      elapsed += 8000
      return Response.json({ retry_after: 420 }, { status: 429 })
    }
    posts.push(JSON.parse(options.body).embeds[0].url.split('/').at(-1))
    return confirmed()
  }
  await assert.rejects(publishNews(storage, env, rows, transport, now, () => elapsed), /429/)
  assert.deepEqual(posts, ['1'])
  assert.equal((await storage.get('discord-news')).queue['2'].sending, undefined)
  assert.equal((await publishNews(storage, env, rows, transport, now + 420000)).sent, 0)
  assert.equal((await publishNews(storage, env, rows, transport, now + 428000)).sent, 1)
  assert.deepEqual(posts, ['1', '2'])
})

test('manual retry unlocks an uncertain post for the following source validation', async () => {
  const storage = store()
  const previous = { ...article('1'), sourceHash: 'revision-a' }
  const updated = { ...previous, sourceHash: 'revision-b', title: 'Подтверждена новая дата рейда' }
  const posted = []
  const transport = async (_url, options) => {
    if (options.method === 'GET') return metadata()
    posted.push(JSON.parse(options.body).embeds[0].title)
    if (posted.length === 1) return new Response(null, { status: 500 })
    return confirmed()
  }
  await publishNews(storage, env, [previous], transport, now)
  const recovery = { ...env, DISCORD_RECONCILE: '1:retry:checked-by-operator' }
  assert.deepEqual(await publishNews(storage, recovery, [updated], transport, now + 300000),
    { sent: 0, queued: 1, uncertain: 0 })
  assert.deepEqual(posted, [previous.title])
  assert.equal((await storage.get('discord-news')).queue['1'].sourceHash, previous.sourceHash)

  assert.equal((await publishNews(storage, recovery, [updated], transport, now + 600000)).sent, 1)
  assert.deepEqual(posted, [previous.title, updated.title])
})

test('source artwork updates an unsent card outside RSS without shortening a Discord cooldown', async () => {
  const storage = store()
  const story = { ...article('1'), image: undefined, sourceHash: 'revision-a' }
  const posted = []
  const transport = async (_url, options) => {
    if (options.method === 'GET') return metadata()
    posted.push(JSON.parse(options.body).embeds[0])
    return posted.length === 1 ? Response.json({ retry_after: 420 }, { status: 429 }) : confirmed()
  }
  await publishNews(storage, env, [story], transport, now, () => 0)
  const result = await publishNews(storage, env, [], transport, now + 300000, () => 0,
    { images: [[story.id, banner]] })
  assert.equal(result.sent, 0)
  assert.equal(posted.length, 1)
  const pending = (await storage.get('discord-news')).queue['1']
  assert.equal(pending.card.embeds[0].image.url, banner)
  assert.equal(pending.sourceHash, story.sourceHash)
  assert.equal(pending.retryAt, now + 420000)

  assert.equal((await publishNews(storage, env, [], transport, now + 420000)).sent, 1)
  assert.equal(posted[0].image, undefined)
  assert.equal(posted[1].image.url, banner)
})
test('the bot posts a new digest with verified ability icons and keeps existing receipts', async () => {
  const storage = store()
  const guildId = '900000000000000001'
  const botId = '900000000000000010'
  const botEnv = {
    ...env, DISCORD_GUILD_ID: guildId, DISCORD_BOT_FROM: cutoff, DISCORD_BOT_ID: botId, DISCORD_BOT_TOKEN: 'test',
    SPELL_EMOJIS: { fetch: async (_url, request) => {
      assert.deepEqual(JSON.parse(request.body), ['spell_ice_lament'])
      return Response.json([['spell_ice_lament', '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:223456789012345678>']])
    } },
  }
  const stories = [{ ...article('384084'), description: '«Ледяная преграда» теперь прочнее.',
    abilities: [{ name: 'Ледяная преграда', texture: 'spell_ice_lament' }] }]
  let sent = 0
  const channelUrl = 'https://discord.com/api/v10/channels/' + channel
  const transport = async (url, options) => {
    if (url.includes('/webhooks/')) {
      assert.equal(options.headers.Authorization, undefined)
      assert.equal(options.method, 'GET')
      return metadata()
    }
    assert.equal(options.headers.Authorization, 'Bot test')
    if (url.endsWith('/users/@me')) return Response.json({ id: botId, bot: true })
    if (url === channelUrl) return Response.json({ id: channel, guild_id: guildId, type: 0 })
    assert.equal(url, channelUrl + '/messages')
    assert.equal(options.method, 'POST')
    const body = JSON.parse(options.body)
    assert.match(body.embeds[0].description, /<:wow_a{24}:223456789012345678>\u00a0«Ледяная преграда»/u)
    assert.equal(body.embeds[0].image.url, banner)
    assert.deepEqual(body.allowed_mentions, { parse: [] })
    assert.equal(body.flags, 4096)
    sent++
    return Response.json({ id: message, channel_id: channel, author: { id: botId, bot: true } })
  }
  assert.equal((await publishNews(storage, botEnv, stories, transport, now)).sent, 1)
  assert.equal((await publishNews(storage, botEnv, stories, transport, now)).sent, 0)
  assert.equal(sent, 1)
  assert.equal((await storage.get('discord-news')).receipts['384084'].messageId, message)
})

test('after cutover news health checks the bot even without new articles and fails closed on a wrong guild', async () => {
  const { NewsStore } = await import('./worker.mjs')
  const storage = store()
  const guildId = '900000000000000001'
  const botId = '900000000000000010'
  const botEnv = { ...env, DISCORD_GUILD_ID: guildId, DISCORD_BOT_FROM: cutoff, DISCORD_BOT_ID: botId, DISCORD_BOT_TOKEN: 'test' }
  const time = Date.now()
  await storage.put('news', { sourceCheckedAt: time, published: [], queue: [] })
  await publishNews(storage, env, [], async () => metadata(), time)
  const worker = new NewsStore({ storage }, botEnv)
  const noToken = new NewsStore({ storage }, { ...botEnv, DISCORD_BOT_TOKEN: '' })
  const feed = await noToken.fetch(new Request('https://feed.example/rss.xml'))
  assert.equal(feed.status, 200)
  assert.equal(feed.headers.get('x-feed-discord'), 'configuration-error')
  const header = async () => (await worker.fetch(new Request('https://feed.example/rss.xml'))).headers.get('x-feed-discord')
  assert.equal(await header(), 'awaiting-verification')
  let guild = guildId
  const transport = async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bot test')
    if (url.endsWith('/users/@me')) return Response.json({ id: botId, bot: true })
    assert.equal(url, 'https://discord.com/api/v10/channels/' + channel)
    assert.equal(options.method, 'GET')
    return Response.json({ id: channel, guild_id: guild, type: 0 })
  }
  await publishNews(storage, botEnv, [], transport, time, () => time)
  assert.equal(await header(), 'verified')
  guild = '900000000000000002'
  await assert.rejects(publishNews(storage, botEnv, [article('384084')], transport, time), /different channel/)
  assert.equal(await header(), 'awaiting-verification')
  assert.equal((await storage.get('discord-news')).queue['384084'].sending, undefined)
})

test('bot recovery checks the sending identity and adopts only its own matching news message', async () => {
  const storage = store()
  const guildId = '900000000000000001'
  const botId = '900000000000000010'
  const botEnv = { ...env, DISCORD_GUILD_ID: guildId, DISCORD_BOT_FROM: cutoff, DISCORD_BOT_ID: botId, DISCORD_BOT_TOKEN: 'test' }
  const rows = [article('384084')]
  let sends = 0
  let author = hook
  const transport = async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bot test')
    if (url.endsWith('/users/@me')) return Response.json({ id: botId, bot: true })
    if (url.endsWith('/channels/' + channel)) return Response.json({ id: channel, guild_id: guildId, type: 0 })
    if (url.endsWith('/messages/' + message)) {
      return Response.json({ id: message, channel_id: channel, author: { id: author, bot: true }, embeds: newsCard(rows[0]).embeds })
    }
    sends++
    return undefined
  }
  assert.equal((await publishNews(storage, botEnv, rows, transport, now)).uncertain, 1)
  botEnv.DISCORD_RECONCILE = '384084:' + message + ':adopt'
  assert.equal((await publishNews(storage, botEnv, rows, transport, now)).uncertain, 1)
  author = botId
  assert.equal((await publishNews(storage, botEnv, rows, transport, now)).uncertain, 0)
  assert.equal(sends, 1)
  assert.equal((await storage.get('discord-news')).receipts['384084'].messageId, message)
})

test('a different article link or lossy numeric Discord ID cannot count as a receipt', async () => {
  for (const extra of [{ embeds: newsCard(article('2')).embeds }, { id: Number(message) }]) {
    const storage = store()
    const transport = async (_url, options) => options.method === 'GET' ? metadata() : confirmed(extra)
    const result = await publishNews(storage, env, [article('1')], transport, now)
    assert.equal(result.uncertain, 1)
    assert.equal(result.sent, 0)
    assert.equal((await storage.get('discord-news')).receipts['1'], undefined)
    assert.equal((await publishNews(storage, env, [article('1')], transport, now)).uncertain, 1)
  }
})

test('a removed legacy webhook cannot block the active bot, even with a full older batch', async () => {
  for (const fail of ['GET', 'POST']) {
    const storage = store()
    const botEnv = { ...env, DISCORD_GUILD_ID: '900000000000000001', DISCORD_BOT_FROM: new Date(now - 5000).toISOString(),
      DISCORD_BOT_ID: '900000000000000010', DISCORD_BOT_TOKEN: 'test' }
    let rejected = 0
    const transport = async (url, opts) => {
      if (url.includes('/webhooks/')) {
        if (opts.method !== fail) return metadata()
        rejected++
        return Response.json({ code: 10015 }, { status: 404 })
      }
      if (url.endsWith('/users/@me')) return Response.json({ id: botEnv.DISCORD_BOT_ID, bot: true })
      if (opts.method === 'GET') return Response.json({ id: channel, guild_id: botEnv.DISCORD_GUILD_ID, type: 0 })
      return Response.json({ id: message, channel_id: channel, author: { id: botEnv.DISCORD_BOT_ID, bot: true } })
    }
    const rows = [...Array.from({ length: 6 }, (_, i) => article(String(i), now - 10000)), article('99')]
    assert.deepEqual(await publishNews(storage, botEnv, rows, transport, now), { sent: 1, queued: 6, uncertain: 0 })
    assert.equal((await storage.get('discord-news')).verifiedHook, botEnv.DISCORD_BOT_ID)
    assert.equal((await publishNews(storage, botEnv, rows, transport, now + 300000)).sent, 0)
    assert.equal(rejected, 1)
  }
})

test('ability icons use spare line budget without removing text near the description limit', async () => {
  const storage = store()
  const icon = '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:223456789012345678>'
  const botEnv = { ...env, DISCORD_GUILD_ID: '900000000000000001', DISCORD_BOT_FROM: cutoff,
    DISCORD_BOT_ID: '900000000000000010', DISCORD_BOT_TOKEN: 'test',
    SPELL_EMOJIS: { fetch: async () => Response.json([['spell_ice_lament', icon]]) } }
  const story = { ...article('3'), description: 'Я'.repeat(3990),
    highlights: ['Ледяная преграда.', 'Ледяная преграда!'],
    abilities: [{ name: 'Ледяная преграда', texture: 'spell_ice_lament' }] }
  let description
  const transport = async (url, opts) => {
    if (url.endsWith('/users/@me')) return Response.json({ id: botEnv.DISCORD_BOT_ID, bot: true })
    if (opts.method === 'GET') return Response.json({ id: channel, guild_id: botEnv.DISCORD_GUILD_ID, type: 0 })
    description = JSON.parse(opts.body).embeds[0].description
    return Response.json({ id: message, channel_id: channel, author: { id: botEnv.DISCORD_BOT_ID, bot: true } })
  }
  await publishNews(storage, botEnv, [story], transport, now)
  assert.equal(description.split(icon).length, 2)
  assert.equal(description.replace(icon + '\u00a0', ''), newsCard(story).embeds[0].description)
  assert.ok(description.length <= 4096)
})

test('a prior destination cooldown ends at sender cutover but a Discord rate limit survives it', async () => {
  for (const status of [404, 429]) {
    const storage = store()
    const botEnv = { ...env, DISCORD_GUILD_ID: '900000000000000001', DISCORD_BOT_FROM: new Date(now - 5000).toISOString(),
      DISCORD_BOT_ID: '900000000000000010', DISCORD_BOT_TOKEN: 'test' }
    const transport = async (url, opts) => {
      if (url.includes('/webhooks/')) return Response.json({ retry_after: 420 }, { status })
      if (url.endsWith('/users/@me')) return Response.json({ id: botEnv.DISCORD_BOT_ID, bot: true })
      if (opts.method === 'GET') return Response.json({ id: channel, guild_id: botEnv.DISCORD_GUILD_ID, type: 0 })
      return Response.json({ id: message, channel_id: channel, author: { id: botEnv.DISCORD_BOT_ID, bot: true } })
    }
    await assert.rejects(publishNews(storage, env, [], transport, now - 10000), /destination could not be verified/)
    assert.equal((await publishNews(storage, botEnv, [article('20')], transport, now)).sent, status === 429 ? 0 : 1)
  }
})

test('a rejected webhook POST does not stall the same card after switching to a verified bot', async () => {
  const storage = store()
  const story = article('337')
  const rejected = async (_, options) => options.method === 'GET' ? metadata() : new Response(null, { status: 403 })
  assert.equal((await publishNews(storage, env, [story], rejected, now)).queued, 1)
  const botEnv = { ...env, DISCORD_GUILD_ID: '900000000000000001', DISCORD_BOT_FROM: cutoff,
    DISCORD_BOT_ID: '900000000000000010', DISCORD_BOT_TOKEN: 'test' }
  const author = { id: botEnv.DISCORD_BOT_ID, bot: true }
  const active = async (url, opts) => {
    if (url.endsWith('/users/@me')) return Response.json(author)
    if (opts.method === 'GET') return Response.json({ id: channel, guild_id: botEnv.DISCORD_GUILD_ID, type: 0 })
    return Response.json({ id: message, channel_id: channel, author })
  }
  assert.equal((await publishNews(storage, botEnv, [story], active, now + 300000)).sent, 1)
})

test('editorial repair verifies source, receipt, author and previous body and never resends', async () => {
  const { correctPublishedCard } = await import('./discord.mjs')
  const original = { ...article('384199'),title:'Снижение стоимости расходников в WoW: Forever',
    highlights:['Ящики в подземелье Подземелье.'] }
  const storage = store()
  await storage.put('discord-news',{channel,receipts:{384199:{messageId:message}}})
  const saved = {published:[original],discordPrepared:[article('222')]}
  await storage.put('news',saved)
  const calls = []
  let embeds = newsCard(original).embeds
  const send = async (url, opts) => {
    assert.ok(url.endsWith('/messages/' + message))
    calls.push(opts.method)
    if (opts.method === 'PATCH') embeds = JSON.parse(opts.body).embeds
    return confirmed({embeds})
  }
  await correctPublishedCard(storage,env,{published:[{...original,title:'other'}]},send)
  assert.deepEqual(calls,[])
  for (const extra of [{webhook_id:message},{channel_id:message},{id:hook},{embeds:[{...embeds[0],description:'изменено'}]}]) {
    const methods = []
    await correctPublishedCard(storage,env,saved,async (url,opts) => {
      methods.push(opts.method)
      return confirmed({embeds,...extra})
    })
    assert.deepEqual(methods,['GET'])
    assert.ok((await storage.get('discord-news')).correctionRetry > Date.now())
    await storage.put('discord-news',{channel,receipts:{384199:{messageId:message}}})
    await storage.put('news',saved)
  }
  await correctPublishedCard(storage,env,saved,send)
  assert.deepEqual(calls,['GET','PATCH'])
  assert.match(embeds[0].description,/Undermine Real/)
  assert.equal(embeds[0].image.url,banner)
  assert.deepEqual((await storage.get('news')).discordPrepared,saved.discordPrepared)
  await correctPublishedCard(storage,env,saved,send)
  assert.deepEqual(calls,['GET','PATCH'])
  await storage.put('news',{published:[original]})
  await correctPublishedCard(storage,env,{published:[original]},send)
  assert.deepEqual(calls,['GET','PATCH','GET'])
})
