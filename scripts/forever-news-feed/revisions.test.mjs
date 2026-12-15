import test from 'node:test'
import assert from 'node:assert/strict'
import { newsCard, publishNews, refreshPublishedNews, reviseNewsCard } from './discord.mjs'
import { runNewsCycle } from './worker.mjs'
import { coversHotfix } from './brief.mjs'

test('check the final hotfix text for missing classes and raid health scope', () => {
  const body = 'Classes\nPriest\nShaman\nDungeons and Raids\nAll non-encounter enemies’ health reduced by 15%.'
  const summary = 'Жрец и шаман получили усиления. У треша на 15% меньше здоровья.'
  assert.ok(coversHotfix(body, summary))
  for (const word of ['шаман', 'треша', '15%']) assert.equal(coversHotfix(body, summary.replace(word, 'боссов')), false)
  assert.ok(coversHotfix('Guide\nShaman', 'Гайд'))
})
import { application, guild, newsChannel, patchChannel, publishRequest } from '../forever-spell-icons/publisher.mjs'

const now = Date.parse('2026-01-03T00:00:00Z')
const start = '2026-01-01T00:00:00Z'
const hook = '123456789012345678'
const messageId = '123456789012345679'
const env = { DISCORD_PUBLISH_SINCE: start, DISCORD_CHANNEL_ID: newsChannel,
  DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/' + hook + '/fixture' }
const botEnv = { DISCORD_BOT_FROM: start, DISCORD_BOT_ID: application, DISCORD_GUILD_ID: guild }
const privateEnv = { ...botEnv, DISCORD_BOT_TOKEN: 'test', DISCORD_CHANNEL_ID: patchChannel }
const article = { id: '1', date: now - 1000, title: 'Время открытия рейда', description: 'Рейд откроется в среду.',
  sourceHash: 'first', image: 'https://wow.zamimg.com/uploads/blog/images/1.jpg' }
const revised = { title: 'Открытие рейда перенесли на пятницу', description: 'В среду откроется только подземелье.' }

async function fixture(useBot = false, initial = article, catalog) {
  const data = new Map()
  const storage = {
    async get(k) { return structuredClone(data.get(k)) },
    async put(k, v) { data.set(k, structuredClone(v)) },
  }
  const state = { published: [initial], queue: [], receipts: [initial.id], attempts: 0 }
  await storage.put('news', state)
  const log = { writes: [], reads: [], ai: 0 }
  const fetcher = async (url, opts) => {
    if (url.endsWith('/users/@me')) return Response.json({ id: application, bot: true })
    if (url.endsWith('/channels/' + newsChannel)) return Response.json({ id: newsChannel, guild_id: guild, type: 0 })
    if (url.endsWith('/fixture')) return Response.json({ id: hook, channel_id: newsChannel })
    if (opts.method === 'GET') {
      log.reads.push(url)
      return log.read?.() ?? Response.json(log.message)
    }
    const body = JSON.parse(opts.body)
    log.writes.push({ method: opts.method, body, url })
    log.message = { id: messageId, channel_id: newsChannel, embeds: body.embeds,
      ...(useBot ? { author: { id: application, bot: true } } : { webhook_id: hook }) }
    return log.respond?.() ?? Response.json(log.message)
  }
  const config = useBot ? { ...env, ...botEnv, NEWS_PUBLISHER: {
    fetch: (url, opts) => publishRequest(new Request(url, opts), privateEnv, fetcher),
  } } : { ...env }
  if (catalog) {
    const publisher = config.NEWS_PUBLISHER
    config.GUILD_CATALOG = 'true'
    config.NEWS_PUBLISHER = { fetch: (url, opts) => url === 'https://guild.internal/links'
      ? Response.json(catalog(JSON.parse(opts.body))) : publisher.fetch(url, opts) }
  }
  await publishNews(storage, config, [initial], fetcher, now, () => now)
  const source = { id: article.id, title: 'Raid postponed', date: article.date, body: 'Friday instead of Wednesday' }
  const sources = new Map([[article.id, source]])
  const opts = { now, fetcher, sourceHash: async () => 'second',
    translate: async () => { log.ai++; return { translation: revised } } }
  const run = (updates = {}) => refreshPublishedNews(storage, config, state, sources, { ...opts, ...updates })
  return { storage, log, config, run, sources, source, state, fetcher }
}

const late = now + 15 * 60_000
test('reviewed copy repairs a current receipt once even when the RSS hash is unchanged', async () => {
  const { run, log, state } = await fixture(true)
  const options = { sourceHash: async () => 'first', review: async () => revised }
  await run(options)
  await run(options)
  assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
  assert.equal(state.published[0].title, revised.title)
  assert.equal(log.ai, 0)
})
const retry = late + 5 * 60_000
const hotfix = { title: 'WoW: Forever Hotfixes for January 2nd', date: article.date }
const direct = 'https://us.forums.blizzard.com/en/wow/t/official/300/3'
const detail = 'https://discord.com/channels/' + [guild, patchChannel, '123456789012345680'].join('/')
async function lateFixture(bot) {
  const queries = []
  const f = await fixture(bot, { ...article, patchHint: hotfix }, data => {
    queries.push(data)
    return queries.length === 1 ? {} : { url: detail }
  })
  Object.assign(f.source, hotfix)
  const check = stamp => f.run({ now: stamp, sourceHash: () => article.sourceHash })
  return { ...f, check, queries }
}

for (const bot of [true, false]) {
  const name = bot ? 'private publisher' : 'legacy webhook'
  test(name + ' retries a late patch link using the current source references without translating or reposting', async () => {
    const { log, check, source, queries, storage } = await lateFixture(bot)
    await check(late - 1)
    assert.equal(queries.length, 1)
    assert.deepEqual(queries[0].hint, hotfix)
    source.sourceBlizzardLinks = [direct]
    log.respond = () => { throw Error('disconnect') }
    assert.equal(await check(late), false)
    assert.deepEqual(queries[1], { channelId: newsChannel, links: [direct] })
    assert.equal(await check(retry), true)
    assert.equal(log.ai, 0)
    assert.equal(log.reads.length, 2)
    assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
    assert.ok(log.message.embeds[0].description.includes(detail))
    assert.equal((await storage.get('discord-news')).receipts[article.id].linkCheck, undefined)
  })

  test(name + ' accepts a newer correction after Discord applied a late link but the response was lost', async () => {
    const { log, check, run, state } = await lateFixture(bot)
    log.respond = () => { throw Error('disconnect') }
    assert.equal(await check(late), false)
    delete log.respond
    assert.equal(await run({ now: retry }), true)
    assert.equal(log.ai, 1)
    assert.equal(state.published[0].title, revised.title)
    assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH', 'PATCH'])
  })

  test(name + ' retains the known pending baseline if a newer correction cannot be read back yet', async () => {
    const { log, check, run, state } = await lateFixture(bot)
    log.respond = () => { throw Error('disconnect') }
    assert.equal(await check(late), false)
    delete log.respond
    log.read = () => new Response(null, { status: 503 })
    assert.equal(await run({ now: retry }), false)
    delete log.read
    assert.equal(await run({ now: retry + 300000 }), true)
    assert.equal(log.ai, 1)
    assert.equal(state.published[0].title, revised.title)
    assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH', 'PATCH'])
  })

  test(name + ' rechecks changed Blizzard references instead of replaying the old link blindly', async () => {
    const { log, check, queries, source, state } = await lateFixture(bot)
    log.respond = () => { throw Error('disconnect') }
    assert.equal(await check(late), false)
    delete log.respond
    source.sourceBlizzardLinks = [direct]
    assert.equal(await check(retry), true)
    assert.deepEqual(queries.at(-1), { channelId: newsChannel, links: [direct] })
    assert.equal(state.published[0].patchHint, undefined)
    assert.equal(log.ai, 0)
    assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
  })

  test(name + ' refuses foreign edits even after a late link lost its response', async () => {
    for (const change of [m => { m.embeds[0].description += ' вручную' }, m => { m.id = hook },
      m => { m.channel_id = patchChannel }, m => { m.webhook_id = messageId }]) {
      const { log, check, run } = await lateFixture(bot)
      log.respond = () => { throw Error('disconnect') }
      assert.equal(await check(late), false)
      delete log.respond
      change(log.message)
      assert.equal(await run({ now: retry }), false)
      assert.equal(log.writes.length, 2)
    }
  })

  test(name + ' edits only its own message and confirms the amended news before replacing the feed', async () => {
    const { run, log, storage, state, config } = await fixture(bot)
    if (!bot) Object.assign(config, botEnv)
    log.message.embeds[0].timestamp = new Date(article.date).toISOString().replace('Z', '000+00:00')
    log.message.embeds[0].image.width = 1200
    assert.equal(await run(), true)
    assert.equal((await storage.get('news')).published[0].title, revised.title)
    assert.equal(state.published[0].image, article.image)
    assert.equal((await storage.get('discord-news')).newsEdit, undefined)
    await run()
    assert.equal(log.ai, 1)
    assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
    const { body, url } = log.writes[1]
    assert.ok(url.endsWith('/messages/' + messageId))
    assert.equal(url.includes('/webhooks/'), !bot)
    assert.deepEqual(body.allowed_mentions, { parse: [] })
    assert.deepEqual(Object.keys(body).sort(), ['allowed_mentions', 'embeds'])
    assert.equal(body.embeds[0].url, newsCard(article).embeds[0].url)
  })

  test(name + ' verifies a lost edit response without another translation, post or edit', async () => {
    const { log, run, state } = await fixture(bot)
    log.respond = () => { throw Error('disconnect') }
    assert.equal(await run(), false)
    assert.equal(state.published[0].title, article.title)
    await run()
    assert.equal(log.reads.length, 1)
    assert.equal(await run({ now: now + 300000 }), true)
    assert.equal(log.ai, 1)
    assert.equal(log.reads.length, 2)
    assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
  })

  test(name + ' refuses another sender, changed content, destination, ID or article', async () => {
    for (const change of [{ id: hook }, { channel_id: patchChannel }, { content: 'edited' },
      bot ? { webhook_id: hook } : { webhook_id: messageId },
      { embeds: [{ ...newsCard(article).embeds[0], description: 'Вручную' }] },
      { embeds: [{ ...newsCard(article).embeds[0], url: 'https://www.wowhead.com/forever/ru/news/2' }] }]) {
      const { run, log, state } = await fixture(bot)
      Object.assign(log.message, change)
      assert.equal(await run(), false)
      assert.equal(log.writes.length, 1)
      assert.equal(state.published[0].title, article.title)
    }
  })
}

test('no revisions for stale, excluded, unsourced, unchanged or queued stories', async () => {
  const { config, run, log, sources, source, storage } = await fixture()
  await run({ now: now + 48 * 3600000 })
  await run({ sourceHash: () => 'first' })
  config.DISCORD_EXISTING_IDS = '1'
  await run()
  delete config.DISCORD_EXISTING_IDS
  sources.clear()
  await run()
  sources.set(article.id, { ...source, body: '' })
  await run()
  sources.set(article.id, { ...source, date: now + 1 })
  await run()
  sources.set(article.id, source)
  const delivery = await storage.get('discord-news')
  delivery.queue['2'] = { sending: true }
  await storage.put('discord-news', delivery)
  await run()
  assert.equal(log.ai, 0)
  assert.equal(log.writes.length, 1)
})

test('a removed sender never spends translation quota or routes edits to a replacement', async () => {
  for (const bot of [true, false]) {
    const { run, log, config } = await fixture(bot)
    if (bot) delete config.DISCORD_BOT_FROM
    else config.DISCORD_NEWS_WEBHOOK = config.DISCORD_NEWS_WEBHOOK.replace(hook, messageId)
    await run()
    assert.equal(log.ai, 0)
    assert.equal(log.writes.length, 1)
  }
})

test('legacy corrections require a precise baseline and do not touch unknown receipts by default', async () => {
  const { config, storage, run, log, state, fetcher } = await fixture(true)
  const delivery = await storage.get('discord-news')
  delivery.receipts[article.id] = { messageId, at: now }
  await storage.put('discord-news', delivery)
  await run()
  assert.equal(log.ai, 0)
  assert.equal(await reviseNewsCard(storage, config, state, article, { ...article, ...revised },
    { now, fetcher, senderId: application, previousCard: newsCard(article) }), true)
  assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
})

test('rate limiting on reads pauses both delivery and edits', async () => {
  const { log, storage, run } = await fixture(true)
  log.read = () => Response.json({ retry_after: 800 }, { status: 429 })
  assert.equal(await run(), false)
  assert.equal((await storage.get('discord-news')).retryAt, now + 800000)
  await run({ now: now + 600000 })
  assert.equal(log.reads.length, 1)
  assert.equal(log.writes.length, 1)
})

test('publisher denies invalid edit requests before any Discord call', async () => {
  const path = 'https://publisher.internal/channels/' + newsChannel + '/messages/'
  const card = newsCard(article)
  const body = { ...card, previousHash: '0'.repeat(64) }
  for (const [url, payload, config] of [[path, body], [path + messageId, card], [path + messageId, { ...body, embeds: [] }],
    [path + messageId, { ...body, pendingHash: 'invalid' }], [path + messageId, { ...body, pendingHash: ['0'.repeat(64)] }],
    [path + messageId, body, { ...privateEnv, DISCORD_BOT_FROM: '2999-01-01T00:00:00Z' }]]) {
    const response = await publishRequest(new Request(url, { method: 'PATCH', body: JSON.stringify(payload) }),
      config ?? privateEnv, () => assert.fail('Unexpected Discord call'))
    assert.ok(response.status >= 400)
  }
})

test('a revised live feed item consumes one translation and an existing receipt, with no repost', async () => {
  const { storage, log, config, fetcher } = await fixture(true)
  let calls = 0
  config.AI = { run: async () => {
    calls++
    return { response: revised.title + '\n' + revised.description + '\n- Рейд откроется в пятницу.' }
  } }
  config.PUBLISH_SINCE = start
  const transport = (url, opts) => url === 'https://www.wowhead.com/news/rss/forever'
    ? new Response('<rss><channel><item><title>Raid postponed to Friday</title>' +
      '<link>https://www.wowhead.com/news=1/story</link><pubDate>' + new Date(article.date).toUTCString() +
      '</pubDate><content:encoded><![CDATA[<p>On Wednesday only the dungeon opens. Raid opens Friday.</p>]]>' +
      '</content:encoded></item></channel></rss>')
    : fetcher(url, opts)
  let commit = 0
  storage.transaction = async fn => { commit++; return fn(storage) }
  for (const tick of [now, now + 300000]) {
    const cycle = await runNewsCycle(storage, config, transport, tick, () => tick)
    assert.deepEqual(cycle.discord, { sent: 0, queued: 0, uncertain: 0 })
  }
  assert.equal(commit, 1)
  assert.equal(calls, 1)
  assert.equal((await storage.get('news')).published[0].title, revised.title)
  assert.equal((await storage.get('news')).attempts, 1)
  assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
})

test('invalid translation cannot replace a delivered card and retries are bounded', async () => {
  const { run, log, state } = await fixture(true)
  await run({ translate: async () => ({ translation: revised, needsReview: true }) })
  await run({ now: now + 300000 })
  assert.equal(log.ai, 0)
  assert.equal(log.reads.length, 0)
  assert.equal(state.published[0].title, article.title)
})

const testIcon = '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:123456789012345677>'
const classIcon = '<:wow_bbbbbbbbbbbbbbbbbbbbbbbb:123456789012345678>'
const riptide = { classSlug: 'shaman', name: 'Быстрина', en: 'Riptide', texture: 'spell_nature_riptide' }
async function partialIcons(extra, catalog) {
  const f = await fixture(true, { ...article, description: 'Шаман. «Быстрина» лечит больше.', abilities: [riptide], ...extra }, catalog)
  const publisher = f.config.NEWS_PUBLISHER
  let lookups = 0
  f.config.NEWS_PUBLISHER = { fetch: (url, opts) => {
    if (url !== 'https://spell-emoji.internal/resolve') return publisher.fetch(url, opts)
    lookups++
    const codes = { classicon_shaman: classIcon, spell_nature_riptide: testIcon }
    return Response.json(JSON.parse(opts.body).filter(t => codes[t] && (t !== riptide.texture || f.log.ready)).map(t => [t, codes[t]]))
  } }
  const check = (stamp, options = {}) => f.run({ now: stamp, sourceHash: () => article.sourceHash, ...options })
  return { ...f, check, lookups: () => lookups }
}

test('a later emoji batch restores a confirmed post in place, without partial writes or a second model call', async () => {
  const { log, check, lookups } = await partialIcons()
  assert.equal(log.message.embeds[0].description.includes(testIcon), false)
  await check(now + 1)
  assert.equal(lookups(), 0)
  await check(late)
  assert.equal(lookups(), 1)
  assert.equal(log.writes.length, 1)
  log.ready = true
  log.respond = () => { throw Error('reply lost') }
  await check(late + 3600000)
  await check(late + 3900000)
  await check(late + 7200000)
  assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
  assert.equal(log.writes[1].url.endsWith(messageId), true)
  assert.ok(log.message.embeds[0].description.includes(testIcon))
  assert.ok(log.message.embeds[0].description.includes(classIcon))
  assert.equal(log.ai, 0)
  assert.equal(log.reads.length, 2)
  assert.equal(lookups(), 2)
})

test('icon-only recovery cannot overwrite changed text or retry unavailable images forever', async () => {
  const { log, check, lookups } = await partialIcons()
  for (let n = 1; n <= 6; n++) await check(now + n * 3600000)
  assert.equal(lookups(), 3)
  assert.equal(log.writes.length, 1)
  const other = await partialIcons()
  other.log.ready = true
  other.state.published[0].description = 'Шаман. «Быстрина» теперь наносит урон.'
  await other.check(late)
  assert.equal(other.log.writes.length, 1)
})

test('the last emoji retry can still succeed and reconcile a dropped reply', async () => {
  const { log, check } = await partialIcons()
  await check(late)
  await check(late + 3600000)
  log.ready = true
  log.respond = () => { throw Error('reply lost') }
  await check(late + 3 * 3600000)
  await check(late + 3 * 3600000 + 300000)
  assert.equal(log.reads.length, 2)
  assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
  assert.ok(log.message.embeds[0].description.includes(testIcon))
})

test('a late link and missing icons can both recover, regardless of which is ready first', async () => {
  for (const first of ['icons', 'link', 'both', 'linked']) {
    let linked = first === 'linked'
    const { log, check, source, lookups } = await partialIcons({ patchHint: hotfix }, () => linked ? { url: detail } : {})
    Object.assign(source, hotfix)
    linked = first === 'link' || first === 'both'
    log.ready = first !== 'link'
    await check(late)
    await check(late + 300000)
    if (first === 'link') {
      assert.equal(lookups(), 1)
      assert.ok(log.message.embeds[0].description.includes(detail))
    }
    linked = first === 'icons' || first === 'both'
    log.ready = true
    await check(late + 3600000)
    await check(late + 7200000)
    assert.ok(log.message.embeds[0].description.includes(testIcon), first)
    assert.equal(log.message.embeds[0].description.split(detail).length, 2, first)
    assert.equal(log.ai, 0)
    assert.equal(log.writes.filter(w => w.method === 'POST').length, 1)
  }
})

test('a delayed link never restarts the retry budget for unavailable icons', async () => {
  let linked = false
  const { log, check, source, lookups } = await partialIcons({ patchHint: hotfix }, () => linked ? { url: detail } : {})
  Object.assign(source, hotfix)
  await check(now + 300000)
  linked = true
  await check(late)
  for (let i = 1; i < 10; i++) await check(now + i * 3600000)
  assert.equal(lookups(), 3)
  assert.equal(log.message.embeds[0].description.split(detail).length, 2)
})

test('an offline spellbook can recover on a later check without changing the saved copy', async () => {
  const { log, check, state } = await partialIcons({ abilities: [], catalogIncomplete: true })
  log.ready = true
  const getAbilities = async (_, incomplete) => { incomplete(); return [] }
  await check(late, { getAbilities })
  assert.equal(log.writes.length, 1)
  await check(late + 3600000, { getAbilities: async () => [riptide] })
  assert.ok(log.message.embeds[0].description.includes(testIcon))
  assert.equal(log.writes.length, 2)
  assert.equal(state.published[0].catalogIncomplete, undefined)
  assert.equal(log.ai, 0)
})

test('Sol reviews a changed recognized source before one edit and never reposts it', async () => {
  const { storage, log, config, fetcher } = await fixture(true)
  Object.assign(config, { AI_EDITOR: 'true', NEWS_AI_PROVIDER: 'sol', OPENAI_API_KEY: 'test-only', PUBLISH_SINCE: start })
  storage.transaction = fn => fn(storage)
  let calls = 0
  const draft = { headline: 'В лаунчере появилась вкладка PTR', lead: 'Обновление на тестовые серверы пока не установили.', bullets: [] }
  const transport = (url, opts) => {
    if (url === 'https://www.wowhead.com/news/rss/forever') return new Response(
      '<rss><channel><item><title>New PTR option</title><link>https://www.wowhead.com/news=1/story</link>' +
      '<pubDate>' + new Date(article.date).toUTCString() + '</pubDate><content:encoded><![CDATA[<p>' +
      'PTR servers have not been updated yet. Blizzard is removing the Forever Beta and adding a new WoW: Forever PTR option.' +
      '</p>]]></content:encoded></item></channel></rss>')
    if (url !== 'https://api.openai.com/v1/responses') return fetcher(url, opts)
    const value = calls++ ? { verdict: 'OK', headline: '', lead: '', bullets: [] } : draft
    return Response.json({ status: 'completed', usage: { input_tokens: 300, output_tokens: 100 },
      output: [{ type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: JSON.stringify(value) }] }] })
  }
  for (const tick of [now, now + 300000]) await runNewsCycle(storage, config, transport, tick, () => tick)
  assert.equal(calls, 2)
  assert.deepEqual(log.writes.map(w => w.method), ['POST', 'PATCH'])
  assert.equal(log.writes[1].body.embeds[0].title, draft.headline)
})
