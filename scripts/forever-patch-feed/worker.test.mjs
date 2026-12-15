import assert from 'node:assert/strict'
import test from 'node:test'
import { articleIndex, extractArticle, FEED, formatPatch, NOTES, readArticle, readFeed, SITE } from './format.mjs'
import { sync, syncWithAlerts } from './worker.mjs'
import { editPatch, checkedCards, checkText } from './patch-editor.mjs'

const webhook = 'https://discord.com/api/v10/webhooks/123456789/local-test'
const webhookId = '123456789'
const day = 'Tue, 01 Dec 2026 12:00:00 GMT'
const old = 'Wed, 25 Nov 2026 12:00:00 GMT'
const patch = 'hotfix-2026-12-01'
const technical = '1.60.1.71139'
const guid = 'foreverchanges-' + patch
const week = Date.parse(day) + 60_000
const env = { DISCORD_WEBHOOK: webhook, DISCORD_CHANNEL_ID: '101', PUBLISH_SINCE: day }
const blizzardLast = 'https://us.forums.blizzard.com/en/wow/t/2403040/last.json'
const blizzardPost = 'https://us.forums.blizzard.com/en/wow/t/2403040/23'
const blizzardCutover = '2026-12-11T00:00:00Z'
const blizzardNow = Date.parse('2026-12-11T03:00:00Z')
const alertEnv = {
  DISCORD_ALERT_WEBHOOK: 'https://discord.com/api/v10/webhooks/7654321/officer-test',
  DISCORD_ALERT_CHANNEL_ID: '102',
  DISCORD_ALERT_GUILD_ID: '103',
}

function message(id, body, destination = env.DISCORD_CHANNEL_ID, hook = webhookId) {
  return Response.json({ id, channel_id: destination, webhook_id: hook, embeds: body?.embeds })
}

function item(anchor = patch, date = day, path = NOTES) {
  return `<item><title>Хотфикс, 1 декабря 2026 г.</title><guid isPermaLink="false">foreverchanges-${anchor}</guid>
    <link>${SITE}${path}#${anchor}</link><pubDate>${date}</pubDate></item>`
}

function rss(items) {
  return `<rss><channel>${items}</channel></rss>`
}

function entry(anchor, body) {
  return `<li id="${anchor}"><div class="bt-build-id"></div><div class="bt-build-body">${body}</div></li>`
}

function article(message = 'Эффект действует на 25% дольше.') {
  return entry(patch, `<p><a href="https://us.forums.blizzard.com/en/wow/t/1234/5">Blizzard</a></p>
    <section data-class="mage"><h3><img src="/icon/classicon_mage.jpg">Маг</h3>
    <ul class="pn-live-lines"><li><svg><title>Не выводится</title></svg><span>${message}</span></li></ul></section>`)
}

function harness() {
  const data = new Map()
  const writes = []
  const store = {
    get: async key => structuredClone(data.get(key)),
    put: async (key, value) => {
      const entries = typeof key === 'string' ? [[key, value]] : Object.entries(key)
      writes.push(entries.map(([name]) => name))
      for (const [name, entry] of entries) {
        data.set(name, structuredClone(entry))
      }
    },
    delete: async key => data.delete(key),
    list: async ({ prefix, startAfter, limit }) => new Map([...data].filter(([key]) =>
      key.startsWith(prefix) && (!startAfter || key > startAfter)).sort().slice(0, limit)
      .map(([key, entry]) => [key, structuredClone(entry)])),
  }
  const calls = []
  const alertCalls = []
  const requests = []
  let html = article()
  let pageStatus = 200
  const archives = new Map()
  const archiveStatuses = new Map()
  let xml = item() + item(technical, old, NOTES + '/page/2')
  let etag = 'v1'
  let nextId = 12345678901
  let post = body => message(String(nextId++), body)
  let patchResponse = () => new Response(null, { status: 204 })
  let metadata = id => Response.json({ id, channel_id: env.DISCORD_CHANNEL_ID })
  let describe = () => new Response(null, { status: 404 })
  let feedStatus = 200
  let blizzard = () => Response.json({ id: 2403040, post_stream: { stream: [31279005], posts: [{
    id: 31279005, topic_id: 2403040, post_number: 23, staff: true, post_type: 1,
    primary_group_name: 'community-manager', created_at: '2026-12-11T02:13:30.019Z',
    updated_at: '2026-12-11T02:13:30.019Z', cooked: '<p><strong>December 10, 2026</strong></p>',
  }] } })
  let blizzardRoute = () => undefined
  let alertChannel = alertEnv.DISCORD_ALERT_CHANNEL_ID
  let alertGuild = alertEnv.DISCORD_ALERT_GUILD_ID
  let alertPost = () => message('345', null, alertChannel, '7654321')
  const fetcher = async (url, options) => {
    requests.push(url)
    if (url === blizzardLast) return blizzard()
    if (url.startsWith('https://us.forums.blizzard.com/')) {
      const fixture = blizzardRoute(url)
      if (fixture) return fixture
    }
    if (url === FEED) return new Response(rss(xml), { status: feedStatus })
    if (url === SITE + NOTES) {
      if (pageStatus !== 200) return new Response(null, { status: pageStatus })
      if (options.headers?.['If-None-Match'] === etag) return new Response(null, { status: 304 })
      return new Response('<ol>' + html + '</ol>', { headers: { etag } })
    }
    if (url.startsWith(SITE + NOTES + '/page/')) {
      const number = url.split('/').at(-1)
      const status = archiveStatuses.get(number)
      if (status) return new Response(null, { status })
      const archive = archives.get(number)
      return archive ? new Response('<ol>' + archive + '</ol>') : new Response(null, { status: 404 })
    }
    if (url === alertEnv.DISCORD_ALERT_WEBHOOK) {
      return Response.json({ id: '7654321', channel_id: alertChannel, guild_id: alertGuild })
    }
    if (url === alertEnv.DISCORD_ALERT_WEBHOOK + '?wait=true') {
      alertCalls.push(JSON.parse(options.body))
      return alertPost()
    }
    const hook = url.match(/^https:\/\/discord\.com\/api\/v10\/webhooks\/(\d+)\/local-test(?=$|[/?])/)
    assert.ok(hook)
    if (options.method === 'GET' && !url.includes('/messages/')) return metadata(hook[1])
    const body = options.body instanceof FormData ? options.body.get('payload_json') : options.body
    calls.push({ url, ...options, multipart: options.body instanceof FormData, body: body && JSON.parse(body) })
    if (options.method === 'GET') return describe(url)
    return options.method === 'POST' ? post(calls.at(-1).body, hook[1]) : patchResponse(url)
  }
  return {
    calls, data, requests, alertCalls, writes, store, fetcher,
    setPage(value, revision = etag + 'x') { html = value; etag = revision },
    setPageStatus(value) { pageStatus = value },
    setArchive(value, number = '2') { archives.set(number, value) },
    setArchiveStatus(value, number = '2') { archiveStatuses.set(number, value) },
    setFeed(value) { xml = value },
    onPost(callback) { post = callback },
    onPatch(callback) { patchResponse = callback },
    onMetadata(callback) { metadata = callback },
    onDescribe(callback) { describe = callback },
    setFeedStatus(value) { feedStatus = value },
    onBlizzard(callback) { blizzard = callback },
    onBlizzardRoute(callback) { blizzardRoute = callback },
    setAlertChannel(value) { alertChannel = value },
    setAlertGuild(value) { alertGuild = value },
    onAlert(callback) { alertPost = callback },
    sync: (config, now = week) => sync({ ...env, ...config }, store, fetcher, now),
    monitored: (config, now = week) => syncWithAlerts({ ...env, ...alertEnv, ...config }, store, fetcher, now),
  }
}

test('English notes under Russian headings wait for translation on sends and edits', async () => {
  const worker = harness()
  worker.setPage(article('Blizzard: “Damage has been increased by 10%.”'))
  await assert.rejects(worker.sync(), /Russian translation/)
  assert.equal(worker.calls.length, 0)
  worker.setPage(article('Anara Chillwind: урон от Lunar Mark снижен на 4%.'))
  await worker.sync()
  worker.setPage(article('Правка босса. Health has been reduced.'))
  await assert.rejects(worker.sync(), /Russian translation/)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
  worker.setPage(article('Запас здоровья босса снижен.'))
  await worker.sync()
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'PATCH'])
})

test('a reviewed translation is tied to the exact section and never reused for a revised value', async () => {
  const worker = harness()
  const id = 'hotfix-2026-12-14'
  worker.setFeed(item(id))
  const text = 'Every changed item, before and now: the Items list of the December 14 client.'
  worker.setPage(entry(id, '<p>' + text + '</p>'))
  await worker.sync()
  assert.match(JSON.stringify(worker.calls[0].body), /Изменения рейдовой добычи за 14 декабря/)
  worker.setPage(entry(id, '<p>' + text.replace('14', '15') + '</p>'))
  await assert.rejects(worker.sync(), /Russian translation/)
  assert.equal(worker.calls.length, 1)
})

test('a regional release note keeps the EU exception and drops the talent calculator prompt only for the reviewed revision', async () => {
  const worker = harness()
  const id = 'hotfix-2026-12-15'
  worker.setFeed(item(id))
  const prompt = 'Попробуй эти изменения в деревьях талантов: Паладин, Жрец, Шаман, Воин.'
  worker.setPage(entry(id, '<p>Пока только в американских мирах, в европейских еще нет. ' + prompt + '</p>'))
  await worker.sync()
  const body = JSON.stringify(worker.calls[0].body)
  assert.match(body, /В Европе их ещё не включили/)
  assert.doesNotMatch(body, /Попробуй/)
  worker.setPage(entry(id, '<p>Изменения вступили в силу в Европе.</p>'))
  await worker.sync()
  assert.equal(worker.calls[1].method, 'PATCH')
  assert.match(JSON.stringify(worker.calls[1].body), /вступили в силу в Европе/)
})

test('the ability emoji cutover decorates new cards without rewriting existing messages', async () => {
  const worker = harness()
  const nextAnchor = 'hotfix-2026-12-02'
  const nextDate = 'Wed, 02 Dec 2026 12:00:00 GMT'
  const oldArticle = article('Базовое исцеление «Шока небес» изменено.')
  worker.setPage(oldArticle)
  assert.equal(await worker.sync(), 1)
  worker.setFeed(item() + item(nextAnchor, nextDate))
  worker.setPage(oldArticle + oldArticle.replace(patch, nextAnchor))
  const config = { PATCH_SPELL_ICONS_SINCE: '2026-12-02T00:00:00Z' }
  assert.equal(await worker.sync(config, Date.parse(nextDate) + 60_000), 1)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'POST'])
  assert.doesNotMatch(JSON.stringify(worker.calls[0].body), /<:wow_holy_shock:/u)
  assert.match(JSON.stringify(worker.calls[1].body), /<:wow_holy_shock:900000000000000009>/u)
})

test('Blizzard and game-data hotfixes on the same editorial date publish once each', async () => {
  const worker = harness()
  const anchor = 'hotfix-2026-12-10'
  worker.setFeed(item(anchor, 'Thu, 10 Dec 2026 12:00:00 GMT'))
  worker.setPage(entry(anchor, '<p>Изменения из игровых данных.</p>'))
  const options = { BLIZZARD_PUBLISH_SINCE: blizzardCutover }
  assert.equal(await worker.sync(options, blizzardNow), 2)
  assert.equal(await worker.sync(options, blizzardNow + 1), 0)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 2)
  assert.match(JSON.stringify(worker.calls.at(-1).body), /Хотфикс Blizzard/)
  assert.equal(worker.data.has('blizzardInbox:blizzard-hotfix-2403040-31279005'), false)
})

test('verified coverage of the exact Blizzard post suppresses the fallback card', async () => {
  const worker = harness()
  worker.setPage(entry(patch, `<p>Что говорит <a href="${blizzardPost}">список изменений Blizzard</a>:</p>` +
    '<section data-class="mage"><h3>Маг</h3><ul><li>Исправлено заклинание.</li></ul></section>'))
  const options = { BLIZZARD_PUBLISH_SINCE: blizzardCutover }
  assert.equal(await worker.sync(options, blizzardNow), 1)
  assert.equal(await worker.sync(options, blizzardNow + 1), 0)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 1)
})

test('a Blizzard outage cannot block a ForeverChanges delivery, or vice versa', async () => {
  const options = { BLIZZARD_PUBLISH_SINCE: blizzardCutover }
  const blizzardDown = harness()
  blizzardDown.onBlizzard(() => new Response(null, { status: 503 }))
  await assert.rejects(blizzardDown.sync(options, blizzardNow), /HTTP 503/)
  assert.equal(blizzardDown.calls.filter(call => call.method === 'POST').length, 1)
  const foreverChangesDown = harness()
  foreverChangesDown.setFeedStatus(503)
  await assert.rejects(foreverChangesDown.sync(options, blizzardNow), /HTTP 503/)
  assert.equal(foreverChangesDown.calls.filter(call => call.method === 'POST').length, 1)
  assert.match(JSON.stringify(foreverChangesDown.calls.at(-1).body), /Хотфикс Blizzard/)
})

test('waiting between rejected Blizzard sends preserves the officer failure streak', async () => {
  const worker = harness()
  const config = { BLIZZARD_PUBLISH_SINCE: blizzardCutover, EXISTING_GUID: guid }
  worker.onPost(() => new Response(null, { status: 400 }))
  for (let attempt = 0; attempt < 4; attempt++) {
    const now = blizzardNow + attempt * (3600_000 + 1000)
    await assert.rejects(worker.monitored(config, now), /HTTP 400/)
    for (const delay of [15, 30, 45]) await worker.monitored(config, now + delay * 60_000)
    assert.equal(worker.data.get('alert:health').failures, Math.min(3, attempt + 1))
    assert.equal(worker.alertCalls.length, Number(attempt >= 2))
  }
  worker.onPost(body => message('23456789012', body))
  assert.equal(await worker.monitored(config, blizzardNow + 4 * (3600_000 + 1000)), 1)
  assert.equal(worker.data.get('alert:health').failures, 0)
})

