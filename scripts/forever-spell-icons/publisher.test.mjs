import test from 'node:test'
import assert from 'node:assert/strict'
import { application, guild, newsChannel, patchChannel, newsSettings, publishRequest } from './publisher.mjs'
import { publishNews } from '../forever-news-feed/discord.mjs'

const from = '2026-01-01T00:00:00Z'
const privateEnv = {
  DISCORD_BOT_FROM: from, DISCORD_BOT_TOKEN: 'mock-private-token', DISCORD_BOT_ID: application,
  DISCORD_GUILD_ID: guild, DISCORD_CHANNEL_ID: patchChannel,
}
const storage = () => ({
  data: new Map(),
  async get(key) { return structuredClone(this.data.get(key)) },
  async put(key, value) { this.data.set(key, structuredClone(value)) },
})

test('one private credential serves the news channel, including verification and deduplication', async () => {
  const store = storage()
  const calls = []
  const discord = async (url, options) => {
    calls.push(url)
    assert.equal(options.headers.Authorization, 'Bot mock-private-token')
    assert.equal(options.redirect, 'manual')
    if (url.endsWith('/users/@me')) return Response.json({ id: application, bot: true })
    if (url.endsWith('/channels/' + newsChannel)) return Response.json({ id: newsChannel, guild_id: guild, type: 0 })
    assert.equal(url, 'https://discord.com/api/v10/channels/' + newsChannel + '/messages')
    const body = JSON.parse(options.body)
    assert.deepEqual(body.allowed_mentions, { parse: [] })
    assert.equal(body.flags, 4096)
    return Response.json({ id: '123456789012345679', author: { id: application, bot: true },
      channel_id: newsChannel, embeds: body.embeds })
  }
  const binding = { fetch(url, options) {
    assert.equal(options.headers?.Authorization, undefined)
    return publishRequest(new Request(url, options), privateEnv, discord)
  } }
  const env = { NEWS_PUBLISHER: binding, DISCORD_CHANNEL_ID: newsChannel, DISCORD_PUBLISH_SINCE: from,
    DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/123456789012345678/fixture' }
  const configured = await newsSettings(env, store, true)
  assert.equal(configured.DISCORD_BOT_TOKEN, undefined)
  assert.equal((await newsSettings(env, store)).DISCORD_BOT_FROM, from)
  const stories = [{ id: '384196', title: 'Щиты', date: Date.now() - 10 }]
  const external = () => assert.fail('Unexpected direct request from news Worker')
  assert.equal((await publishNews(store, configured, stories, external)).sent, 1)
  assert.equal((await publishNews(store, configured, stories, external)).sent, 0)
  assert.equal(calls.length, 3)
  assert.ok(!JSON.stringify([...store.data]).includes('mock-private-token'))
})

test('private publisher rejects other destinations, methods, non-news payloads and disabled delivery', async () => {
  const transport = () => assert.fail('Unexpected Discord request')
  const root = 'https://publisher.internal/channels/'
  const post = { method: 'POST', body: '{}' }
  for (const request of [
    new Request(root + patchChannel + '/messages', post),
    new Request(root + newsChannel + '/messages', post),
    new Request(root + newsChannel + '/messages/123456789012345678', { method: 'DELETE' }),
    new Request(root + newsChannel + '?extra=true'),
    new Request('https://public.example/users/@me'),
  ]) {
    assert.ok((await publishRequest(request, privateEnv, transport)).status >= 400)
  }
  const paused = { ...privateEnv, DISCORD_BOT_FROM: '' }
  assert.equal((await publishRequest(new Request(root + newsChannel), paused, transport)).status, 403)
  const settings = await publishRequest(new Request('https://publisher.internal/settings'), paused, transport)
  assert.deepEqual(await settings.json(), { id: application, guild, channel: newsChannel, from: null })
})

test('news ingestion survives a failed settings check without sending through a stale publisher', async () => {
  const { runNewsCycle } = await import('../forever-news-feed/worker.mjs')
  const store = storage()
  store.delete = async key => store.data.delete(key)
  await store.put('publisherSettings', { from, id: application, guild, channel: newsChannel })
  const now = Date.parse('2026-12-11T00:00:00Z')
  const env = {
    NEWS_PUBLISHER: { fetch: async () => new Response(null, { status: 503 }) },
    DISCORD_CHANNEL_ID: newsChannel, DISCORD_PUBLISH_SINCE: from, PUBLISH_SINCE: from,
  }
  const transport = async url => {
    assert.equal(url, 'https://www.wowhead.com/news/rss/forever')
    return new Response('<rss><channel><item><title>Forever news</title>' +
      '<link>https://www.wowhead.com/news=384196/story</link>' +
      '<pubDate>Mon, 01 Dec 2025 12:00:00 GMT</pubDate></item></channel></rss>')
  }
  await assert.rejects(runNewsCycle(store, env, transport, now), /publisher settings/)
  assert.equal((await store.get('news')).sourceCheckedAt, now)
  assert.equal(await store.get('publisherSettings'), undefined)
  assert.equal(await store.get('discord-news'), undefined)
})

test('moving the cutover ahead preserves recovery reads and prevents new bot posts', async () => {
  const env = { ...privateEnv, DISCORD_BOT_FROM: '2099-01-01T00:00:00Z' }
  const url = 'https://publisher.internal/channels/' + newsChannel + '/messages'
  const id = '123456789012345679'
  const get = await publishRequest(new Request(url + '/' + id), env, async () =>
    Response.json({ id, channel_id: newsChannel, author: { id: application, bot: true } }))
  assert.equal((await get.json()).id, id)
  const post = await publishRequest(new Request(url, { method: 'POST' }), env, () => assert.fail('Unexpected post'))
  assert.equal(post.status, 403)
})

test('a mismatched bot receipt stops a batch across the private service boundary', async () => {
  const store = storage()
  let posts = 0
  const discord = async url => {
    if (url.endsWith('/users/@me')) return Response.json({ id: application, bot: true })
    if (url.endsWith('/channels/' + newsChannel)) return Response.json({ id: newsChannel, guild_id: guild, type: 0 })
    posts++
    return Response.json({ id: '123456789012345679', author: { id: application, bot: true }, channel_id: patchChannel })
  }
  const binding = { fetch: (url, opts) => publishRequest(new Request(url, opts), privateEnv, discord) }
  const env = await newsSettings({ NEWS_PUBLISHER: binding, DISCORD_CHANNEL_ID: newsChannel, DISCORD_PUBLISH_SINCE: from,
    DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/123456789012345678/fixture' }, store, true)
  const stories = ['384196', '384197'].map(id => ({ id, title: 'Щиты', date: Date.now() - 10 }))
  await assert.rejects(publishNews(store, env, stories), /different channel/)
  assert.equal(posts, 1)
  const state = await store.get('discord-news')
  assert.equal(state.verifiedHook, undefined)
  assert.equal(state.queue['384196'].sending, true)
  assert.equal(state.queue['384197'].sending, undefined)
})
