import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// Exercise the real transport and durable queue without ever starting a model request.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './release-review.mjs' && context.parentURL.endsWith('/discord.mjs?fixture')) {
      return { shortCircuit: true, url: 'data:text/javascript,export const reviewNewsDelivery = args => args.env.review(args)' }
    }
    return next(specifier, context)
  },
})
const { publishNews, reviseNewsCard, newsCard } = await import('./discord.mjs?fixture').finally(() => hooks.deregister())

const start = '2026-12-01T12:00:00Z'
const now = Date.parse(start)
const hook = '900000000000000001'
const channel = '900000000000000002'
const message = '900000000000000003'
const article = { id: '13', date: now, title: 'Урон заклинаний', description: 'Урон вырос на 10%.', sourceHash: 'a' }

function fixture() {
  const rows = new Map()
  const storage = {
    get: key => structuredClone(rows.get(key)),
    put: (key, value) => rows.set(key, structuredClone(value)),
  }
  const events = []
  let current
  const transport = async (url, { method, body }) => {
    if (method === 'GET' && !url.includes('/messages/')) return Response.json({ id: hook, type: 1, channel_id: channel })
    if (method !== 'GET') {
      events.push(method)
      current = JSON.parse(body).embeds
    }
    return Response.json({ id: message, webhook_id: hook, channel_id: channel, embeds: current })
  }
  const env = {
    DISCORD_PUBLISH_SINCE: '2026-11-30T00:00:00Z', FINAL_REVIEW_SINCE: start, DISCORD_CHANNEL_ID: channel,
    DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/' + hook + '/test',
    review({ card, article }) {
      events.push('review ' + article.sourceHash)
      card.embeds[0].title = 'Проверенный текст'
      return card
    },
  }
  return { storage, env, events, transport, current: () => current }
}

test('a rejected final review blocks POST before uncertain state, backs off and releases on source revision', async () => {
  const { storage, env, events, transport, current } = fixture()
  const blocked = { ...env, review() { events.push('hold'); throw Error('Unavailable') } }
  const send = (minutes, source = article, settings = blocked) =>
    publishNews(storage, settings, [source], transport, now + minutes * 60000, () => now)
  assert.deepEqual(await send(0), { sent: 0, queued: 1, uncertain: 0 })
  await send(2)
  await send(5)
  assert.equal((await send(10)).reviewBlocked, true)
  assert.deepEqual(events, ['hold', 'hold', 'hold'])
  assert.equal(storage.get('discord-news').queue[article.id].sending, undefined)
  assert.equal((await send(11, { ...article, sourceHash: 'b' }, env)).sent, 1)
  assert.deepEqual(events.slice(-2), ['review b', 'POST'])
  assert.equal(current()[0].title, 'Проверенный текст')
  assert.equal((await send(12)).sent, 0)
  assert.equal(events.length, 5)
})

test('older cards stay untouched, malformed cutover fails closed', async () => {
  const { storage, env, events, transport } = fixture()
  await publishNews(storage, env, [{ ...article, date: now - 1 }], transport, now)
  await assert.rejects(publishNews(storage, { ...env, FINAL_REVIEW_SINCE: 'bad' },
    [{ ...article, id: '20' }], transport, now), /Invalid final review date/)
  assert.deepEqual(events, ['POST'])
})

test('a held edit leaves the previous receipt intact and an approved edit sends exactly the reviewed embed', async () => {
  const { storage, env, events, transport, current } = fixture()
  const state = { published: [article] }
  storage.put('news', state)
  await publishNews(storage, env, [article], transport, now)
  const updated = { ...article, sourceHash: 'b', description: 'Урон вырос на 20%.' }
  const hold = { ...env, review() { throw Error('hold') } }
  assert.equal(await reviseNewsCard(storage, hold, state, article, updated, { now, fetcher: transport }), false)
  const saved = storage.get('discord-news')
  assert.equal(saved.receipts[article.id].sourceHash, 'a')
  assert.equal(saved.newsEdit, undefined)
  assert.equal(await reviseNewsCard(storage, env, state, article, updated, { now: now + 300000, fetcher: transport }), true)
  assert.deepEqual(events, ['review a', 'POST', 'review b', 'PATCH'])
  assert.deepEqual(current(), newsCard({ ...updated, title: 'Проверенный текст' }).embeds)
})

test('a lost edit acknowledgement is reconciled without paying for another review or repeating PATCH', async () => {
  const { storage, env, events, transport } = fixture()
  const state = { published: [article] }
  storage.put('news', state)
  await publishNews(storage, env, [article], transport, now)
  const updated = { ...article, sourceHash: 'b', description: 'Урон вырос на 20%.' }
  const lost = async (url, opts) => {
    const response = await transport(url, opts)
    if (opts.method === 'PATCH') throw Error('lost')
    return response
  }
  assert.equal(await reviseNewsCard(storage, env, state, article, updated, { now, fetcher: lost }), false)
  assert.ok(storage.get('discord-news').newsEdit.finalApproval)
  assert.equal(await reviseNewsCard(storage, env, state, article, updated, { now: now + 300000, fetcher: transport }), true)
  assert.deepEqual(events, ['review a', 'POST', 'review b', 'PATCH'])
})