test('a same-day standalone Blizzard post is merged only when its scoped changes are covered', async t => {
  const section = '<p><strong>Barrow Deeps</strong></p><ul>' +
    '<li>Poison Spray damage reduced by 12%.</li><li>Frost Breath damage reduced by 10%.</li></ul>'
  const date = '2026-12-11T01:00:00Z'
  const common = { staff: true, post_type: 1, primary_group_name: 'community-manager', created_at: date, updated_at: date }
  const topic = { id: 2446356, category_id: 347, title: 'WoW: Forever Raid Adjustments - December 10' }
  for (const unique of [false, true]) {
    await t.test(unique ? 'publish a unique reward notice' : 'skip the fully covered standalone post', async () => {
      const worker = harness()
      worker.onBlizzard(() => Response.json({ id: 2403040, category_id: 352, post_stream: { stream: [31279005], posts: [{
        ...common, id: 31279005, topic_id: 2403040, post_number: 23,
        cooked: '<p><strong>December 10, 2026</strong></p><p><strong>Dungeons and Raids</strong></p>' + section,
      }] } }))
      worker.onBlizzardRoute(url => {
        if (url.includes('/search.json?')) return Response.json({ topics: [topic] })
        if (url.endsWith('/2446356/1.json')) return Response.json({ ...topic, post_stream: { posts: [{
          ...common, id: 9999, topic_id: topic.id, post_number: 1,
          cooked: section + (unique ? '<p>The raid quest currently grants no reward.</p>' : ''),
        }] } })
      })
      const config = { BLIZZARD_PUBLISH_SINCE: blizzardCutover, BLIZZARD_STANDALONE_SINCE: blizzardCutover, EXISTING_GUID: guid }
      assert.equal(await worker.sync(config, blizzardNow), unique ? 2 : 1)
      assert.equal(await worker.sync(config, blizzardNow + 15 * 60_000), 0)
      assert.equal(worker.calls.filter(call => call.method === 'POST').length, unique ? 2 : 1)
    })
  }
})

test('a separate announcement survives a rate limit and disappearance from search results', async () => {
  const worker = harness()
  const topic = { id: 2446356, category_id: 347, title: 'WoW: Forever Raid Adjustments - December 11' }
  const date = '2026-12-11T01:00:00Z'
  let visible = true
  worker.onBlizzard(() => Response.json({ id: 2403040, category_id: 352, post_stream: { stream: [31279005], posts: [{
    id: 31279005, topic_id: 2403040, post_number: 23, staff: true, post_type: 1, primary_group_name: 'community-manager',
    created_at: date, updated_at: date, cooked: '<p><strong>December 10, 2026</strong></p>',
  }] } }))
  worker.onBlizzardRoute(url => {
    if (url.includes('/search.json?')) return Response.json({ topics: visible ? [topic] : [] })
    if (url.endsWith('/2446356/1.json')) return Response.json({ ...topic, post_stream: { posts: [{
      id: 9999, topic_id: topic.id, post_number: 1, staff: true, post_type: 1, primary_group_name: 'community-manager',
      created_at: date, updated_at: date, cooked: '<p>Raid quest update.</p>',
    }] } })
  })
  worker.onPost(() => Response.json({ retry_after: 1800 }, { status: 429 }))
  const config = { BLIZZARD_PUBLISH_SINCE: blizzardCutover, BLIZZARD_STANDALONE_SINCE: blizzardCutover, EXISTING_GUID: guid }
  await assert.rejects(worker.sync(config, blizzardNow), /HTTP 429/)
  assert.ok(worker.data.has('blizzardInbox:blizzard-hotfix-2446356-9999'))
  visible = false
  assert.equal(await worker.sync(config, blizzardNow + 15 * 60_000), 0)
  let messageId = 23456789012
  worker.onPost(body => message(String(messageId++), body))
  assert.equal(await worker.sync(config, blizzardNow + 31 * 60_000), 2)
  assert.ok(worker.data.get('patch:blizzard-hotfix-2446356-9999').hash)
  assert.equal(worker.data.has('blizzardInbox:blizzard-hotfix-2446356-9999'), false)
})

test('expensive Blizzard lookups leave room to publish an ordinary ForeverChanges patch', async () => {
  const worker = harness()
  const known = [2403050, 2403051, 2403052]
  worker.data.set('blizzardTopics', known.map(id => ({ id, seen: blizzardNow })))
  const posts = id => Array.from({ length: 45 }, (_, index) => ({
    id: id * 100 + index, topic_id: id, post_number: index + 1,
    created_at: '2026-12-11T01:00:00Z', staff: false,
  }))
  const tail = id => Response.json({ id, category_id: 352,
    post_stream: { stream: posts(id).map(post => post.id), posts: posts(id).slice(-5) } })
  worker.onBlizzard(() => tail(2403040))
  worker.onBlizzardRoute(href => {
    const url = new URL(href)
    if (url.pathname.endsWith('/l/latest.json')) return Response.json({ topic_list: { topics: [] } })
    const [, id, endpoint] = /\/(\d+)\/(last|posts)\.json$/u.exec(url.pathname) ?? []
    if (endpoint === 'last') return tail(Number(id))
    if (endpoint === 'posts') {
      const requested = new Set(url.searchParams.getAll('post_ids[]').map(Number))
      return Response.json({ post_stream: { posts: posts(Number(id)).filter(post => requested.has(post.id)) } })
    }
  })
  const config = { BLIZZARD_PUBLISH_SINCE: blizzardCutover, BLIZZARD_DISCOVER_TOPICS: 'true' }
  await assert.rejects(worker.sync(config, blizzardNow), /Blizzard lookup budget exhausted/)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 1)
  assert.ok(worker.data.get('patch:' + guid).hash)
})

test('an official pending post can be retried after the discovery window with Blizzard offline', async () => {
  const worker = harness()
  const officialGuid = 'blizzard-hotfix-2403040-31279005'
  const base = { BLIZZARD_PUBLISH_SINCE: blizzardCutover, EXISTING_GUID: guid }
  worker.onPost(() => { throw new Error('test network uncertainty') })
  await assert.rejects(worker.sync(base, blizzardNow), /Discord POST connection failed/)
  assert.equal(worker.data.get('patch:' + officialGuid).pending, 1)
  assert.ok(worker.data.has('blizzardInbox:' + officialGuid))
  worker.onBlizzard(() => new Response(null, { status: 503 }))
  worker.onPost(body => message('23456789012', body))
  const options = { ...base, DISCORD_RECOVERY: JSON.stringify({
    id: 'retry-blizzard', guid: officialGuid, part: 1, action: 'retry',
  }) }
  await assert.rejects(worker.sync(options, blizzardNow + 15 * 86400_000), /Blizzard|HTTP 503/)
  assert.deepEqual(worker.data.get('patch:' + officialGuid).ids, ['23456789012'])
  assert.equal(worker.data.has('blizzardInbox:' + officialGuid), false)
})

test('layout cutover preserves existing posts and still publishes future corrections', async () => {
  const worker = harness()
  assert.equal(await worker.sync(), 1)
  const options = { PATCH_EDITORIAL_SINCE: new Date(week + 1).toISOString() }
  assert.equal(await worker.sync(options, week + 2), 0)
  assert.equal(worker.calls.filter(call => call.method === 'PATCH').length, 0)
  worker.setFeed(item().replace('Хотфикс, 1', 'Уточнённый хотфикс, 1'))
  assert.equal(await worker.sync(options, week + 3), 1)
  assert.match(JSON.stringify(worker.calls.at(-1).body), /Уточнённый хотфикс/)
  worker.setPage(article('Эффект действует на 30% дольше.'))
  assert.equal(await worker.sync(options, week + 4), 1)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 1)
  assert.match(JSON.stringify(worker.calls.at(-1).body), /30%/)
})

for (const [mode, time, options] of [
  ['cutover', week, { PATCH_EDITORIAL_SINCE: new Date(week + 1).toISOString() }],
  ['age', week + 86400_000, {}],
]) test('a late source expansion cannot append archive parts after newer posts: ' + mode, async () => {
  const worker = harness()
  await worker.sync()
  await worker.sync(options, time + 2)
  worker.setPage(article('Дополнительное описание. '.repeat(400)), 'expanded')
  await worker.sync(options, time + 3)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
  assert.ok(worker.data.get('patch:' + guid).hash)
  worker.setPage(article('Эффект действует на 30% дольше.'), 'short')
  await worker.sync(options, time + 4)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'PATCH'])
})

test('a confirmed post removes its text in the same storage write as its receipt', async () => {
  const worker = harness()
  const inboxKey = 'inbox:' + guid
  const patchKey = 'patch:' + guid
  worker.onPost(body => {
    assert.ok(worker.data.get(inboxKey).article)
    return message('123', body)
  })
  assert.equal(await worker.sync(), 1)
  assert.deepEqual(worker.data.get(patchKey).ids, ['123'])
  assert.ok(worker.data.get(patchKey).hash)
  assert.equal(worker.data.get(inboxKey).article, undefined)
  assert.equal(worker.data.get(inboxKey).articleVersion, undefined)
  assert.deepEqual(worker.writes.findLast(keys => keys.includes(patchKey)), [patchKey, inboxKey])

  worker.setPage(article('Свежая правка.'), 'new')
  assert.equal(await worker.sync(), 1)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'PATCH'])
  assert.equal(worker.data.get(inboxKey).article, undefined)
})

test('partial delivery keeps text until all parts are confirmed, including a retry', async () => {
  const worker = harness()
  const inboxKey = 'inbox:' + guid
  const patchKey = 'patch:' + guid
  worker.setPage(article('Длинное изменение. '.repeat(400)))
  worker.onPost(body => worker.calls.length === 1 ? message('123', body) : new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  assert.deepEqual(worker.data.get(patchKey).ids, ['123'])
  assert.ok(worker.data.get(inboxKey).article)
  let nextId = 124
  worker.onPost(body => message(String(nextId++), body))
  assert.equal(await worker.sync(), 1)
  assert.ok(worker.data.get(patchKey).ids.length >= 2)
  assert.equal(worker.data.get(inboxKey).article, undefined)
  assert.equal(worker.calls.some(call => call.method === 'PATCH' || call.method === 'DELETE'), false)
})

test('legacy confirmed snapshots are removed on a 304, and expired queue entries keep delivery history', async () => {
  const worker = harness()
  const inboxKey = 'inbox:' + guid
  const patchKey = 'patch:' + guid
  assert.equal(await worker.sync(), 1)
  const receipt = structuredClone(worker.data.get(patchKey))
  worker.data.set(inboxKey, { ...worker.data.get(inboxKey), article: { legacy: true }, articleVersion: 4 })
  assert.equal(await worker.sync(), 0)
  assert.equal(worker.data.get(inboxKey).article, undefined)
  assert.deepEqual(worker.data.get(patchKey), receipt)
  const expired = Date.parse(day) + 15 * 24 * 60 * 60_000
  assert.equal(await worker.sync({}, expired), 0)
  assert.equal(worker.data.has(inboxKey), false)
  assert.deepEqual(worker.data.get(patchKey), receipt)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
})

test('an old pending delivery keeps its queued text beyond the recheck window', async () => {
  const worker = harness()
  worker.onPost(() => { throw new Error('test network disconnect') })
  await assert.rejects(worker.sync(), /connection failed/)
  const expired = Date.parse(day) + 15 * 24 * 60 * 60_000
  assert.equal(await worker.sync({}, expired), 0)
  assert.ok(worker.data.get('inbox:' + guid).article)
  assert.equal(worker.data.get('patch:' + guid).pending, 1)
  assert.equal(worker.calls.length, 1)
})

test('only three consecutive failures open an alert, and recovery rearms the threshold', async () => {
  const worker = harness()
  const empty = { EXISTING_GUID: guid }
  assert.equal(await worker.monitored(empty), 0)
  worker.setFeedStatus(503)
  await assert.rejects(worker.monitored(empty), /HTTP 503/)
  await assert.rejects(worker.monitored(empty), /HTTP 503/)
  worker.setFeedStatus(200)
  assert.equal(await worker.monitored(empty), 0)
  assert.equal(worker.alertCalls.length, 0)
  worker.setFeedStatus(503)
  for (let i = 0; i < 5; i++) await assert.rejects(worker.monitored(empty), /HTTP 503/)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /3 проверки/)
  assert.deepEqual(worker.alertCalls[0].allowed_mentions, { parse: [] })
  assert.equal(worker.alertCalls[0].flags, 4100)
  worker.setFeedStatus(200)
  assert.equal(await worker.monitored(empty), 0)
  worker.setFeedStatus(503)
  for (let i = 0; i < 3; i++) await assert.rejects(worker.monitored(empty), /HTTP 503/)
  assert.equal(worker.alertCalls.length, 2)
})

test('an uncertain publication alerts on the same tick and never repeats without a new attempt', async () => {
  const worker = harness()
  worker.onPost(() => { throw new Error('test network disconnect') })
  await assert.rejects(worker.monitored(), /connection failed/)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /мог принять сообщение/)
  assert.match(worker.alertCalls[0].content, new RegExp(guid))
  assert.equal(await worker.monitored(), 0)
  assert.equal(worker.alertCalls.length, 1)
  assert.equal(worker.data.get('patch:' + guid).pendingAlerted, true)
  assert.equal(worker.data.has('alert:pending:' + guid), false)
  const retry = JSON.stringify({ id: 'retry-one', guid, part: 1, action: 'retry' })
  await assert.rejects(worker.monitored({ DISCORD_RECOVERY: retry }), /connection failed/)
  assert.equal(worker.alertCalls.length, 2)
})

test('a malformed officer webhook does not interrupt the main failure streak', async () => {
  const worker = harness()
  worker.setFeedStatus(503)
  for (let i = 0; i < 2; i++) {
    await assert.rejects(worker.monitored({ DISCORD_ALERT_WEBHOOK: 'invalid' }), /HTTP 503/)
  }
  assert.equal(worker.data.get('alert:health')?.failures, 2)
  assert.equal(worker.alertCalls.length, 0)
  await assert.rejects(worker.monitored(), /HTTP 503/)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /3 проверки/)
})

