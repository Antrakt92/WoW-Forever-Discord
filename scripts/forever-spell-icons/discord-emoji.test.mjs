import { test } from 'node:test'
import assert from 'node:assert/strict'
import { provisionAbilityEmojis } from './discord-emoji.mjs'

const applicationId = '123456789012345678'
const emojiId = '223456789012345678'
const token = 'mock-credential'
const fire = 'spell_fire_selfdestruct'

test('creates an app emoji for the exact texture and reuses the inventory on the next call', async () => {
  const items = []
  const calls = []
  const transport = async (url, options) => {
    calls.push([url, options.method])
    assert.equal(options.redirect, 'manual')
    if (url.startsWith('https://wow.zamimg.com/')) {
      assert.equal(options.headers, undefined)
      return new Response(Uint8Array.from([255, 216, 255, 0, 255, 217]), { headers: { 'content-type': 'image/jpeg' } })
    }
    assert.equal(options.headers.Authorization, 'Bot ' + token)
    if (options.method === 'GET') return Response.json({ items })
    const { name, image } = JSON.parse(options.body)
    assert.match(image, /^data:image\/jpeg;base64,/)
    items.push({ id: emojiId, name })
    return Response.json(items[0])
  }
  const opts = { applicationId, token, transport }
  for (let i = 0; i < 2; i++) {
    const icons = await provisionAbilityEmojis([fire, fire, '../bad'], opts)
    assert.match(icons.get(fire), /^<:wow_[\da-f]{24}:223456789012345678>$/)
    assert.equal(icons.size, 1)
  }
  assert.deepEqual(calls.map(([, method]) => method), ['GET', undefined, 'POST', 'GET'])
})

test('stops creating emojis after an uncertain reply and does not send Discord credentials to the CDN', async () => {
  let creates = 0
  const result = await provisionAbilityEmojis([fire, 'spell_frost_frostnova'], {
    applicationId, token, transport: async (url, options) => {
      if (url.startsWith('https://wow.zamimg.com/')) {
        assert.equal(options.headers, undefined)
        return new Response(Uint8Array.from([255, 216, 255, 0, 255, 217]), { headers: { 'content-type': 'image/jpeg' } })
      }
      if (options.method === 'GET') return Response.json({ items: [] })
      creates++
      return new Response(null, { status: 429 })
    },
  })
  assert.equal(creates, 1)
  assert.equal(result.size, 0)
})

test('a failed creation cannot hide later existing emojis or trigger another create for unavailable names', async () => {
  const existing = 'spell_frost_frostnova'
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(existing))).toString('hex')
  const name = 'wow_' + hash.slice(0, 24)
  const items = [{ name, id: emojiId }]
  let creates = 0
  const opts = { applicationId, token, transport: async (url, options) => {
    if (url.startsWith('https://wow.zamimg.com/')) {
      return new Response(Uint8Array.from([255, 216, 255, 0, 255, 217]), { headers: { 'content-type': 'image/jpeg' } })
    }
    if (options.method === 'GET') return Response.json({ items })
    creates++
    return new Response(null, { status: 429 })
  } }
  assert.equal((await provisionAbilityEmojis([fire, existing], opts)).get(existing), '<:' + name + ':' + emojiId + '>')
  items[0].available = false
  assert.equal((await provisionAbilityEmojis([existing], opts)).size, 0)
  assert.equal(creates, 1)
})

test('limits new downloads while still looking up existing emojis past the creation allowance', async () => {
  const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fire))).toString('hex')
  const name = 'wow_' + hash.slice(0, 24)
  const textures = Array.from({ length: 25 }, (_, i) => 'missing_' + i)
  let downloads = 0
  const result = await provisionAbilityEmojis([...textures, fire], { applicationId, token, transport: async (url, opts) => {
    if (opts.method === 'GET') return Response.json({ items: [{ id: emojiId, name }] })
    downloads++
    return new Response(null, { status: 404 })
  } })
  assert.equal(downloads, 16)
  assert.equal(result.size, 1)
  assert.equal(result.get(fire), '<:' + name + ':' + emojiId + '>')
})

test('rejects redirected image and API requests without following them', async () => {
  for (const redirectImage of [false, true]) {
    const calls = []
    const result = await provisionAbilityEmojis([fire], { applicationId, token, transport: async (url, opts) => {
      calls.push(opts.redirect)
      if (redirectImage && calls.length === 1) return Response.json({ items: [] })
      return Response.redirect('https://example.invalid/', 302)
    } })
    assert.deepEqual(calls, redirectImage ? ['manual', 'manual'] : ['manual'])
    assert.equal(result.size, 0)
  }
})
