import assert from 'node:assert/strict'
import test from 'node:test'
import { activeHolds, holdHealth, reportOverdueHolds, updateHolds } from './holds.mjs'
import { NewsStore, refresh } from './worker.mjs'

const minute = 60_000
const id = '384190'
const observations = { sourceById: new Map(), quarantined: new Set(), corrections: new Map(), checked: true }

test('a disputed card stays held after leaving the feed and retains the original incident time', () => {
  const previous = updateHolds(undefined, [id], { ...observations, now: minute, quarantined: new Set([id]) })
  assert.equal(previous[0].missing, false)
  const offline = updateHolds(previous, [id], { ...observations, now: 10 * minute, checked: false })
  assert.equal(offline[0].missing, false)
  const absent = updateHolds(offline, [id], { ...observations, now: 31 * minute })
  assert.deepEqual(holdHealth(absent, 31 * minute), {
    count: 1, missing: 1, ageSeconds: 1800, reasons: ['source-conflict'], overdue: true,
  })
  assert.deepEqual(updateHolds(absent, [], { ...observations, now: 32 * minute }), [])
})

test('an overdue incident warns once and a resumed article does not remain in published health', async () => {
  const holds = updateHolds(undefined, [id], {
    ...observations, now: minute, sourceById: new Map([[id, {}]]), corrections: new Map([[id, 'verified revision']]),
  })
  const state = { discordBlocked: [id], discordHolds: holds }
  let writes = 0
  const storage = { put: async key => { assert.equal(key, 'news'); writes++ } }
  await reportOverdueHolds(storage, state, 30 * minute)
  assert.equal(writes, 0)
  await reportOverdueHolds(storage, state, 31 * minute)
  await reportOverdueHolds(storage, state, 36 * minute)
  assert.equal(writes, 1)
  assert.equal(holds[0].reason, 'source-revision')
  state.discordBlocked = []
  assert.deepEqual(activeHolds(state), [])
})

test('a postponed publication is not overdue before its revised release time, including through an outage', () => {
  const planned = updateHolds(undefined, [id], {
    ...observations, now: minute, sourceById: new Map([[id, { date: 120 * minute }]]), corrections: new Map([[id, 'future']]),
  })
  const offline = updateHolds(planned, [id], { ...observations, now: 45 * minute, checked: false })
  assert.equal(holdHealth(offline, 45 * minute).overdue, false)
  assert.equal(holdHealth(offline, 149 * minute).overdue, false)
  assert.equal(holdHealth(offline, 150 * minute).overdue, true)
  const conflicted = updateHolds(planned, [id], { ...observations, now: 45 * minute, quarantined: new Set([id]) })
  assert.equal(holdHealth(conflicted, 45 * minute).overdue, true)
})

test('a disputed staged card that disappears from healthy RSS remains visible in delivery health', async () => {
  const now = Date.now()
  const firstSeen = now - 40 * minute
  const cutoff = new Date(now - 90 * minute).toISOString()
  const config = { discordPublishSince: cutoff }
  const published = { id, date: firstSeen, title: 'Проверенная старая карточка',
    link: 'https://www.wowhead.com/forever/ru/news/' + id, sourceHash: 'first version' }
  const data = new Map([
    ['news', { queue: [], published: [published], attempts: 0 }],
    ['discord-news', { queue: { [id]: { date: firstSeen, sourceHash: published.sourceHash } } }],
  ])
  const storage = {
    get: async key => structuredClone(data.get(key)),
    put: async (key, value) => data.set(key, structuredClone(value)),
  }
  const row = (article, description) => `<item><title>Raid Guide</title><link>https://www.wowhead.com/news=${article}/guide</link>` +
    `<pubDate>${new Date(firstSeen).toUTCString()}</pubDate><description>${description}</description></item>`
  const feed = (...rows) => async () => new Response(`<rss><channel>${rows.join('')}</channel></rss>`)
  const ai = { run: async () => ({ response: 'Проверенный гайд для рейда' }) }
  const healthyRow = row('384191', 'Raid guide for a new group.')
  await refresh(storage, ai, cutoff, feed(row(id, 'First account.'), row(id, 'Conflicting account.'), healthyRow),
    firstSeen, () => firstSeen, config)
  await refresh(storage, ai, cutoff, feed(healthyRow), now, () => now, config)
  const state = await storage.get('news')
  assert.deepEqual(state.discordBlocked, [id])
  assert.equal(state.discordHolds[0].reason, 'source-conflict')
  const worker = new NewsStore({ storage }, { DISCORD_PUBLISH_SINCE: cutoff })
  const response = await worker.fetch(new Request('https://feed.example/rss.xml'))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-feed-status'), 'discord-source-held')
  assert.equal(response.headers.get('x-feed-discord-held'), '1')
  assert.equal(response.headers.get('x-feed-discord-held-missing'), '1')
  assert.ok(Number(response.headers.get('x-feed-discord-held-oldest-seconds')) >= 40 * 60)
})