test('an absent quarantined entry preserves the streak until observed failing again', async () => {
  const worker = harness()
  assert.equal(await worker.monitored(), 1)
  const other = item(technical, old, NOTES + '/page/2')
  const conflicting = item() + item().replace('Хотфикс, 1 декабря 2026 г.', 'Противоречащий заголовок') + other
  worker.setFeed(conflicting)
  assert.equal(await worker.monitored(), 0)
  assert.equal(worker.data.get('alert:health').failures, 1)
  worker.setFeed(other)
  assert.equal(await worker.monitored(), 0)
  assert.equal(await worker.monitored(), 0)
  assert.equal(worker.data.get('alert:health').failures, 1)
  assert.equal(worker.alertCalls.length, 0)
  worker.setFeed(conflicting)
  assert.equal(await worker.monitored(), 0)
  assert.equal(await worker.monitored(), 0)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /3 проверки/)
})

test('waiting between failed edits does not count towards the officer alert', async () => {
  const worker = harness()
  assert.equal(await worker.monitored(), 1)
  worker.setPage(article('Обновлено: 15%.'))
  worker.onPatch(() => new Response(null, { status: 500 }))

  await assert.rejects(worker.monitored(), /HTTP 500/)
  assert.equal(await worker.monitored({}, week + 15 * 60_000), 0)
  assert.equal(await worker.monitored({}, week + 30 * 60_000 - 1000), 0)
  assert.equal(worker.data.get('alert:health').failures, 1)
  assert.equal(worker.alertCalls.length, 0)

  await assert.rejects(worker.monitored({}, week + 31 * 60_000), /HTTP 500/)
  assert.equal(worker.alertCalls.length, 0)
  await assert.rejects(worker.monitored({}, week + 62 * 60_000), /HTTP 500/)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /3 проверки/)

  worker.onPatch(() => new Response(null, { status: 204 }))
  assert.equal(await worker.monitored({}, week + 93 * 60_000), 1)
  assert.equal(worker.data.get('alert:health').failures, 0)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 1)
  assert.equal(worker.alertCalls.length, 1)
})

test('an immediate pending alert cannot suppress a continued three-check outage', async () => {
  const worker = harness()
  worker.onPost(() => { throw new Error('test network disconnect') })
  await assert.rejects(worker.monitored(), /connection failed/)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /мог принять сообщение/)
  worker.setFeedStatus(503)
  await assert.rejects(worker.monitored(), /HTTP 503/)
  assert.equal(worker.alertCalls.length, 1)
  await assert.rejects(worker.monitored(), /HTTP 503/)
  assert.equal(worker.alertCalls.length, 2)
  assert.match(worker.alertCalls[1].content, /3 проверки/)
  await assert.rejects(worker.monitored(), /HTTP 503/)
  assert.equal(worker.alertCalls.length, 2)
})

test('one alert can report pending delivery and an outage threshold on the same tick', async () => {
  const worker = harness()
  worker.setFeedStatus(503)
  await assert.rejects(worker.monitored(), /HTTP 503/)
  await assert.rejects(worker.monitored(), /HTTP 503/)
  worker.setFeedStatus(200)
  worker.onPost(() => { throw new Error('test network disconnect') })
  await assert.rejects(worker.monitored(), /connection failed/)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /3 проверки/)
  assert.match(worker.alertCalls[0].content, /мог принять сообщение/)
})

test('a definite alert channel rejection retries, an unknown alert response keeps the one-shot reservation', async () => {
  const worker = harness()
  worker.onPost(() => { throw new Error('publication disconnect') })
  worker.onAlert(() => Response.json({ retry_after: 3600 }, { status: 429 }))
  await assert.rejects(worker.monitored(), /connection failed/)
  assert.equal(worker.alertCalls.length, 1)
  assert.equal(worker.data.get('patch:' + guid).pendingAlerted, undefined)
  assert.equal(await worker.monitored({}, week + 3599000), 0)
  assert.equal(worker.alertCalls.length, 1)
  worker.onAlert(() => { throw new Error('alert disconnect') })
  assert.equal(await worker.monitored({}, week + 3601000), 0)
  assert.equal(worker.alertCalls.length, 2)
  assert.equal(worker.data.get('patch:' + guid).pendingAlerted, true)
  assert.equal(await worker.monitored({}, week + 3602000), 0)
  assert.equal(worker.alertCalls.length, 2)
})

test('officer Retry-After starts after main work and the officer rejection', async t => {
  const worker = harness()
  let clock = week
  t.mock.method(Date, 'now', () => clock)
  worker.onPost(() => {
    clock += 50_000
    throw new Error('publication disconnect')
  })
  worker.onAlert(() => {
    clock += 120_000
    return Response.json({ retry_after: 60 }, { status: 429 })
  })
  await assert.rejects(worker.monitored(), /connection failed/)
  assert.equal(worker.data.get('alert:health').retryAt, week + 230_000)
  worker.onAlert(() => message('345', null, alertEnv.DISCORD_ALERT_CHANNEL_ID, '7654321'))
  clock = week + 229_000
  assert.equal(await worker.monitored({}, clock), 0)
  assert.equal(worker.alertCalls.length, 1)
  clock = week + 230_000
  assert.equal(await worker.monitored({}, clock), 0)
  assert.equal(worker.alertCalls.length, 2)
})

const newsHealth = { EXISTING_GUID: guid, GUILD_CATALOG: 'true', DISCORD_NEWS_HEALTH: 'true', DISCORD_NEWS_CHANNEL_ID: '104' }

test('officer news signal distinguishes a quiet feed, lost heartbeat and a blocked delivery', async t => {
  t.mock.method(Date, 'now', () => week)
  const worker = harness()
  await worker.monitored(newsHealth)
  worker.data.set('guild:news', { items: [], at: week, blocked: false })
  const boundary = week + 30 * 60_000
  await worker.monitored(newsHealth, boundary)
  assert.equal(worker.alertCalls.length, 0)
  await worker.monitored(newsHealth, boundary + 1)
  await worker.monitored(newsHealth, boundary + 2)
  assert.equal(worker.alertCalls.length, 1)
  const [notice] = worker.alertCalls
  assert.match(notice.content, /Wowhead.*30 минут.*\nhttps:\/\/discord.com\/channels\/103\/104$/)
  assert.deepEqual(notice.allowed_mentions, { parse: [] })
  assert.equal(notice.flags, 4100)
  worker.data.set('guild:news', { at: boundary, blocked: false })
  await worker.monitored(newsHealth, boundary + 3)
  worker.data.set('guild:news', { at: boundary, blocked: true })
  await worker.monitored(newsHealth, boundary + 4)
  await worker.monitored(newsHealth, boundary + 5)
  assert.equal(worker.alertCalls.length, 2)
  assert.match(worker.alertCalls[1].content, /Публикация новостей Wowhead/)
  assert.equal(worker.data.get('alert:health')?.alerted, undefined)
})

test('news officer retry shares webhook cooldown but leaves patch reservations alone', async t => {
  t.mock.method(Date, 'now', () => week)
  const worker = harness()
  worker.data.set('guild:news', { at: week, blocked: true })
  worker.onAlert(() => Response.json({ retry_after: 60 }, { status: 429 }))
  await worker.monitored(newsHealth)
  worker.onAlert(() => message('345', null, alertEnv.DISCORD_ALERT_CHANNEL_ID, '7654321'))
  const config = { ...newsHealth, DISCORD_ALERT_TEST: 'smoke-test' }
  await worker.monitored(config, week + 59_999)
  assert.equal(worker.alertCalls.length, 1)
  await worker.monitored(config, week + 60_000)
  assert.equal(worker.alertCalls.length, 3)
  assert.match(worker.alertCalls[1].content, /Тест служебного сигнала/)
  assert.match(worker.alertCalls[2].content, /Wowhead/)
})

test('a mismatched officer webhook never posts, and a quiet smoke check is sent once after fixing it', async () => {
  const worker = harness()
  const config = { EXISTING_GUID: guid, DISCORD_ALERT_TEST: 'smoke-test' }
  worker.setAlertChannel('999')
  assert.equal(await worker.monitored(config), 0)
  assert.equal(worker.alertCalls.length, 0)
  worker.setAlertChannel(alertEnv.DISCORD_ALERT_CHANNEL_ID)
  assert.equal(await worker.monitored(config), 0)
  assert.equal(await worker.monitored(config), 0)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /Тест служебного сигнала/)
})

test('the officer webhook must belong to the configured guild', async () => {
  const worker = harness()
  const config = { EXISTING_GUID: guid, DISCORD_ALERT_TEST: 'smoke-test' }
  worker.setAlertGuild('999')
  assert.equal(await worker.monitored(config), 0)
  assert.equal(worker.alertCalls.length, 0)
  worker.setAlertGuild(alertEnv.DISCORD_ALERT_GUILD_ID)
  assert.equal(await worker.monitored(config), 0)
  assert.equal(worker.alertCalls.length, 1)
})

test('a pending index survives a crash window and is usable while the source is down', async () => {
  const worker = harness()
  worker.data.set('patch:' + guid, { ids: [], pending: 1 })
  worker.data.set('alert:pending:' + guid, { guid, part: 1 })
  worker.setFeedStatus(503)
  await assert.rejects(worker.monitored(), /HTTP 503/)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /часть 1/)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 0)
})

test('one unresolved officer acknowledgement cannot delay an unrelated pending notification', async () => {
  const worker = harness()
  const events = Array.from({ length: 6 }, (_, index) => 'foreverchanges-pending-' + index)
  for (const [index, event] of events.entries()) {
    worker.data.set('patch:' + event, { ids: [], pending: 1, pendingAlerted: index < 5 })
    worker.data.set('alert:pending:' + event, { guid: event, part: 1 })
  }
  const config = { EXISTING_GUID: guid }
  assert.equal(await worker.monitored(config), 0)
  assert.equal(worker.alertCalls.length, 1)
  assert.match(worker.alertCalls[0].content, /foreverchanges-pending-5/)
  assert.doesNotMatch(worker.alertCalls[0].content, /foreverchanges-pending-[0-4]/)
  assert.equal(await worker.monitored(config), 0)
  assert.equal(worker.alertCalls.length, 1)
})

test('build notes and paginated RSS links are accepted', () => {
  const articles = article() + entry(technical, '<p>Сборка клиента.</p><details><p class="bt-items-note">Предметы прежние.</p></details>')
  const index = articleIndex(articles)
  const notes = readArticle(extractArticle(articles, index.get(technical)))
  assert.deepEqual(notes.sections[0].lines, ['Сборка клиента.', 'Предметы прежние.'])
  const [record] = readFeed(rss(item(technical, old, NOTES + '/page/2')))
  assert.equal(record.anchor, technical)
  assert.throws(() => readFeed(rss(item().replace(SITE, 'https://example.com'))), /Unexpected/)
})

test('a new patch posts once, then source revisions edit its Discord message', async () => {
  const worker = harness()
  assert.equal(await worker.sync(), 1)
  assert.equal(await worker.sync(), 0)
  const first = worker.calls[0]
  assert.equal(first.url, webhook + '?wait=true')
  assert.equal(first.body.flags, 4096)
  assert.deepEqual(first.body.allowed_mentions, { parse: [] })
  assert.equal(first.body.embeds[1].color, 0x3fc7eb)
  assert.equal(first.body.embeds[1].author.icon_url, SITE + '/icon/classicon_mage.jpg')
  assert.doesNotMatch(first.body.embeds[1].description, /Не выводится/)
  assert.match(first.body.embeds[0].description, /ForeverChanges.*Blizzard/)
  worker.setPage(article('Эффект действует на 15% дольше.'))
  assert.equal(await worker.sync(), 1)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'PATCH'])
  assert.equal(worker.calls[1].url, webhook + '/messages/12345678901')
  assert.match(worker.calls[1].body.embeds[1].description, /15%/)
})

test('cutover skips the manually published reference patch and older entries', async () => {
  const worker = harness()
  assert.equal(await worker.sync({ EXISTING_GUID: guid }), 0)
  assert.equal(worker.calls.length, 0)
})

test('a future patch waits until its publication time even if it scrolls out of RSS', async () => {
  const worker = harness()
  const future = new Date(week + 60_000)
  worker.setFeed(item(patch, future.toUTCString()))
  assert.equal(await worker.monitored(), 0)
  assert.equal(worker.data.get('inbox:' + guid).entry.date, +future)
  assert.equal(worker.requests.includes(SITE + NOTES), false)
  assert.equal(worker.calls.length, 0)
  assert.equal(worker.alertCalls.length, 0)

  worker.setFeed(item(technical, old))
  assert.equal(await worker.sync({}, +future - 1), 0)
  assert.equal(await worker.sync({}, +future), 1)
  assert.equal(await worker.sync({}, +future + 1), 0)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
})

test('a published patch stays visible while a corrected publication date lies in the future', async () => {
  const worker = harness()
  assert.equal(await worker.sync(), 1)
  const future = new Date(week + 60_000)
  worker.setFeed(item(patch, future.toUTCString()))
  worker.setPage(article('Следующая редакция текста.'))
  assert.equal(await worker.sync({}, +future - 1), 0)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
  assert.equal(await worker.sync({}, +future), 1)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'PATCH'])
  assert.match(worker.calls.at(-1).body.embeds[1].description, /Следующая редакция/)
})

test('a webhook for a different channel fails before sending', async () => {
  const worker = harness()
  await assert.rejects(worker.sync({ DISCORD_CHANNEL_ID: '987654321' }), /different channel/)
  assert.equal(worker.calls.length, 0)
})

test('a webhook moved after verification is checked again before an eligible patch is sent', async () => {
  const worker = harness()
  await worker.sync({ EXISTING_GUID: guid })
  worker.onMetadata(id => Response.json({ id, channel_id: '999' }))
  await assert.rejects(worker.sync(), /different channel/)
  assert.equal(worker.calls.length, 0)
})

