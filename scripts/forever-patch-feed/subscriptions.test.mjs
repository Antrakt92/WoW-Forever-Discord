import test from 'node:test'
import assert from 'node:assert/strict'
import { pendingSweep, subscribe, sendSubscriptions } from './subscriptions.mjs'

const guild = '900000000000000001'
const userId = '900000000000000002'
const channel = '900000000000000003'
const dm = '900000000000000004'
const interactionId = '900000000000000005'
const now = Date.parse('2026-12-11T12:00:00Z')
const env = { DISCORD_GUILD_ID: guild, DISCORD_BOT_TOKEN: 'test', DISCORD_CHANNEL_ID: channel, DISCORD_DMS_ENABLED: 'true' }
const request = { userId, classes: ['mage'], interactionId }
const patch = (ms, classes = ['mage']) => {
  const publishedAt = now + ms
  const messageId = String(BigInt(publishedAt - 1420070400000) << 22n)
  return { messageId, title: 'Исправления классов', classes, publishedAt, url: 'https://discord.com/channels/' + guild + '/' + channel + '/' + messageId }
}

function harness() {
  const values = new Map()
  let chain = Promise.resolve()
  const store = {
    async get(key) { return structuredClone(values.get(key)) },
    async put(key, value) { values.set(key, structuredClone(value)) },
    async delete(key) { values.delete(key) },
    async list({ prefix, startAfter = '', limit }) {
      return new Map([...values.keys()].sort().filter(key => key.startsWith(prefix) && key > startAfter)
        .slice(0, limit).map(key => [key, structuredClone(values.get(key))]))
    },
    transaction(fn) { chain = chain.then(() => fn(store)); return chain },
  }
  const calls = []
  const deliver = (items, override = () => {}, at = now + 1000, config = env) =>
    sendSubscriptions(store, config, items, at, async (url, opts) => {
      const body = opts.body && JSON.parse(opts.body)
      const route = url.endsWith('/messages') ? 'message' : url.endsWith('/users/@me/channels') ? 'channel' : 'member'
      const id = route === 'member' ? url.split('/').at(-1) : body?.recipient_id
      calls.push({ route, id, body, opts, url })
      const custom = await override(route, id)
      if (custom) return custom
      if (route === 'member') return Response.json({ user: { id } })
      if (route === 'channel') return Response.json({ id: dm, type: 1, recipients: [{ id }] })
      return Response.json({ id: '900000000000000020', channel_id: dm })
    })
  return { store, calls, deliver }
}

test('disabled by default, signed interaction ordering survives opt-out and stale replay', async () => {
  const { store, calls, deliver } = harness()
  const off = { ...env, DISCORD_DMS_ENABLED: 'false' }
  assert.match(await subscribe(store, off, request, now), /отключен/)
  assert.match(await subscribe(store, env, request, now), /Маг/)
  assert.match(await subscribe(store, env, { ...request, classes: ['mage', 'invalid'] }, now), /не изменены/)
  await deliver([patch(1)], undefined, now + 10, off)
  assert.equal(calls.length, 0)
  assert.match(await subscribe(store, { ...off, DISCORD_BOT_TOKEN: undefined },
    { ...request, classes: [], interactionId: '900000000000000006' }, now + 11), /отключен/)
  await subscribe(store, env, request, now + 12)
  await deliver([patch(13)])
  assert.equal(calls.length, 0)
})

