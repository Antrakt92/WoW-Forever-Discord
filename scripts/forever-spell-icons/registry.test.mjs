import { test } from 'node:test'
import assert from 'node:assert/strict'
import patchWorker from '../forever-patch-feed/worker.mjs'
import { SpellEmojis, emojiRegistry, resolveEmojis } from './registry.mjs'

const make = n => Array.from({ length:n }, (_, i) => 'spell_' + i)

// Exercise the actual Worker and Durable Object adapters with both external APIs mocked.
function bindings(t, { failAt, status = 429, cdnFailure, inventory = [] } = {}) {
  const instance = new SpellEmojis({}, { DISCORD_BOT_ID:'123456789012345678', DISCORD_BOT_TOKEN:'offline' })
  const requests = []
  const downloads = []
  const created = new Set()
  let lists = 0
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.startsWith('https://wow.zamimg.com/')) {
      downloads.push(url)
      if (cdnFailure && downloads.length === failAt) return new Response(null, { status })
      return new Response(Uint8Array.from([255,216,255,0,255,217]), { headers:{'content-type':'image/jpeg'} })
    }
    if (opts.method === 'GET') {
      lists++
      return Response.json({ items:inventory })
    }
    if (!cdnFailure && downloads.length === failAt) return new Response(null, { status })
    const { name } = JSON.parse(opts.body)
    if (created.has(name)) throw new Error('Duplicate creation')
    created.add(name)
    const emoji = { name, id:String(223456789012345670n + BigInt(inventory.length)) }
    inventory.push(emoji)
    return Response.json(emoji)
  })
  const stub = { fetch(input, init) {
    const request = new Request(input, init)
    requests.push(request.clone().json())
    return instance.fetch(request)
  } }
  const env = { SPELL_EMOJIS:{ idFromName: name => name, get: name => name === 'forever' && stub } }
  const news = { fetch: (url, opts) => patchWorker.fetch(new Request(url,opts), env) }
  return { news, patches:emojiRegistry(env), requests, downloads, created, lists:() => lists }
}

for (const route of ['news', 'patches']) {
  test('a 29-icon cold start continues only for missing textures through ' + route, async t => {
    const app = bindings(t)
    const textures = make(29)
    const result = await resolveEmojis(app[route], [...textures, textures[0]])
    assert.deepEqual([...result.keys()], textures)
    assert.deepEqual(await Promise.all(app.requests), [textures, textures.slice(16)])
    assert.equal(app.downloads.length, 29)
    assert.equal(app.created.size, 29)
    assert.equal(app.lists(), 2)
    assert.deepEqual(await resolveEmojis(app[route], textures), result)
    assert.equal(app.lists(), 3)
    assert.equal(app.downloads.length, 29)
  })
}

test('six bounded creation batches never exceed 96 new icons', async t => {
  const app = bindings(t)
  const result = await resolveEmojis(app.news, make(101))
  assert.equal(result.size, 96)
  assert.equal(app.lists(), 6)
  assert.equal(app.downloads.length, 96)
})

for (const cdnFailure of [false,true]) {
  test('a rate limit at ' + (cdnFailure ? 'CDN' : 'Discord') + ' stops immediately, preserving earlier successes', async t => {
    const app = bindings(t, { failAt:18, cdnFailure })
    const result = await resolveEmojis(app.news, make(49))
    assert.equal(result.size, 17)
    assert.equal(app.lists(), 2)
    assert.equal(app.downloads.length, 18)
    assert.equal(app.created.size, 17)
  })
}

test('an image missing from the first batch is never retried in that resolution', async t => {
  const app = bindings(t, { failAt:3, cdnFailure:true, status:404 })
  assert.equal((await resolveEmojis(app.patches, make(29))).size, 15)
  assert.equal(app.lists(), 1)
  assert.equal(app.downloads.length, 16)
})

test('late binding failures retain prior results and the same end-to-end timeout', async t => {
  const app = bindings(t)
  let signal
  const faulty = { fetch(url, opts) {
    if (!signal) {
      signal = opts.signal
      return app.news.fetch(url, opts)
    }
    if (signal === opts.signal) signal = 'shared'
    throw new Error('offline')
  } }
  const result = await resolveEmojis(faulty, make(30))
  assert.equal(result.size, 16)
  assert.equal(signal, 'shared')
  assert.equal(app.lists(), 1)
})

test('a legacy response with no continuation marker never authorizes another inventory read', async t => {
  const app = bindings(t)
  const legacy = { async fetch(url, opts) {
    const result = await app.news.fetch(url, opts)
    return Response.json(await result.json())
  } }
  assert.equal((await resolveEmojis(legacy, make(29))).size, 16)
  assert.equal(app.lists(), 1)
})

test('an ambiguous existing name is not mistaken for a missing icon past the cap', async t => {
  const inventory = []
  const app = bindings(t, { inventory })
  await resolveEmojis(app.patches, ['spell_20'])
  inventory[0].available = false
  const result = await resolveEmojis(app.patches, make(29))
  assert.equal(result.size, 16)
  assert.equal(result.has('spell_20'), false)
  assert.equal(app.lists(), 2)
})

test('an expired queued request cannot start an inventory lookup', async t => {
  const app = bindings(t)
  const delayed = { fetch(url, opts) {
    const expired = Date.now() + 18001
    t.mock.method(Date, 'now', () => expired)
    return app.news.fetch(url, opts)
  } }
  assert.equal((await resolveEmojis(delayed, make(29))).size, 0)
  assert.equal(app.lists(), 0)
})