test('a move after the run starts is intercepted immediately before POST', async () => {
  const worker = harness()
  let checks = 0
  worker.onMetadata(id => Response.json({ id, channel_id: ++checks === 1 ? env.DISCORD_CHANNEL_ID : '999' }))
  await assert.rejects(worker.sync(), /different channel/)
  assert.equal(worker.data.get('patch:' + guid), undefined)
  assert.equal(worker.calls.length, 0)
})

test('an accepted POST with the wrong destination remains pending', async () => {
  const worker = harness()
  worker.onPost(body => message('123', body, '999'))
  await assert.rejects(worker.sync(), /did not confirm/)
  assert.equal(worker.data.get('patch:' + guid).pending, 1)
  assert.equal(worker.data.get('patch:' + guid).pendingReceipt, '123')
  assert.equal(await worker.sync(), 0)
  assert.equal(worker.calls.length, 1)
})

test('a legacy patch stays associated with the previous webhook after replacement', async () => {
  const worker = harness()
  worker.data.set('destination', { hookId: webhookId, channelId: env.DISCORD_CHANNEL_ID })
  worker.data.set('patch:' + guid, { ids: ['123'], hash: 'old-format' })
  const next = 'hotfix-2026-12-03'
  worker.setFeed(item(next) + item())
  worker.setPage(entry(next, '<p>Следующее обновление.</p>') + article())
  worker.onPost((body, hook) => message('1234', body, env.DISCORD_CHANNEL_ID, hook))
  assert.equal(await worker.sync({ DISCORD_WEBHOOK: webhook.replace(webhookId, '987654321') }), 1)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
  assert.equal(worker.data.get('patch:' + guid).hookId, webhookId)
})

test('webhook replacement drops the snapshot when retiring a partly delivered patch', async () => {
  const worker = harness()
  const patchKey = 'patch:' + guid
  const inboxKey = 'inbox:' + guid
  worker.setPage(article('Длинное изменение. '.repeat(400)))
  worker.onPost(body => worker.calls.length === 1 ? message('123', body) : new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  assert.ok(worker.data.get(inboxKey).article)
  assert.equal(await worker.sync({ DISCORD_WEBHOOK: webhook.replace(webhookId, '987654321') }), 0)
  assert.deepEqual(worker.data.get(patchKey).ids, ['123'])
  assert.equal(worker.data.get(patchKey).retired, true)
  assert.equal(worker.data.get(inboxKey).article, undefined)
  assert.equal(worker.data.get(inboxKey).articleVersion, undefined)
  assert.deepEqual(worker.writes.findLast(keys => keys.includes(patchKey)), [patchKey, inboxKey])
  assert.equal(worker.calls.length, 2)
})

test('authorized technical article is found on its archive page', async () => {
  const worker = harness()
  worker.setArchive(entry(technical, '<p>Сборка клиента.</p>'))
  assert.equal(await worker.sync({ PUBLISH_SINCE: old, ONLY_GUID: 'foreverchanges-' + technical }), 1)
  assert.match(worker.calls[0].body.embeds[0].description, /Сборка клиента/)
})

test('a removed preferred archive does not prevent finding the patch on another page', async () => {
  const worker = harness()
  worker.setFeed(item(technical, old, NOTES + '/page/3'))
  worker.setArchive(entry(technical, '<p>Сборка клиента.</p>'))
  assert.equal(await worker.sync({ PUBLISH_SINCE: old }), 1)
})

test('a bounded request burst resumes from the durable inbox without ambiguous pending state', async () => {
  const worker = harness()
  const patches = Array.from({ length: 44 }, (_, index) => 'hotfix-2026-12-01-' + index)
  worker.setFeed(patches.map(anchor => item(anchor)).join(''))
  worker.setPage(patches.map(anchor => entry(anchor, '<p>Обновление клиента.</p>')).join(''))
  assert.equal(await worker.sync(), 18)
  assert.equal(worker.requests.length, 40)
  assert.ok([...worker.data.values()].every(value => !value?.pending))
  worker.setFeed(item(technical, old))
  assert.equal(await worker.sync(), 18)
  assert.equal(await worker.sync(), 8)
  assert.equal(await worker.sync(), 0)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, patches.length)
})

test('a permanently rejected payload backlog does not starve a healthy patch', async () => {
  const worker = harness()
  const rejected = Array.from({ length: 18 }, (_, index) =>
    'hotfix-2026-12-01-invalid-' + String(index).padStart(2, '0'))
  const healthy = 'hotfix-2026-12-02-valid'
  worker.setFeed([healthy, ...rejected.slice().reverse()].map(anchor => item(anchor)).join(''))
  worker.setPage([...rejected, healthy].map(anchor => entry(anchor, '<p>' + anchor + '</p>')).join(''))
  worker.onPost(body => body.embeds.some(card => card.description?.includes(healthy))
    ? message('123', body) : new Response(null, { status: 400 }))
  await assert.rejects(worker.sync(), /HTTP 400/)
  assert.equal(worker.calls.length, rejected.length)
  assert.equal(await worker.sync({}, week + 15 * 60_000), 1)
  assert.deepEqual(worker.data.get('patch:foreverchanges-' + healthy).ids, ['123'])
  assert.equal(worker.calls.length, rejected.length + 1)
  assert.ok(rejected.every(anchor => !worker.data.get('patch:foreverchanges-' + anchor).pending))
})

test('transient edit failures give fresh delivery a turn and resume edits on the same IDs', async () => {
  const worker = harness()
  const affected = Array.from({ length: 18 }, (_, index) =>
    'hotfix-existing-' + String(index).padStart(2, '0'))
  const healthy = 'hotfix-ready'
  for (const [index, anchor] of affected.entries()) {
    worker.data.set('patch:foreverchanges-' + anchor, {
      ids: [String(200 + index)], hash: 'previous-edition', hookId: webhookId,
    })
  }
  worker.setFeed([healthy, ...affected.slice().reverse()].map(anchor => item(anchor)).join(''))
  worker.setPage([...affected, healthy].map(anchor => entry(anchor, '<p>' + anchor + '</p>')).join(''))
  worker.onPatch(() => new Response(null, { status: 503 }))
  await assert.rejects(worker.sync(), /HTTP 503/)
  assert.equal(worker.calls.filter(call => call.method === 'PATCH').length, affected.length)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 0)

  assert.equal(await worker.sync({}, week + 15 * 60_000), 1)
  assert.deepEqual(worker.data.get('patch:foreverchanges-' + healthy).ids, ['12345678901'])
  assert.equal(worker.calls.filter(call => call.method === 'PATCH').length, affected.length)

  worker.onPatch(() => new Response(null, { status: 204 }))
  assert.equal(await worker.sync({}, week + 31 * 60_000), affected.length)
  const edits = worker.calls.filter(call => call.method === 'PATCH')
  assert.deepEqual(edits.slice(affected.length).map(call => call.url),
    edits.slice(0, affected.length).map(call => call.url))
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 1)
  assert.equal(await worker.sync({}, week + 46 * 60_000), 0)
})

test('one malformed RSS record is logged as a bounded reason and does not stop valid delivery', async t => {
  const worker = harness()
  const warning = t.mock.method(console, 'warn', () => {})
  worker.setFeed(item() + item('hotfix-2026-invalid').replace(SITE, 'https://private-marker.example'))
  assert.equal(await worker.sync(), 1)
  const quarantine = warning.mock.calls.find(call => call.arguments[0] === 'ForeverChanges RSS entries were quarantined')
  assert.deepEqual(quarantine.arguments[1], { sample: [{ ordinal: 2, reason: 'invalid-item' }] })
  assert.equal(worker.calls.length, 1)
})

test('a queued patch under RSS quarantine waits for an explicit valid observation', async () => {
  const worker = harness()
  const next = 'hotfix-2026-12-03'
  const inboxKey = 'inbox:' + guid
  const nextArticle = entry(next, '<p>Следующее обновление.</p>')
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  assert.ok(worker.data.get(inboxKey).article)
  worker.setFeed(item() + item().replace('Хотфикс, 1 декабря 2026 г.', 'Противоречащий заголовок') + item(next))
  worker.setPage(article() + nextArticle)
  let nextId = 901
  worker.onPost(body => message(String(nextId++), body))
  assert.equal(await worker.sync(), 1)
  assert.equal(worker.data.get(inboxKey).quarantined, true)
  assert.equal(worker.data.get(inboxKey).article, undefined)
  assert.deepEqual(worker.data.get('patch:' + guid).ids, [])
  worker.setFeed(item(next))
  assert.equal(await worker.sync(), 0)
  assert.equal(worker.data.get(inboxKey).quarantined, true)
  assert.equal(worker.calls.length, 2)

  worker.setFeed(item() + item(next))
  worker.setPageStatus(503)
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.equal(worker.data.get(inboxKey).quarantined, undefined)
  assert.equal(worker.data.get(inboxKey).article, undefined)
  assert.equal(worker.calls.length, 2)
  worker.setPageStatus(200)
  assert.equal(await worker.sync(), 1)
  assert.equal(await worker.sync(), 0)
  assert.deepEqual(worker.data.get('patch:' + guid).ids, ['902'])
  assert.equal(worker.calls.length, 3)
})

test('an accepted RSS correction below cutover removes only the stale inbox record', async () => {
  const worker = harness()
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  const state = structuredClone(worker.data.get('patch:' + guid))
  worker.setFeed(item(patch, old))
  worker.onPost(body => message('123', body))
  assert.equal(await worker.sync(), 0)
  assert.equal(worker.data.has('inbox:' + guid), false)
  assert.deepEqual(worker.data.get('patch:' + guid), state)
  assert.equal(worker.calls.length, 1)
  worker.setFeed(item())
  assert.equal(await worker.sync(), 1)
  assert.equal(await worker.sync(), 0)
  assert.deepEqual(worker.data.get('patch:' + guid).ids, ['123'])
})

test('a below-cutover correction retains an uncertain post snapshot until reconciliation', async () => {
  const worker = harness()
  const inboxKey = 'inbox:' + guid
  worker.onPost(() => { throw new Error('test network disconnect') })
  await assert.rejects(worker.sync(), /connection failed/)
  const original = worker.data.get(inboxKey).article
  worker.setFeed(item(patch, old))
  assert.equal(await worker.sync(), 0)
  assert.equal(worker.data.get(inboxKey).entry.date, Date.parse(old))
  assert.deepEqual(worker.data.get(inboxKey).article, original)
  assert.equal(worker.data.get('patch:' + guid).pending, 1)

  worker.setFeed(item(technical, old))
  const config = { DISCORD_RECOVERY: JSON.stringify({ id: 'outside-cutover', guid, part: 1, action: 'retry' }) }
  assert.equal(await worker.sync(config), 0)
  assert.equal(await worker.sync(config), 0)
  assert.equal(worker.data.get(inboxKey), undefined)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
})

test('RSS quarantine retains an uncertain post snapshot without allowing an automatic retry', async () => {
  const worker = harness()
  const inboxKey = 'inbox:' + guid
  worker.onPost(() => { throw new Error('test network disconnect') })
  await assert.rejects(worker.sync(), /connection failed/)
  const original = worker.data.get(inboxKey).article
  worker.setFeed(item() + item().replace('Хотфикс, 1 декабря 2026 г.', 'Противоречащий заголовок'))
  await assert.rejects(worker.sync(), /no usable entries/)
  assert.equal(worker.data.get(inboxKey).quarantined, true)
  assert.deepEqual(worker.data.get(inboxKey).article, original)
  assert.equal(worker.data.get('patch:' + guid).pending, 1)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
})

test('oversized RSS and patch responses fail before sending and resume when corrected', async () => {
  const worker = harness()
  worker.setFeed(item() + '<!--' + 'x'.repeat(512 * 1024) + '-->')
  await assert.rejects(worker.sync(), /source size limit/)
  worker.setFeed(item())
  worker.setPage(article() + '<!--' + 'x'.repeat(3 * 1024 * 1024) + '-->')
  await assert.rejects(worker.sync(), /source size limit/)
  assert.equal(worker.calls.length, 0)
  worker.setPage(article())
  assert.equal(await worker.sync(), 1)
})

test('aggregate archived bytes exhaust the run safely and retain the queued patch', async () => {
  const worker = harness()
  const filler = '<!--' + 'x'.repeat(2_900_000) + '-->'
  worker.setPage(entry(technical, '<p>Техническая запись.</p>') + filler)
  for (const number of ['2', '3', '4']) worker.setArchive(entry(technical, '<p>Техзапись.</p>') + filler, number)
  worker.setArchive(article() + filler, '5')
  assert.equal(await worker.sync(), 0)
  assert.equal(worker.calls.length, 0)
  assert.ok(worker.data.has('inbox:' + guid))
  worker.setFeed(item(patch, day, NOTES + '/page/5'))
  assert.equal(await worker.sync(), 1)
})

test('a late archive resumes over three runs without blocking a newer main-page patch', async () => {
  const worker = harness()
  const filler = '<!--' + 'x'.repeat(2_600_000) + '-->'
  const archivedGuid = 'foreverchanges-' + technical
  worker.setFeed(item() + item(technical, old, NOTES + '/page/2'))
  worker.setPage(article() + filler)
  for (const number of ['2', '3', '4', '5', '6', '7']) {
    worker.setArchive(entry('other-' + number, '<p>Техзапись.</p>') + filler, number)
  }
  worker.setArchive(entry(technical, '<p>Архивная запись.</p>') + filler, '8')
  const settings = { PUBLISH_SINCE: old }
  assert.equal(await worker.sync(settings), 1)
  assert.equal(worker.data.get('inbox:' + archivedGuid).archiveNext, 5)
  assert.deepEqual(worker.data.get('patch:' + guid).ids, ['12345678901'])
  assert.equal(await worker.sync(settings, week + 15 * 60_000), 0)
  assert.equal(worker.data.get('inbox:' + archivedGuid).archiveNext, 8)
  assert.equal(await worker.sync(settings, week + 30 * 60_000), 1)
  assert.equal(worker.data.get('inbox:' + archivedGuid).archiveNext, undefined)
  assert.equal(worker.data.get('inbox:' + archivedGuid).archivePage, 8)
  const nextRun = worker.requests.length
  assert.equal(await worker.sync(settings, week + 45 * 60_000), 0)
  assert.deepEqual(worker.requests.slice(nextRun).filter(url => url.includes('/page/')), [SITE + NOTES + '/page/8'])
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 2)
})

