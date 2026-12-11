import assert from 'node:assert/strict'
import test from 'node:test'
import { publishNews } from './discord.mjs'
import { NewsStore } from './worker.mjs'

const channel = '111111111111111111'
const hook = '222222222222222222'
const bot = '333333333333333333'
const guild = '444444444444444444'
const now = Date.now()
const cutoff = new Date(now - 60000).toISOString()
const env = { DISCORD_PUBLISH_SINCE: cutoff, DISCORD_CHANNEL_ID: channel, DISCORD_BOT_FROM: cutoff,
  DISCORD_BOT_ID: bot, DISCORD_GUILD_ID: guild, DISCORD_BOT_TOKEN: 'test', DISCORD_WEBHOOK_FALLBACK: 'true',
  DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/' + hook + '/fixture' }
const story = id => ({ id, date: now - 1000, title: 'Время сброса КД рейдов', highlights: ['В Европе сброс по средам.'] })
function setup() {
  const values = new Map([['news', { sourceCheckedAt: now, published: [], queue: [] }]])
  const storage = {
    async get(key) { return structuredClone(values.get(key)) },
    async put(key, value) { values.set(key, structuredClone(value)) },
  }
  const headers = async (config = env) => (await new NewsStore({ storage }, config)
    .fetch(new Request('https://feed.example/rss.xml'))).headers
  const calls = []
  const run = (checks, articles = []) => publishNews(storage, env, articles, async (url, options) => {
    if (url.endsWith('/users/@me')) return Response.json({ id: bot, bot: true })
    const webhook = url.includes('/webhooks/')
    calls.push((webhook ? 'webhook ' : 'bot ') + options.method)
    if (options.method === 'POST') return Response.json({ id: '555555555555555555', channel_id: channel,
      ...(webhook ? { webhook_id: hook } : { author: { id: bot, bot: true } }) })
    if (webhook) return Response.json({ id: hook, channel_id: channel, guild_id: guild })
    return checks.shift() ? Response.json({ id: channel, guild_id: guild, type: 0 })
      : Response.json({ code: 50001 }, { status: 403 })
  }, now, () => now)
  return { headers, run, calls, storage }
}

test('RSS reports a fresh verified fallback for this configured bot and retries it on the next idle check', async () => {
  const { headers, run, calls, storage } = setup()
  assert.equal((await run([false], [story('1')])).sent, 1)
  const result = await headers()
  assert.equal(result.get('x-feed-sender'), 'webhook')
  assert.equal(result.get('x-feed-discord'), 'verified')
  assert.equal(result.get('x-feed-discord-fallback'), 'true')
  for (const change of [{ DISCORD_GUILD_ID: channel }, { DISCORD_BOT_ID: guild },
    { DISCORD_WEBHOOK_FALLBACK: 'false' }, { DISCORD_NEWS_WEBHOOK: env.DISCORD_NEWS_WEBHOOK.replace(hook, channel) }]) {
    assert.equal((await headers({ ...env, ...change })).get('x-feed-discord'), 'awaiting-verification')
  }
  await run([true])
  const restored = await headers()
  assert.equal(restored.get('x-feed-sender'), 'bot')
  assert.equal(restored.get('x-feed-discord'), 'verified')
  assert.equal(restored.has('x-feed-discord-fallback'), false)
  assert.equal((await storage.get('discord-news')).receipts['1'].senderId, hook)
  assert.deepEqual(calls, ['bot GET', 'webhook GET', 'webhook POST', 'bot GET'])
})

test('a cooling webhook cannot leave the denied bot marked verified', async () => {
  const { headers, run, calls, storage } = setup()
  await run([true])
  await storage.put('discord-news', { ...await storage.get('discord-news'), legacyHook: hook, legacyRetryAt: now + 60000 })
  assert.equal((await run([false], [story('1')])).sent, 0)
  assert.equal((await headers()).get('x-feed-discord'), 'awaiting-verification')
  assert.deepEqual(calls, ['bot GET', 'bot GET'])
})

test('denial between two bot sends ends the batch and invalidates previous verification', async () => {
  const { headers, run, calls } = setup()
  assert.equal((await run([true, false, true], ['1', '2', '3'].map(story))).sent, 1)
  assert.equal((await headers()).get('x-feed-discord'), 'awaiting-verification')
  assert.deepEqual(calls, ['bot GET', 'bot POST', 'bot GET'])
})