test('batches new matching patches into one quiet DM and never repeats a receipt', async () => {
  const { store, calls, deliver } = harness()
  await subscribe(store, env, request, now)
  const patches = [patch(3), patch(1, ['priest']), patch(-10), patch(2), patch(3),
    { ...patch(5), url: patch(5).url.replace(guild, dm) }, patch(2000)]
  await deliver(patches)
  await deliver(patches)
  assert.deepEqual(calls.map(c => c.route), ['member', 'channel', 'message'])
  assert.equal(calls[0].url, 'https://discord.com/api/v10/guilds/' + guild + '/members/' + userId)
  assert.equal(calls[1].id, userId)
  assert.equal(calls[2].url, 'https://discord.com/api/v10/channels/' + dm + '/messages')
  assert.ok(calls.every(c => c.opts.redirect === 'manual' && c.opts.headers.Authorization === 'Bot test'))
  const { content, flags, allowed_mentions } = calls[2].body
  assert.deepEqual(allowed_mentions, { parse: [] })
  assert.ok(flags & 4096)
  assert.deepEqual(content.match(/https:[^>\s]+/g), [patch(2).url, patch(3).url])
  assert.match(content, /выкл/)
})

test('rejects unknown guild members and mismatched recipients and honors concurrent opt-out', async () => {
  for (const kind of ['left', 'bot', 'pending', 'wrong-member', 'wrong-channel', 'opt-out']) {
    const { store, calls, deliver } = harness()
    await subscribe(store, env, request, now)
    await deliver([patch(3)], async route => {
      if (route === 'member') {
        if (kind === 'left') return Response.json({ code: 10007 }, { status: 404 })
        if (kind === 'bot') return Response.json({ user: { id: userId, bot: true } })
        if (kind === 'pending') return Response.json({ user: { id: userId }, pending: true })
        if (kind === 'wrong-member') return Response.json({ user: { id: dm } })
      }
      if (route === 'channel') {
        if (kind === 'wrong-channel') return Response.json({ id: dm, type: 1, recipients: [{ id: guild }] })
        if (kind === 'opt-out') await subscribe(store, env, { ...request, classes: [], interactionId: '900000000000000006' })
      }
    })
    if (kind === 'left' || kind === 'opt-out') await deliver([patch(4)])
    assert.equal(calls.some(c => c.route === 'message'), false, kind)
  }
})

test('uncertain sends never retry, rate-limited sends honor a durable pause and 403 stops blocked DMs', async () => {
  for (const kind of ['timeout', '429', '403', '500']) {
    const { store, calls, deliver } = harness()
    await subscribe(store, env, request, now)
    await deliver([patch(1)], route => {
      if (route !== 'message') return
      if (kind === 'timeout') throw new Error('timeout')
      return Response.json({ retry_after: 60, code: 50007 }, { status: Number(kind) })
    })
    await deliver([patch(1)], undefined, now + 3000)
    assert.equal(calls.length, 3)
    await deliver([patch(1)], undefined, now + 63000)
    assert.equal(calls.filter(c => c.route === 'message').length, kind === '429' ? 2 : 1)
    if (kind === '403') {
      await deliver([patch(2)], undefined, now + 64000)
      assert.equal(calls.length, 3)
    }
  }
})

test('concurrent sweeps reserve once and the batch limit advances between subscribers', async () => {
  const { store, calls, deliver } = harness()
  await subscribe(store, env, request, now)
  await Promise.all([deliver([patch(1)]), deliver([patch(1)])])
  assert.equal(calls.filter(c => c.route === 'message').length, 1)
  for (const id of ['900000000000000011', '900000000000000012', '900000000000000013']) {
    await subscribe(store, env, { ...request, userId: id }, now)
  }
  calls.length = 0
  await deliver([patch(1)])
  assert.equal(calls.length, 6)
  await deliver([patch(1)])
  assert.equal(calls.length, 9)
  assert.equal(new Set(calls.filter(c => c.route === 'member').map(c => c.id)).size, 3)
})