test('a Discord rate limit is retried on the next run', async () => {
  const worker = harness()
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  worker.onPost(body => message('123', body))
  assert.equal(await worker.sync(), 1)
})

test('rate limit with null JSON preserves Retry-After without blocking delivery state', async t => {
  const worker = harness()
  const warning = t.mock.method(console, 'warn', () => {})
  worker.onPost(() => Response.json(null, { status: 429, headers: { 'Retry-After': '1800' } }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  assert.equal(worker.data.get('patch:' + guid).pending, undefined)
  worker.onPost(body => message('123', body))
  assert.equal(await worker.sync({}, week + 15 * 60_000), 0)
  assert.equal(worker.calls.length, 1)
  const cooldown = warning.mock.calls.find(call => call.arguments[0].includes('rate-limit cooldown'))
  assert.equal(cooldown.arguments[1].queued, 1)
  assert.ok(cooldown.arguments[1].retryAt >= week + 30 * 60_000)
  assert.equal(await worker.sync({}, week + 31 * 60_000), 1)
})

test('a known unsent patch can drain from the validated snapshot during a main-page outage', async () => {
  const worker = harness()
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  worker.setPageStatus(503)
  worker.onPost(body => message('123', body))
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.equal(worker.calls.length, 2)
  assert.deepEqual(worker.data.get('patch:' + guid).ids, ['123'])
  assert.equal(worker.data.get('source'), undefined)
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.equal(worker.calls.length, 2)
})

test('an unmarked legacy snapshot must be revalidated live before outage delivery', async () => {
  const worker = harness()
  const inboxKey = 'inbox:' + guid
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  const legacy = worker.data.get(inboxKey)
  assert.ok(legacy.article)
  delete legacy.articleVersion
  worker.setPageStatus(503)
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.equal(worker.calls.length, 1)

  worker.setPageStatus(200)
  await assert.rejects(worker.sync(), /HTTP 429/)
  assert.ok(worker.data.get(inboxKey).articleVersion > 0)
  assert.deepEqual(worker.data.get(inboxKey).article, legacy.article)
  worker.setPageStatus(503)
  worker.onPost(body => message('123', body))
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.deepEqual(worker.data.get('patch:' + guid).ids, ['123'])
  assert.equal(worker.calls.length, 3)
})

test('a fresh malformed article prevents an older snapshot from reaching Discord', async () => {
  const worker = harness()
  const inboxKey = 'inbox:' + guid
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  assert.ok(worker.data.get(inboxKey).article)
  worker.onPost(body => message('123', body))
  worker.setPage(entry(patch, '<section data-class="mage"><h3>Маг</h3></section>'))
  await assert.rejects(worker.sync(), /section is missing/)
  assert.equal(worker.calls.length, 1)
  assert.equal(worker.data.get(inboxKey).article, undefined)

  worker.setPageStatus(503)
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.equal(worker.calls.length, 1)
  worker.setPageStatus(200)
  worker.setPage(article('Свежие правки.'))
  assert.equal(await worker.sync(), 1)
  assert.match(JSON.stringify(worker.calls.at(-1).body), /Свежие правки/)
})

test('a patch missing from live pages cannot replay from an old snapshot', async () => {
  const worker = harness()
  const inboxKey = 'inbox:' + guid
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  assert.ok(worker.data.get(inboxKey).article)
  worker.onPost(body => message('123', body))
  worker.setPage(entry(technical, '<p>Здесь теперь другая запись.</p>'))
  await assert.rejects(worker.sync(), /Patch entry missing from the site/)
  assert.equal(worker.data.get(inboxKey).article, undefined)
  assert.equal(worker.calls.length, 1)

  worker.setPageStatus(503)
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.equal(worker.calls.length, 1)
  worker.setPageStatus(200)
  worker.setArchive(article('Правка вернулась в архив.'))
  assert.equal(await worker.sync(), 1)
  assert.match(JSON.stringify(worker.calls.at(-1).body), /Правка вернулась в архив/)
})

for (const archived of [false, true]) {
  test(`conflicting live anchors on the ${archived ? 'pinned archive' : 'main page'} invalidate a snapshot`, async () => {
    const worker = harness()
    const inboxKey = 'inbox:' + guid
    const setArticlePage = archived ? worker.setArchive : worker.setPage
    if (archived) {
      worker.setFeed(item(patch, day, NOTES + '/page/2'))
      worker.setPage(entry(technical, '<p>Здесь другая запись.</p>'))
      setArticlePage(article())
    }
    worker.onPost(() => new Response(null, { status: 429 }))
    await assert.rejects(worker.sync(), /HTTP 429/)
    assert.ok(worker.data.get(inboxKey).article)

    worker.onPost(body => message('123', body))
    setArticlePage(article('Первый вариант.') + article('Второй вариант.'))
    await assert.rejects(worker.sync(), /duplicate/i)
    assert.equal(worker.data.get(inboxKey).article, undefined)
    assert.equal(worker.calls.length, 1)

    setArticlePage(article('Исправленная версия.'))
    assert.equal(await worker.sync(), 1)
    assert.match(JSON.stringify(worker.calls.at(-1).body), /Исправленная версия/)
  })
}

test('a pinned archive can publish during a main-page outage while main-only work waits', async () => {
  const worker = harness()
  const archived = 'hotfix-2026-12-01-archived'
  worker.setFeed(item() + item(archived, day, NOTES + '/page/2'))
  worker.setArchive(entry(archived, '<p>Заметка в архиве.</p>'))
  worker.setPageStatus(503)
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.deepEqual(worker.requests.filter(url => url.includes('/page/')), [SITE + NOTES + '/page/2'])
  assert.equal(worker.data.get('patch:' + guid), undefined)
  assert.deepEqual(worker.data.get('patch:foreverchanges-' + archived).ids, ['12345678901'])
  assert.equal(worker.data.get('source'), undefined)
  assert.equal(worker.calls.length, 1)
  worker.setPageStatus(200)
  assert.equal(await worker.sync(), 1)
  assert.deepEqual(worker.data.get('patch:' + guid).ids, ['12345678902'])
  assert.equal(await worker.sync(), 0)
  assert.equal(worker.calls.length, 2)
})

test('changed RSS metadata invalidates a previous snapshot before delivery', async () => {
  const worker = harness()
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  worker.setFeed(item().replace('Хотфикс, 1 декабря 2026 г.', 'Исправленный заголовок'))
  worker.setPageStatus(503)
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.equal(worker.calls.length, 1)
  assert.equal(worker.data.get('inbox:' + guid).article, undefined)
  worker.setPageStatus(200)
  worker.setPage(article('Свежий текст.'))
  worker.onPost(body => message('123', body))
  assert.equal(await worker.sync(), 1)
  assert.match(worker.calls.at(-1).body.embeds[0].title, /Исправленный заголовок/)
  assert.match(worker.calls.at(-1).body.embeds[1].description, /Свежий текст/)
})

test('an archive outage cannot edit a visible patch from its retained snapshot', async () => {
  const worker = harness()
  worker.setFeed(item(patch, day, NOTES + '/page/2'))
  worker.setPage(entry(technical, '<p>Здесь другая запись.</p>'))
  worker.setArchive(article())
  assert.equal(await worker.sync(), 1)
  worker.setArchiveStatus(503)
  await assert.rejects(worker.sync(), /ForeverChanges returned HTTP 503/)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
})

test('a definitive oversized JSON rejection is retried as multipart', async () => {
  const worker = harness()
  worker.onPost(body => worker.calls.at(-1).multipart
    ? message('123', body) : new Response(null, { status: 413 }))
  assert.equal(await worker.sync(), 1)
  assert.deepEqual(worker.calls.map(call => call.multipart), [false, true])
  assert.deepEqual(worker.calls[0].body, worker.calls[1].body)
})

test('a webhook move between JSON rejection and multipart fallback prevents another POST', async () => {
  const worker = harness()
  let channel = env.DISCORD_CHANNEL_ID
  worker.onMetadata(id => Response.json({ id, channel_id: channel }))
  worker.onPost(() => {
    channel = '999'
    return new Response(null, { status: 413 })
  })
  await assert.rejects(worker.sync(), /different channel/)
  assert.deepEqual(worker.calls.map(call => call.multipart), [false])
  assert.equal(worker.data.get('patch:' + guid).pending, undefined)
  channel = env.DISCORD_CHANNEL_ID
  worker.onPost(body => message('123', body))
  assert.equal(await worker.sync(), 1)
  assert.deepEqual(worker.data.get('patch:' + guid).ids, ['123'])
})

test('a move after source retrieval stops edits to a previously posted patch', async () => {
  const worker = harness()
  await worker.sync()
  worker.setPage(article('Обновлено: 15%.'))
  let checks = 0
  worker.onMetadata(id => Response.json({ id, channel_id: ++checks === 1 ? env.DISCORD_CHANNEL_ID : '999' }))
  await assert.rejects(worker.sync(), /different channel/)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
  worker.onMetadata(id => Response.json({ id, channel_id: env.DISCORD_CHANNEL_ID }))
  assert.equal(await worker.sync(), 1)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'PATCH'])
})

test('a wire size limit splits the patch without losing lines or retrying successful sends', async () => {
  const worker = harness()
  const sourceLines = Array.from({ length: 14 }, (_, index) =>
    `Изменение ${index} ${'Эффект действует на 25% дольше. '.repeat(11).trim()}`)
  worker.setPage(article(sourceLines.join('</span></li><li><span>')))
  let nextId = 12345678901
  worker.onPost(body => Buffer.byteLength(JSON.stringify(body)) > 6500
    ? new Response(null, { status: 413 }) : message(String(nextId++), body))
  assert.equal(await worker.sync(), 1)
  assert.equal(await worker.sync(), 0)
  const confirmed = worker.calls.filter(call => Buffer.byteLength(JSON.stringify(call.body)) <= 6500)
  assert.ok(confirmed.length > 1)
  const text = confirmed.flatMap(call => call.body.embeds).map(embed => embed.description).join('\n')
  assert.equal(text.match(/Изменение \d+ /g).length, sourceLines.length)
})

test('a wire-large edit with an HTTP 500 retries the same message in compact form', async () => {
  const worker = harness()
  assert.equal(await worker.sync(), 1)
  const firstId = worker.data.get('patch:' + guid).ids[0]
  const inboxKey = 'inbox:' + guid
  Object.assign(worker.data.get(inboxKey), { deliveryFailureVersion: 6, deliveryRetryAt: week + 3600000 })
  const sourceLines = Array.from({ length: 14 }, (_, index) =>
    `Изменение ${index}. ${'Эффект действует на 25% дольше. '.repeat(11).trim()}`)
  worker.setPage(article(sourceLines.join('</span></li><li><span>')))
  worker.onPatch(() => Buffer.byteLength(JSON.stringify(worker.calls.at(-1).body) ?? '') > 6500
    ? new Response(null, { status: 500 }) : new Response(null, { status: 204 }))

  assert.equal(await worker.sync(), 1)
  assert.equal(await worker.sync(), 0)
  const edits = worker.calls.filter(call => call.method === 'PATCH')
  assert.equal(edits.length, 2)
  assert.equal(edits[0].url, `${webhook}/messages/${firstId}`)
  assert.equal(edits[1].url, edits[0].url)
  assert.ok(Buffer.byteLength(JSON.stringify(edits[0].body)) > 6500)
  const delivered = worker.calls.slice(worker.calls.indexOf(edits[1]))
  assert.ok(delivered.every(call => Buffer.byteLength(JSON.stringify(call.body)) <= 6500))
  const text = delivered.flatMap(call => call.body.embeds).map(card => card.description).join('\n')
  for (const [index] of sourceLines.entries()) assert.ok(text.includes(`Изменение ${index}.`))
  assert.equal(worker.data.get('patch:' + guid).pending, undefined)
  assert.equal(worker.data.get(inboxKey).article, undefined)

  worker.setPage(article())
  assert.equal(await worker.sync(), 1)
  assert.deepEqual(worker.data.get('patch:' + guid).ids, [firstId])
  assert.ok(worker.calls.some(call => call.method === 'DELETE'))
})

test('HTTP 500 on metadata does not compact or modify a previously sent large patch', async () => {
  const worker = harness()
  assert.equal(await worker.sync(), 1)
  worker.setPage(article('Эффект действует на 25% дольше. '.repeat(130)))
  let checks = 0
  worker.onMetadata(id => ++checks === 1 ? Response.json({ id, channel_id: env.DISCORD_CHANNEL_ID }) :
    new Response(null, { status: 500 }))
  await assert.rejects(worker.sync(), /HTTP 500/)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST'])
  assert.equal(worker.data.get('compact:' + guid), undefined)
})

test('an uncertain send fails closed and never leaks the webhook', async () => {
  const worker = harness()
  worker.onPost(() => { throw new Error(webhook) })
  await assert.rejects(worker.sync(), error => {
    assert.match(error.message, /POST connection failed/)
    assert.doesNotMatch(error.message, /local-test/)
    return true
  })
  assert.equal(await worker.sync(), 0)
  assert.equal(worker.calls.length, 1)
  assert.equal(worker.data.get('inbox:' + guid).deliveryRetryAt, undefined)
})

test('verified recovery adopts one exact message only once', async () => {
  const worker = harness()
  worker.onPost(() => { throw new Error('reply was lost') })
  await assert.rejects(worker.sync(), /connection failed/)
  const posted = worker.calls[0].body
  const command = JSON.stringify({ id: 'command-1', guid, part: 1, action: 'adopt', messageId: '123' })
  worker.onDescribe(() => message('123', posted, '999'))
  await assert.rejects(worker.sync({ DISCORD_RECOVERY: command }), /does not match/)
  assert.equal(worker.data.get('patch:' + guid).pending, 1)
  worker.onDescribe(() => message('123', posted))
  assert.equal(await worker.sync({ DISCORD_RECOVERY: command }), 1)
  assert.equal(await worker.sync({ DISCORD_RECOVERY: command }), 0)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'GET', 'GET', 'PATCH'])
  assert.deepEqual(worker.data.get('patch:' + guid).ids, ['123'])
})

test('recovery cannot adopt a first part already owned by a different patch', async () => {
  const worker = harness()
  const next = 'hotfix-2026-12-02'
  const long = article('Длинное изменение. '.repeat(400))
  worker.setPage(long)
  assert.equal(await worker.sync(), 1)
  const currentIds = worker.data.get('patch:' + guid).ids
  assert.ok(currentIds.length > 1)
  for (let index = 0; index < 201; index++) {
    worker.data.set('patch:foreverchanges-archive-' + index, { ids: [], hash: 'seeded history' })
  }
  worker.setFeed(item(next) + item())
  worker.setPage(long + long.replace(patch, next))
  worker.onPost(() => {
    throw new Error('test network uncertainty')
  })
  await assert.rejects(worker.sync(), /Discord POST connection failed/)
  const pendingContent = worker.calls.at(-1).body
  worker.onDescribe(() => message(currentIds[0], pendingContent))
  const command = JSON.stringify({
    id: 'command-collision', guid: 'foreverchanges-' + next, part: 1, action: 'adopt', messageId: currentIds[0],
  })
  await assert.rejects(worker.sync({ DISCORD_RECOVERY: command }), /already claimed by another patch/)
  assert.equal(worker.data.get('patch:foreverchanges-' + next).pending, 1)
  assert.deepEqual(worker.data.get('patch:foreverchanges-' + next).ids, [])
  assert.deepEqual(worker.data.get('patch:' + guid).ids, currentIds)
  assert.equal(worker.data.get('recovery:command-collision'), undefined)
})

test('a mistyped pending recovery does not prevent an unrelated patch from publishing', async () => {
  const worker = harness()
  worker.onPost(() => { throw new Error('reply was lost') })
  await assert.rejects(worker.sync(), /connection failed/)
  const next = 'hotfix-2026-12-03'
  worker.setFeed(item(next) + item())
  worker.setPage(article() + entry(next, '<p>Следующее обновление.</p>'))
  worker.onPost(body => message('123', body))
  const command = JSON.stringify({ id: 'command-typo', guid, part: 2, action: 'retry' })
  const config = { DISCORD_RECOVERY: command }
  await assert.rejects(worker.sync(config), /Recovery does not match pending delivery/)
  assert.deepEqual(worker.data.get('patch:foreverchanges-' + next).ids, ['123'])
  assert.equal(worker.data.get('patch:' + guid).pending, 1)
  assert.equal(worker.data.get('recovery:command-typo'), undefined)
  await assert.rejects(worker.sync(config), /Recovery does not match pending delivery/)
  assert.equal(worker.calls.length, 2)
})

test('an explicit retry recovers an ambiguous delivery even after the RSS item scrolls out', async () => {
  const worker = harness()
  worker.onPost(() => { throw new Error('reply was lost') })
  await assert.rejects(worker.sync(), /connection failed/)
  worker.setFeed(item(technical, old, NOTES + '/page/2'))
  worker.setPage(entry(technical, '<p>Сборка клиента.</p>'))
  const command = JSON.stringify({ id: 'command-2', guid, part: 1, action: 'retry' })
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync({ DISCORD_RECOVERY: command }), /HTTP 429/)
  assert.equal(worker.data.get('patch:' + guid).retryFromSnapshot, true)
  worker.onPost(body => message('123', body))
  assert.equal(await worker.sync(), 1)
  assert.equal(await worker.sync({ DISCORD_RECOVERY: command }), 0)
  assert.equal(worker.data.get('patch:' + guid).retryFromSnapshot, undefined)
  assert.match(worker.calls.at(-1).body.embeds.map(card => card.description).join(' '), /25%/)
})

test('a manual retry does not override an unreadable live revision', async () => {
  const worker = harness()
  worker.onPost(() => { throw new Error('reply was lost') })
  await assert.rejects(worker.sync(), /connection failed/)
  worker.setPage(entry(patch, '<section data-class="mage"><h3>Маг</h3></section>'))
  const command = JSON.stringify({ id: 'retry-current', guid, part: 1, action: 'retry' })
  worker.onPost(body => message('123', body))
  await assert.rejects(worker.sync({ DISCORD_RECOVERY: command }), /section is missing/)
  assert.equal(worker.data.get('inbox:' + guid).article, undefined)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, 1)
  worker.setPage(article('Свежий текст после ручной сверки.'))
  assert.equal(await worker.sync(), 1)
  assert.match(JSON.stringify(worker.calls.at(-1).body), /Свежий текст/)
})

test('the longest accepted source GUID can be recovered', async () => {
  const worker = harness()
  const anchor = 'x'.repeat(512)
  const longGuid = 'foreverchanges-' + anchor
  worker.setFeed(item(anchor))
  worker.setPage(entry(anchor, '<p>Заметки к обновлению.</p>'))
  worker.onPost(() => { throw new Error('test delivery failed') })
  await assert.rejects(worker.sync(), /connection failed/)
  worker.onPost(body => message('123', body))
  const command = JSON.stringify({ id: 'command-3', guid: longGuid, part: 1, action: 'retry' })
  assert.equal(await worker.sync({ DISCORD_RECOVERY: command }), 1)
  assert.deepEqual(worker.data.get('patch:' + longGuid).ids, ['123'])
})

test('a moderator-deleted post is not recreated, while other patches publish normally', async () => {
  const worker = harness()
  await worker.sync()
  const next = 'hotfix-2026-12-03'
  worker.setFeed(item(next) + item())
  worker.setPage(article('Обновлено: 15%.') + entry(next, '<p>Следующее обновление.</p>'))
  worker.onPatch(() => Response.json({ code: 10008 }, { status: 404 }))
  assert.equal(await worker.sync(), 1)
  assert.equal(worker.data.get('inbox:' + guid).article, undefined)
  assert.equal(worker.data.get('inbox:' + guid).articleVersion, undefined)
  assert.deepEqual(worker.writes.findLast(keys => keys.includes('patch:' + guid)), ['patch:' + guid, 'inbox:' + guid])
  assert.equal(await worker.sync({}, week + 15 * 86400_000), 0)
  assert.equal(worker.data.get('patch:' + guid).tombstone, true)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'PATCH', 'POST'])
})

test('changed source markup sends nothing and can recover on the next run', async () => {
  const worker = harness()
  worker.setPage(entry(patch, '<section data-class="mage"><h3>Маг</h3></section>'))
  await assert.rejects(worker.sync(), /section is missing/)
  assert.equal(worker.calls.length, 0)
  worker.setPage(article())
  assert.equal(await worker.sync(), 1)
})

test('batch edits defer a multipart rewrite as a unit and resume with the same ETag', async () => {
  const worker = harness()
  worker.setFeed(item() + item('b') + item('a'))
  const page = word => entry('a', '<p>' + word + ' предмет.</p>') + entry('b', '<p>' + word + ' талант.</p>') +
    article((word + ' эффект. ' + 'Эффект действует на 25% дольше. '.repeat(20)).repeat(14))
  worker.setPage(page('Старый'))
  assert.equal(await worker.sync(), 3)
  const count = worker.calls.length
  assert.ok(count >= 4)
  const later = week + 7200_000
  worker.setPage(page('Новый'))
  assert.equal(await worker.sync({}, later), 2)
  assert.equal(worker.calls.length, count + 2)
  assert.equal(await worker.sync({}, later + 900_000), 1)
  assert.equal(worker.calls.length, 2 * count)
  assert.ok(worker.calls.slice(count).every(call => call.method === 'PATCH'))
  assert.equal(await worker.sync({}, later + 1800_000), 0)
})

test('a source rollback still repairs a partly edited multi-message patch', async () => {
  const worker = harness()
  const long = line => Array.from({ length: 14 }, () => line + 'Эффект действует на 25% дольше. '.repeat(20)).join('')
  worker.setPage(article(long('Старый эффект. ')), 'original')
  assert.equal(await worker.sync(), 1)
  const originalCount = worker.calls.length
  worker.setPage(article(long('Новый эффект. ')))
  worker.onPatch(url => new Response(null, { status: url.endsWith('902') ? 429 : 204 }))
  await assert.rejects(worker.sync(), /HTTP 429/)
  worker.setPage(article(long('Старый эффект. ')), 'original')
  worker.onPatch(() => new Response(null, { status: 204 }))
  assert.equal(await worker.sync(), 1)
  assert.equal(worker.calls.filter(call => call.method === 'POST').length, originalCount)
  assert.match(worker.calls.at(-1).body.embeds.map(card => card.description).join(' '), /Старый эффект/)
})

test('a source rollback restores earlier text after a Discord PATCH reply is lost', async () => {
  const worker = harness()
  const key = 'patch:' + guid
  assert.equal(await worker.sync(), 1)
  const originalId = worker.data.get(key).ids[0]
  worker.setPage(article('Новый текст.'), 'revision')
  let visibleText
  worker.onPatch(() => {
    visibleText = worker.calls.at(-1).body.embeds[1].description
    throw new Error('test lost PATCH reply')
  })
  await assert.rejects(worker.sync(), /Discord PATCH connection failed/)
  assert.match(visibleText, /Новый текст/)
  assert.ok(worker.data.get('inbox:' + guid).article)

  worker.setPage(article(), 'v1')
  worker.onPatch(() => {
    visibleText = worker.calls.at(-1).body.embeds[1].description
    return new Response(null, { status: 204 })
  })
  assert.equal(await worker.sync({}, week + 31 * 60_000), 1)
  assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'PATCH', 'PATCH'])
  assert.equal(worker.calls.at(-1).url, webhook + '/messages/' + originalId)
  assert.match(visibleText, /25%/)
  assert.equal(worker.data.get('inbox:' + guid).article, undefined)
})

for (const removed of [false, true]) {
  test(`a lost DELETE reply rechecks the old tail on rollback when it ${removed ? 'was removed' : 'still exists'}`, async () => {
    const worker = harness()
    const key = 'patch:' + guid
    const long = article('Длинное изменение. '.repeat(400))
    worker.setPage(long, 'original')
    assert.equal(await worker.sync(), 1)
    const ids = worker.data.get(key).ids
    assert.equal(ids.length, 2)
    const tail = webhook + '/messages/' + ids.at(-1)
    worker.setPage(article('Короткий текст.'), 'shorter')
    worker.onPatch(url => {
      if (worker.calls.at(-1).method === 'DELETE') {
        assert.equal(url, tail)
        assert.equal(worker.data.get(key).partHashes.at(-1), null)
        throw new Error('test lost DELETE reply')
      }
      return new Response(null, { status: 204 })
    })
    await assert.rejects(worker.sync(), /Discord DELETE connection failed/)
    assert.equal(worker.data.get(key).hash, null)
    assert.deepEqual(worker.data.get(key).ids, ids)

    worker.setPage(long, 'original')
    worker.onPatch(url => removed && url === tail ? Response.json({ code: 10008 }, { status: 404 })
      : new Response(null, { status: 204 }))
    const before = worker.calls.length
    assert.equal(await worker.sync({}, week + 31 * 60_000), removed ? 0 : 1)
    assert.deepEqual(worker.calls.slice(before).map(call => [call.method, call.url]), [
      ['PATCH', webhook + '/messages/' + ids[0]], ['PATCH', tail],
    ])
    assert.equal(Boolean(worker.data.get(key).tombstone), removed)
    assert.equal(Boolean(worker.data.get(key).hash), !removed)
    assert.deepEqual(worker.data.get(key).ids, ids)
    assert.equal(worker.data.get('inbox:' + guid).article, undefined)
  })
}

test('long changes are preserved across Discord messages within its caps', () => {
  const [record] = readFeed(rss(item()))
  const lines = Array.from({ length: 60 }, (_, index) => 'Эффект ' + index + ' ✨ ' + 'магия '.repeat(130))
  const payloads = formatPatch(record, { sections: [{
    key: 'mage', title: 'Маг', icon: SITE + '/icon/classicon_mage.jpg', lines,
  }], official: [] })
  const descriptions = []
  for (const payload of payloads) {
    assert.ok(payload.embeds.length <= 10)
    let count = 0
    for (const embed of payload.embeds) {
      count += (embed.title?.length ?? 0) + (embed.author?.name.length ?? 0) + (embed.description?.length ?? 0)
      assert.ok((embed.description?.length ?? 0) <= 4096)
      descriptions.push(embed.description ?? '')
    }
    assert.ok(count <= 6000)
  }
  assert.equal(descriptions.join('\n').match(/Эффект \d+ /g).length, lines.length)
})
function fallbackHarness() {
  const { store, fetcher, alertCalls, setPage, setFeed } = harness()
  const channel = '900000000000000002', guild = '900000000000000001', bot = '900000000000000010'
  const config = { ...env, ...alertEnv, DISCORD_CHANNEL_ID: channel, DISCORD_GUILD_ID: guild, DISCORD_BOT_ID: bot,
    DISCORD_BOT_TOKEN: 'test', DISCORD_BOT_FROM: new Date(week - 120000).toISOString(), DISCORD_WEBHOOK_FALLBACK: 'true' }
  const channelUrl = 'https://discord.com/api/v10/channels/' + channel
  const calls = []
  const send = ({ fail = 'channel', code = 50001, status = 403, server = guild } = {}) => async (url, options) => {
    const deny = () => Response.json({ code }, { status })
    if (url.startsWith(webhook)) {
      assert.equal(options.headers.Authorization, undefined)
      calls.push('hook ' + options.method)
      if (url === webhook) return Response.json({ id: webhookId, channel_id: channel, guild_id: server })
      if (fail === 'hook') return deny()
      return message('12345678901', null, channel)
    }
    if (url === channelUrl || url === channelUrl + '/messages' || url.endsWith('/users/@me')) {
      assert.equal(options.headers.Authorization, 'Bot test')
      if (url.endsWith('/users/@me')) return fail === 'identity' ? deny() : Response.json({ id: bot, bot: true })
      if (url === channelUrl) return fail === 'channel' || fail === 'hook' ? deny() :
        Response.json({ id: channel, guild_id: guild, type: 0 })
      calls.push('bot ' + options.method)
      if (fail === 'send') return deny()
      return Response.json({ id: '12345678902', channel_id: channel, author: { id: bot, bot: true } })
    }
    return fetcher(url, options)
  }
  return { config, store, calls, alertCalls, send, setFeed, setPage, bot }
}