test('definitive authorization failure retries only after a cooldown and never overwrites newer consent', async () => {
  const { store, calls, deliver } = harness()
  await subscribe(store, env, request, now)
  await deliver([patch(1)], route => route === 'message' ? Response.json({}, { status: 401 }) : undefined)
  await deliver([patch(1)], undefined, now + 3000)
  assert.equal(calls.length, 3)
  await deliver([patch(1)], undefined, now + 1000000)
  assert.equal(calls.length, 6)
  await deliver([patch(1), patch(2000000)], async route => {
    if (route === 'message') {
      await subscribe(store, env, { ...request, classes: ['warlock'], interactionId: '900000000000000009' }, now + 2000100)
      return Response.json({ code: 50007 }, { status: 403 })
    }
  }, now + 2000100)
  await deliver([patch(2000200, ['warlock'])], undefined, now + 2000300)
  assert.match(calls.at(-1).body.content, /Чернокнижник/)
})

test('batches preserve remaining messages, suppress unsafe titles and avoid posts predating a subscription', async () => {
  const { store, calls, deliver } = harness()
  await subscribe(store, env, request, now)
  const patches = Array.from({ length: 5 }, (_, i) => patch(i + 1))
  patches[0].title = '@everyone [bad](https://example.invalid)'
  await deliver(patches)
  await deliver(patches)
  await deliver(patches)
  const content = calls.filter(c => c.route === 'message').map(c => c.body.content)
  assert.equal(content.length, 2)
  assert.equal(content[0].includes('@everyone'), false)
  assert.deepEqual(content.join('\n').match(/https:[^>\s]+/g), patches.map(p => p.url))
})

test('late multipart completions are delivered once, including after a retry and concurrent scans', async () => {
  const { store, calls, deliver } = harness()
  await subscribe(store, env, request, now)
  await deliver([patch(20)])
  const patches = [patch(10), patch(20)]
  await deliver(patches, route => route === 'message' ? Response.json({ retry_after: 1 }, { status: 429 }) : undefined)
  await Promise.all([deliver(patches, undefined, now + 5000), deliver(patches, undefined, now + 5000)])
  await deliver(patches, undefined, now + 6000)
  const sent = calls.filter(c => c.route === 'message').map(c => c.body.content.match(/https:[^>\s]+/g))
  assert.deepEqual(sent, [[patch(20).url], [patch(10).url], [patch(10).url]])
})

test('receipts remain bounded while a long-lived catalog entry stays visible', async () => {
  const { store, calls, deliver } = harness()
  await subscribe(store, env, request, now)
  const key = 'subscriptions:' + guild + ':' + userId
  await store.put(key, { ...await store.get(key), cursor: patch(5).messageId })
  for (let i = 20; i < 100; i++) await deliver([patch(5), patch(10), patch(i)])
  const sent = calls.filter(c => c.route === 'message').flatMap(c => c.body.content.match(/https:[^>\s]+/g))
  assert.equal(sent.includes(patch(5).url), false)
  assert.equal(sent.filter(link => link === patch(10).url).length, 1)
  assert.equal(new Set(sent).size, 81)
  assert.ok((await store.get(key)).receipts.length <= 60)
})

test('spillover requests a follow-up only with an active scan and respects rate limits', async () => {
  const { store, deliver, calls } = harness()
  for (const id of [userId, channel, dm]) await subscribe(store, env, { ...request, userId: id }, now)
  assert.equal(await pendingSweep(store, env, now), 0)
  await deliver([patch(1)], route => route === 'member' ? Response.json({ retry_after: 60 }, { status: 429 }) : undefined)
  assert.ok(await pendingSweep(store, env, now + 1000) >= now + 61000)
  assert.equal(await pendingSweep(store, env, now + 70000), now + 80000)
  assert.equal(await pendingSweep(store, { ...env, DISCORD_DMS_ENABLED: 'false' }, now), 0)
  await deliver([patch(1)], undefined, now + 80000)
  assert.equal(calls.filter(c => c.route === 'message').length, 2)
  assert.equal(await pendingSweep(store, env, now + 80000), 0)
  await deliver([patch(2)], undefined, now + 90000)
  assert.equal(await pendingSweep(store, env, now + 90000), now + 100000)
  await deliver([], undefined, now + 100000)
  assert.equal(await pendingSweep(store, env, now + 100000), 0)
})