test('a missing channel falls back only to a verified same-guild webhook and retains the receipt after recovery', async () => {
  const { config, store, calls, alertCalls, send, setPage } = fallbackHarness()
  for (let i = 0; i < 3; i++) assert.equal(await syncWithAlerts(config, store, send(), week + i), i ? 0 : 1)
  assert.equal(alertCalls.length, 1)
  assert.equal((await store.get('patch:' + guid)).hookId, webhookId)
  setPage(article('Исправлен эффект.'))
  await syncWithAlerts(config, store, send({ fail: '' }), week + 5)
  assert.deepEqual(calls.filter(c => !c.endsWith('GET')), ['hook POST', 'hook PATCH'])
})

test('fallback never switches bot-owned, partial, recovery or pending records to the webhook', async () => {
  for (const previous of [{ ids: ['777'], hash: 'receipt' }, { ids: ['777'] },
    { ids: [], pending: 1 }, { ids: [], retryFromSnapshot: true }]) {
    const { config, store, calls, bot, send } = fallbackHarness()
    const saved = { ...previous, hookId: bot, botOwner: bot }
    await store.put('patch:' + guid, saved)
    if (previous.pending) config.DISCORD_RECOVERY = JSON.stringify({ guid, id: 'recover', part: 1, action: 'retry' })
    await sync(config, store, send(), week)
    assert.deepEqual(calls, ['hook GET'])
    assert.deepEqual(await store.get('patch:' + guid), saved)
  }
})

test('fallback can send a new patch beside a deferred bot edit, without adopting an uncertain webhook response', async () => {
  const { config, store, calls, send, setFeed, setPage, bot } = fallbackHarness()
  await sync(config, store, send({ fail: '' }), week)
  const original = await store.get('patch:' + guid)
  assert.equal(original.hookId, bot)
  const second = 'hotfix-2026-12-01-later'
  setFeed(item() + item(second, new Date(Date.parse(day) + 10_000).toUTCString()))
  setPage(article('Дополнение.') + entry(second, '<p>Новый патч.</p>'))
  await assert.rejects(sync(config, store, send({ fail: 'hook', status: 403 }), week + 1), /403/)
  const missingReply = send()
  const transport = async (url, options) => {
    const result = await missingReply(url, options)
    if (url === webhook + '?wait=true') throw new Error('dropped')
    return result
  }
  await assert.rejects(sync(config, store, transport, week + 2), /connection failed/)
  const newKey = 'patch:foreverchanges-' + second
  assert.equal((await store.get(newKey)).pending, 1)
  assert.deepEqual(await store.get('patch:' + guid), original)
  setPage(article() + entry(second, '<p>Новый патч.</p>'))
  await sync(config, store, send({ fail: '' }), week + 3)
  assert.equal((await store.get(newKey)).hookId, webhookId)
  assert.equal((await store.get(newKey)).pending, 1)
  assert.deepEqual(calls.filter(c => !c.endsWith('GET')), ['bot POST', 'hook POST', 'hook POST'])
})

test('fallback fails closed outside explicit channel preflight and never follows a bot write', async () => {
  for (const issue of [{ disabled: true }, { fail: 'identity' }, { server: '123' }, { code: 50013 }, { status: 429 }, { fail: 'send' }]) {
    const { config, store, calls, send } = fallbackHarness()
    if (issue.disabled) delete config.DISCORD_WEBHOOK_FALLBACK
    await assert.rejects(sync(config, store, send(issue), week), /HTTP|guild/)
    assert.deepEqual(calls.filter(c => !c.endsWith('GET')), issue.fail === 'send' ? ['bot POST'] : [])
  }
})

test('new patches use the bot while existing webhook posts keep their editor', async () => {
  const { store, fetcher, setFeed, setPage } = harness()
  const channel = '900000000000000005'
  const guild = '900000000000000001'
  const bot = '900000000000000010'
  const channelUrl = 'https://discord.com/api/v10/channels/' + channel
  const config = { ...env, DISCORD_CHANNEL_ID: channel }
  const changedDate = new Date(Date.parse(day) + 10_000).toUTCString()
  const second = 'hotfix-2026-12-01-later'
  const appCalls = []
  const oldCalls = []
  const transport = async (url, options) => {
    if (url.startsWith(webhook)) {
      assert.equal(options.headers?.Authorization, undefined)
      if (options.method === 'GET') return Response.json({ id: webhookId, channel_id: channel })
      oldCalls.push(options.method)
      return message('12345678901', null, channel)
    }
    if (url.startsWith('https://discord.com/')) {
      assert.equal(options.headers.Authorization, 'Bot test')
      if (url.endsWith('/users/@me')) return Response.json({ id: bot, bot: true })
      if (url === channelUrl) return Response.json({ id: channel, guild_id: guild, type: 0 })
      const payload = JSON.parse(options.body)
      assert.match(payload.embeds[1].description, /<:wow_a{24}:223456789012345678>\u00a0Ледяная преграда/)
      appCalls.push(options.method)
      return Response.json({ id: '12345678902', channel_id: channel, author: { id: bot, bot: true } })
    }
    return fetcher(url, options)
  }
  setFeed(item())
  assert.equal(await sync(config, store, transport, week), 1)
  const spell = '<a class="pn-live-spell" href="/ru/spellbook/mage#s=mage-ice-barrier" data-spell="mage-ice-barrier">' +
    '<img src="/icon/spell_ice_lament.jpg">Ледяная преграда</a>'
  setFeed(item() + item(second, changedDate))
  setPage(article('Свежая правка старого патчноута.') + entry(second,
    '<section data-class="mage"><h3>Маг</h3><ul><li>' + spell + ' прочнее.</li></ul></section>'))
  let unavailable = false
  const registry = {
    idFromName: () => 'key',
    get: () => ({
      fetch: async (_url, request) => {
        if (unavailable) throw new Error('Temporary service issue')
        assert.deepEqual(JSON.parse(request.body), ['spell_ice_lament'])
        return Response.json([['spell_ice_lament', '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:223456789012345678>']])
      },
    }),
  }
  const botConfig = { ...config, DISCORD_GUILD_ID: guild, DISCORD_BOT_ID: bot, DISCORD_BOT_TOKEN: 'test',
    DISCORD_BOT_FROM: changedDate, SPELL_EMOJIS: registry }
  assert.equal(await sync(botConfig, store, transport, week), 2)
  assert.deepEqual(oldCalls, ['POST', 'PATCH'])
  assert.deepEqual(appCalls, ['POST'])
  assert.equal((await store.get('patch:foreverchanges-' + second)).hookId, bot)
  assert.equal((await store.get('patch:' + guid)).hookId, webhookId)
  assert.equal(await sync(botConfig, store, transport, week), 0)
  assert.deepEqual(appCalls, ['POST'])
  unavailable = true
  setPage(article('Свежая правка старого патчноута.') + entry(second,
    '<section data-class="mage"><h3>Маг</h3><ul><li>' + spell + ' поглощает на 20% больше.</li></ul></section>'))
  assert.equal(await sync(botConfig, store, transport, week), 1)
  assert.deepEqual(appCalls, ['POST', 'PATCH'])
  const botKey = 'patch:foreverchanges-' + second
  assert.doesNotMatch(JSON.stringify(await store.get(botKey)), /Bot test/)
  assert.equal(await sync(config, store, transport, week), 0)
  assert.equal((await store.get(botKey)).retired, undefined)
  assert.equal((await store.get(botKey)).hookId, bot)
})


test('an idle bot checks its own identity and channel even with an unavailable legacy webhook', async () => {
  const { store, fetcher, setFeed } = harness()
  setFeed(item(technical, old))
  const config = { ...env, DISCORD_BOT_FROM: day, DISCORD_BOT_ID: '900000000000000010',
    DISCORD_BOT_TOKEN: 'test', DISCORD_GUILD_ID: '900000000000000001', DISCORD_CHANNEL_ID: '900000000000000005' }
  const seen = []
  const transport = async (url, options) => {
    if (!url.startsWith('https://discord.com/')) return fetcher(url, options)
    seen.push(url)
    assert.equal(options.headers.Authorization, 'Bot test')
    if (url.endsWith('/users/@me')) return Response.json({ id: config.DISCORD_BOT_ID, bot: true })
    return Response.json({ id: config.DISCORD_CHANNEL_ID, guild_id: config.DISCORD_GUILD_ID, type: 0 })
  }
  assert.equal(await sync(config, store, transport, week), 0)
  assert.deepEqual(seen, ['https://discord.com/api/v10/users/@me',
    'https://discord.com/api/v10/channels/' + config.DISCORD_CHANNEL_ID])
})

test('a different channel or message in an edit receipt cannot close a patch revision', async () => {
  for (const receipt of [
    () => message('12345678901', null, '999'),
    () => message('98765432101'),
    () => new Response('broken'),
  ]) {
    const worker = harness()
    await worker.sync()
    worker.setPage(article('Урон увеличен на 10%.'))
    worker.onPatch(receipt)
    await assert.rejects(worker.sync(), /confirm the edited message/)
    assert.equal(worker.data.get('patch:' + guid).hash, null)
    worker.onPatch(() => message('12345678901'))
    assert.equal(await worker.sync(), 1)
    assert.deepEqual(worker.calls.map(call => call.method), ['POST', 'PATCH', 'PATCH'])
  }
})

test('queued Blizzard first sends respect a changed publication cutoff and resume without duplicates', async () => {
  const worker = harness()
  const config = { BLIZZARD_PUBLISH_SINCE: blizzardCutover, EXISTING_GUID: guid }
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(config, blizzardNow), /HTTP 429/)
  worker.onPost(body => message('23456789012', body))
  const later = { ...config, BLIZZARD_PUBLISH_SINCE: '2026-12-11T02:45:00Z' }
  assert.equal(await worker.sync(later, blizzardNow + 60_000), 0)
  assert.equal(worker.calls.length, 1)
  assert.equal(await worker.sync(config, blizzardNow + 120_000), 1)
  assert.equal(await worker.sync(config, blizzardNow + 180_000), 0)
  assert.equal(worker.calls.length, 2)
})

test('a removed legacy webhook cannot block bot posts or switch ownership of a previous patch', async () => {
  const { store, fetcher, setFeed, setPage } = harness()
  const channel = '900000000000000005'
  const guild = '900000000000000001'
  const bot = '900000000000000010'
  const config = { ...env, DISCORD_CHANNEL_ID: channel }
  const changedDate = new Date(Date.parse(day) + 10_000).toUTCString()
  const next = 'hotfix-2026-12-01-evening'
  let removed = false
  let botPosts = 0
  const transport = async (url, options) => {
    if (url.startsWith(webhook)) {
      if (removed) return Response.json({ code: 10015 }, { status: 404 })
      return options.method === 'GET' ? Response.json({ id: webhookId, channel_id: channel })
        : message('12345678901', null, channel)
    }
    if (url.startsWith('https://discord.com/')) {
      if (url.endsWith('/users/@me')) return Response.json({ id: bot, bot: true })
      if (options.method === 'GET') return Response.json({ id: channel, guild_id: guild, type: 0 })
      botPosts++
      return Response.json({ id: '12345678902', channel_id: channel, author: { id: bot, bot: true } })
    }
    return fetcher(url, options)
  }
  setFeed(item())
  setPage(entry(patch, '<p>Первая правка.</p>'))
  assert.equal(await sync(config, store, transport, week), 1)
  removed = true
  setFeed(item() + item(next, changedDate))
  setPage(entry(patch, '<p>Старая правка изменена.</p>') + entry(next, '<p>Новая правка.</p>'))
  const enabled = { ...config, DISCORD_BOT_FROM: changedDate, DISCORD_BOT_ID: bot,
    DISCORD_BOT_TOKEN: 'test', DISCORD_GUILD_ID: guild }
  for (let cycle = 0; cycle < 2; cycle++) {
    await assert.rejects(sync(enabled, store, transport, week + cycle), /HTTP 404/)
    assert.equal(botPosts, 1)
    assert.equal((await store.get('patch:' + guid)).hookId, webhookId)
    assert.equal((await store.get('patch:foreverchanges-' + next)).hookId, bot)
  }
})

test('an official backlog of held posts cannot hide a new release behind the page boundary', async () => {
  const worker = harness()
  for (let i = 0; i < 200; i++) {
    const id = 'blizzard-hotfix-2403040-' + (10000000 + i)
    worker.data.set('blizzardInbox:' + id, { entry: { guid: id, date: blizzardNow - 86400_000 } })
    worker.data.set('patch:' + id, { ids: [], pending: 1 })
  }
  const opts = { BLIZZARD_PUBLISH_SINCE: blizzardCutover, EXISTING_GUID: guid }
  assert.equal(await worker.sync(opts, blizzardNow), 0)
  assert.equal(await worker.sync(opts, blizzardNow + 900_000), 1)
  assert.equal(await worker.sync(opts, blizzardNow + 1800_000), 0)
  assert.equal(worker.calls.length, 1)
  assert.equal(worker.data.get('patch:blizzard-hotfix-2403040-10000000').pending, 1)
})

test('recovery cannot stall the other sender after cutover or rollback, except during rate limits', async () => {
  for (const [rollback, status] of [[false, 404], [true, 403], [false, 429]]) {
    const { store, fetcher, setFeed, setPage } = harness()
    const channel = '900000000000000005'
    const guild = '900000000000000001'
    const bot = '900000000000000010'
    const changedDate = new Date(Date.parse(day) + 10_000).toUTCString()
    const next = 'hotfix-2026-12-01-evening'
    const config = { ...env, DISCORD_CHANNEL_ID: channel, DISCORD_BOT_FROM: rollback ? '2099-01-01' : changedDate,
      DISCORD_BOT_ID: bot, DISCORD_BOT_TOKEN: 'test', DISCORD_GUILD_ID: guild,
      DISCORD_RECOVERY: JSON.stringify({ id: 'check-old', guid, part: 1, action: 'adopt', messageId: '12345678901' }) }
    const pending = { ids: [], pending: 1, hookId: rollback ? bot : webhookId }
    await store.put('patch:' + guid, pending)
    setFeed(item() + item(next, changedDate))
    setPage(entry(patch, '<p>Первая правка.</p>') + entry(next, '<p>Вторая правка.</p>'))
    const posts = []
    const transport = async (url, options) => {
      if (!url.startsWith('https://discord.com/')) return fetcher(url, options)
      if (url.endsWith('/messages/12345678901')) return Response.json({ code: 10015, retry_after: 90 }, { status })
      if (url.endsWith('/users/@me')) return Response.json({ id: bot, bot: true })
      const hook = url.startsWith(webhook)
      if (options.method === 'GET') return Response.json(hook ? { id: webhookId, channel_id: channel } :
        { id: channel, guild_id: guild, type: 0 })
      posts.push(hook ? webhookId : bot)
      return hook ? message('12345678902', null, channel) :
        Response.json({ id: '12345678902', channel_id: channel, author: { id: bot, bot: true } })
    }
    await assert.rejects(sync(config, store, transport, week), new RegExp('HTTP ' + status))
    assert.deepEqual(await store.get('patch:' + guid), pending)
    assert.deepEqual(posts, status === 429 ? [] : [rollback ? webhookId : bot])
    if (status === 429) assert.ok(await store.get('discordRetry:' + bot) >= week + 90_000)
  }
})

test('a failed recovery check cannot cache the ETag of a skipped legacy edit', async () => {
  const { store, fetcher, setFeed, setPage } = harness()
  const channel = '900000000000000005'
  const guild = '900000000000000001'
  const bot = '900000000000000010'
  const config = { ...env, DISCORD_CHANNEL_ID: channel, DISCORD_BOT_FROM: new Date(week - 1000).toISOString(),
    DISCORD_BOT_ID: bot, DISCORD_BOT_TOKEN: 'test', DISCORD_GUILD_ID: guild }
  const edits = []
  const transport = async (url, options) => {
    if (!url.startsWith('https://discord.com/')) return fetcher(url, options)
    if (url.endsWith('/users/@me')) return Response.json({ id: bot, bot: true })
    if (!url.startsWith(webhook)) return Response.json({ id: channel, guild_id: guild, type: 0 })
    if (url.endsWith('/messages/12345678901')) return Response.json({ code: 10015 }, { status: 404 })
    if (options.method === 'GET') return Response.json({ id: webhookId, channel_id: channel })
    if (options.method === 'PATCH') edits.push(JSON.parse(options.body))
    return message('12345678902', null, channel)
  }
  setFeed(item())
  setPage(entry(patch, '<p>Первая версия.</p>'))
  assert.equal(await sync(config, store, transport, week), 1)
  const pendingGuid = 'foreverchanges-pending'
  await store.put('patch:' + pendingGuid, { ids: [], pending: 1, hookId: webhookId })
  setPage(entry(patch, '<p>Новая версия.</p>'))
  const DISCORD_RECOVERY = JSON.stringify({ id: 'check-legacy', guid: pendingGuid, part: 1, action: 'adopt',
    messageId: '12345678901' })
  await assert.rejects(sync({ ...config, DISCORD_RECOVERY }, store, transport, week + 1), /HTTP 404/)
  assert.equal(edits.length, 0)
  assert.equal(await sync(config, store, transport, week + 2), 1)
  assert.match(JSON.stringify(edits[0]), /Новая версия/)
  assert.equal(await sync(config, store, transport, week + 3), 0)
  assert.equal(edits.length, 1)
})

test('a Discord cooldown cannot mark the catalog as successfully synchronized', async () => {
  const worker = harness()
  worker.data.set('discordRetry:' + webhookId, week + 60000)
  const config = { DISCORD_GUILD_ID: '900000000000000001', DISCORD_CHANNEL_ID: '900000000000000005', GUILD_CATALOG: 'true' }
  assert.equal(await worker.monitored(config), 0)
  assert.equal(worker.data.has('guild:sync'), false)
})
const editorConfig = run => ({
  EDITORIAL_V2_SINCE: day,
  NEWS_EDITOR: { fetch: async (url, options) => {
    assert.equal(url, 'https://editor.internal/patch')
    assert.equal(options.method, 'POST')
    return run(JSON.parse(options.body))
  } },
})

test('Sol patch revisions preserve card identity, numbers and class layout and skip unchanged articles', async () => {
  const worker = harness()
  let calls = 0
  const config = editorConfig(({ sections }) => {
    calls++
    const mage = sections.find(s => s.key === 'mage')
    assert.equal(mage.icon, undefined)
    mage.lines = mage.lines.map(s => s.replace('Эффект действует', 'Заклинание действует'))
    return Response.json({ sections })
  })
  assert.equal(await worker.sync(config), 1)
  assert.match(worker.calls[0].body.embeds.find(e => e.author?.name === 'Маг').description, /Заклинание действует на 25% дольше/)
  assert.equal(worker.data.get('inbox:' + guid).article, undefined)
  worker.setPage(article())
  assert.equal(await worker.sync(config), 0)
  assert.equal(calls, 1)
  worker.setPage(article('Эффект действует на 30% дольше.'))
  assert.equal(await worker.sync(config), 1)
  assert.deepEqual(worker.calls.map(c => c.method), ['POST', 'PATCH'])
  assert.match(JSON.stringify(worker.calls[1].body), /30%/)
  assert.equal(calls, 2)
  // Rolling the editor back must not turn a verified post into the raw source.
  worker.setPage(article('Эффект действует на 30% дольше.'))
  assert.equal(await worker.sync(), 0)
})

test('the editor never publishes a bad number, stops after three rejections and accepts a new revision', async () => {
  const worker = harness()
  let calls = 0
  const config = editorConfig(({ sections }) => {
    calls++
    return Response.json({ sections: JSON.parse(JSON.stringify(sections).replace('25%', '28%')) })
  })
  for (let n = 0; n < 4; n++) {
    await assert.rejects(worker.monitored(config, week + n * 900000), /editor/i)
  }
  assert.equal(calls, 3)
  assert.equal(worker.alertCalls.length, 1)
  assert.equal(worker.calls.length, 0)
  worker.setPage(article('Эффект действует на 40% дольше.'))
  assert.equal(await worker.sync(config, week + 3600000), 1)
})

test('editor outage recovers, and a Discord retry uses the approved snapshot without another model call', async () => {
  const worker = harness()
  let calls = 0
  const config = editorConfig(({ sections }) => ++calls === 1 ? new Response(null, { status: 503 }) : Response.json({ sections }))
  await assert.rejects(worker.sync(config), /editor/i)
  worker.onPost(() => new Response(null, { status: 429 }))
  await assert.rejects(worker.sync(config), /HTTP 429/)
  worker.onPost(body => message('123', body))
  assert.equal(await worker.sync(config), 1)
  assert.equal(calls, 2)
})

test('the patch editor leaves pre-cutover posts alone and fails closed if the service is missing', async () => {
  const worker = harness()
  assert.equal(await worker.sync({ EDITORIAL_V2_SINCE: new Date(week).toISOString() }), 1)
  const pending = harness()
  await assert.rejects(pending.sync({ EDITORIAL_V2_SINCE: day }), /editor/i)
  assert.equal(pending.calls.length, 0)
})
test('editor compares values in order, preserves provenance, and refuses swapped ranks or foreign copy', async () => {
  const ordinal = 'Уровень 68, 70 или 72 (было 65).'
  assert.equal(checkText('До 68-го, 70-го или 72-го уровня предмета (было 65).', ordinal), ordinal)
  assert.throws(() => checkText('Урон 20% (было 15%).', 'Урон 20% → 15%.'), /rejected/)
  const stack = 'В стопке до 10 штук (было 8).'
  assert.equal(checkText('В стопке до 10 (было 8).', stack), stack)
  assert.throws(() => checkText('В стопке до 8 (было 10).', stack), /rejected/)
  const itemLevel = 'У карт 65-й уровень предмета вместо 66-го.'
  assert.equal(checkText('Карты 65-го уровня предмета вместо 66-го.', itemLevel), itemLevel)
  assert.throws(() => checkText('Карты 66-го уровня предмета вместо 65-го.', itemLevel), /rejected/)
  const tier = 'У 10 предметов Т1 изменились характеристики.'
  assert.equal(checkText('Комплект T1: изменились характеристики 10 предметов.', tier), tier)
  assert.throws(() => checkText('Комплект T2: изменились характеристики 10 предметов.', tier), /rejected/)
  const cooldown = 'Заряд восстанавливается за 8 сек. вместо 12. Лечение на 50% сильнее вместо 25%.'
  const ranked = 'На 1-м ранге исцеляет на 260 ед. (было 134 ед.).'
  assert.equal(checkText('Исцеляет на 260 ед. на 1-м ранге (было 134).', ranked), ranked)
  assert.throws(() => checkText('Исцеляет на 260 ед. на 2-м ранге (было 134).', ranked), /rejected/)
  const range = 'На 1-м ранге от 264 до 284 ед. (было от 132 до 142).'
  assert.equal(checkText('От 264 до 284 ед. на 1-м ранге (было от 132 до 142).', range), range)
  assert.throws(() => checkText('От 264 до 284 ед. на 1-м ранге (было от 132 до 142).',
    range.replace('142', '145')), /rejected/)
  const perSecond = 'Лечение питомца на 25 ед. здоровья в секунду вместо 20.'
  assert.equal(checkText('Лечение питомца на 25 вместо 20.', perSecond), perSecond)
  assert.equal(checkText('Заряд 8 секунд (было 12). Лечение на 50% вместо 25%.', cooldown), cooldown)
  assert.throws(() => checkText('Лечение на 50% сильнее вместо 25%.', 'Лечение с 50% до 25%.'), /rejected/)
  assert.throws(() => checkText('Два противника.', '2 противников.'), /rejected/)
  const section = { key: 'mage', title: 'Маг', icon: 'icon', lines: ['Данные игры · Урон 20% (было 15%).'] }
  const rewrite = (line, key = 'mage') => editPatch({ fetch: () => Response.json({
    sections: [{ key, title: 'Маг', lines: [line], icon: 'other' }],
  }) }, { title: 'Хотфикс' }, { sections: [section] })
  const { sections } = await rewrite('Урон 15% → 20%.')
  assert.equal(sections[0].icon, 'icon')
  assert.deepEqual(sections[0].lines, ['Данные игры · Урон 15% → 20%.'])
  await assert.rejects(rewrite('Урон 20% → 15%.'), /rejected/)
  await assert.rejects(rewrite('Урон 15% → 20%.', 'warrior'), /rejected/)
  await assert.rejects(rewrite('Урон increased from 15% to 20%.'), /rejected/)
  await assert.rejects(rewrite('Урон 15% → 20%. @everyone'), /rejected/)
  await assert.rejects(rewrite('Урон 15% → 20%. 請'), /rejected/)
  assert.throws(() => checkedCards([{ embeds: [{ description: 'Маг: undefined' }] }]), /rejected/)
  assert.throws(() => checkedCards([{ embeds: Array(2).fill({ description: 'я'.repeat(3100) }) }]), /rejected/)
})

test('temporary editor outages back off without permanently rejecting the source', async () => {
  const worker = harness()
  let calls = 0
  const config = editorConfig(({ sections }) => ++calls <= 3 ? new Response(null, { status: 503 }) : Response.json({ sections }))
  for (let n = 0; n < 4; n++) await assert.rejects(worker.sync(config, week + n * 900000), /editor/i)
  assert.equal(calls, 3)
  assert.equal(await worker.sync(config, week + 6 * 900000), 1)
  assert.equal(calls, 4)
})
test('a continuation resumes on unchanged pages without triggering a false outage alert', async () => {
  const worker = harness()
  let calls = 0
  const config = editorConfig(({ sections }) => ++calls < 4 ? new Response(null, { status: 202 }) : Response.json({ sections }))
  for (let n = 0; n < 3; n++) {
    await worker.monitored(config, week + n * 900000)
    assert.equal(worker.calls.length, 0)
    assert.equal(worker.alertCalls.length, 0)
  }
  assert.equal(await worker.sync(config, week + 2700000), 1)
  assert.equal(calls, 4)
})

test('old confirmed articles migrate to Sol on changed source only, including a rollback', async () => {
  const worker = harness()
  let calls = 0
  const config = { ...editorConfig(({ sections }) => {
    calls++
    return Response.json({ sections })
  }), EDITORIAL_V2_SINCE: new Date(week).toISOString() }
  assert.equal(await worker.sync(), 1)
  assert.equal(await worker.sync(config), 0)
  assert.equal(calls, 0)
  worker.setPage(article('Эффект действует на 35% дольше.'))
  assert.equal(await worker.sync(config), 1)
  assert.equal(calls, 1)
  worker.setPage(article())
  assert.equal(await worker.sync(config), 1)
  assert.equal(calls, 2)
  assert.deepEqual(worker.calls.map(c => c.method), ['POST', 'PATCH', 'PATCH'])
})
