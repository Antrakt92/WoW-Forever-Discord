import test from 'node:test'
import assert from 'node:assert/strict'
import { commands } from './commands.mjs'
import worker from './worker.mjs'

const keys = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
const hex = data => Buffer.from(data).toString('hex')
const publicKey = hex(await crypto.subtle.exportKey('raw', keys.publicKey))
const target = 'https://example.test/interactions'
const guild = '900000000000000001'
const channel = '900000000000000003'
const officers = '900000000000000004'
const officerRole = '900000000000000021'
const application = '900000000000000010'
const user = '900000000000000022'
const interaction = '900000000000000023'
const event = {
  type: 2, id: interaction, application_id: application, guild_id: guild, channel_id: channel,
  member: { user: { id: user, username: 'Nickname' }, roles: [] },
  token: 'fixture-only', data: { type: 1, name: 'новости' },
}

async function signed(payload, seconds = 0) {
  const timestamp = String(Math.floor(Date.now() / 1000) + seconds)
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)
  const bytes = new TextEncoder().encode(timestamp + body)
  const signature = hex(await crypto.subtle.sign('Ed25519', keys.privateKey, bytes))
  return { method: 'POST', headers: { 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': timestamp }, body }
}

function harness(backend = () => Response.json({ content: 'Данные обновлены' })) {
  const calls = []
  const env = {
    DISCORD_PUBLIC_KEY: publicKey, DISCORD_GUILD_ID: guild, DISCORD_BOT_ID: application,
    DISCORD_CHANNEL_IDS: channel + ', 900000000000000005', DISCORD_ALERT_CHANNEL_ID: officers,
    DISCORD_OFFICER_ROLE_IDS: officerRole,
    PUBLISHER: { async fetch(url, opts) {
      calls.push({ url, opts })
      return backend()
    } },
  }
  async function send(payload) {
    const response = await worker.fetch(new Request(target, await signed(payload)), env)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    const result = await response.json()
    assert.equal(result.type, 4)
    assert.deepEqual(result.data.allowed_mentions.parse, [])
    assert.equal(result.data.flags, 64)
    return result.data.content
  }
  return { calls, env, send }
}

test('only signed, fresh Discord requests to the configured path are accepted', async () => {
  const { calls, env } = harness()
  const ping = await worker.fetch(new Request(target, await signed({ type: 1 })), env)
  assert.equal(ping.status, 200)
  assert.deepEqual(await ping.json(), { type: 1 })
  const original = await signed(event)
  for (const opts of [
    { ...original, body: JSON.stringify(event) }, { ...original, headers: {} },
    { ...original, headers: { ...original.headers, 'X-Signature-Ed25519': '00'.repeat(64) } },
    await signed(event, -301), await signed(event, 310),
    await signed({ ...event, token: 'Я'.repeat(33000) }),
  ]) assert.equal((await worker.fetch(new Request(target, opts), env)).status, 401)
  assert.equal((await worker.fetch(new Request(target, original), { ...env, DISCORD_PUBLIC_KEY: '' })).status, 401)
  assert.equal((await worker.fetch(new Request(target + '?debug=1', original), env)).status, 404)
  assert.equal((await worker.fetch(new Request(target), env)).status, 405)
  assert.equal((await worker.fetch(new Request(target, await signed('{')), env)).status, 400)
  assert.equal((await worker.fetch(new Request(target, await signed({ type: 3 })), env)).status, 400)
  assert.equal(calls.length, 0)
})

test('all seven commands send only the normalized fields to the private binding', async () => {
  const { calls, send } = harness()
  assert.deepEqual(commands.map(entry => entry.name),
    ['новости', 'патч', 'баланс', 'баффы', 'нерфы', 'подписки', 'статус'])
  for (const command of commands) {
    const officer = command.name === 'статус'
    const channelId = officer ? officers : channel
    const hasOptions = command.options.length > 0
    const options = hasOptions ? [{ type: 3, name: command.options[0].name, value: 'mage' }] : []
    assert.ok(command.description.length <= 100)
    for (const option of command.options) assert.ok(option.description.length <= 100)
    assert.equal(await send({
      ...event, channel_id: channelId, member: { ...event.member, roles: officer ? [officerRole] : [] },
      data: { name: command.name, type: 1, options, resolved: { ignored: true } },
    }), 'Данные обновлены')
    const { url, opts } = calls.at(-1)
    assert.equal(url, 'https://guild.internal/commands')
    assert.deepEqual(JSON.parse(opts.body), { guildId: guild, channelId, userId: user, interactionId: interaction,
      command: command.name, classes: hasOptions ? ['mage'] : [] })
    assert.deepEqual(opts.headers, { 'Content-Type': 'application/json' })
    assert.equal(opts.redirect, 'manual')
    assert.equal(opts.method, 'POST')
  }
  assert.equal(calls.length, commands.length)
})

test('authorization requires guild, channel and user, plus an officer role in the officer channel for status', async () => {
  const { calls, send } = harness()
  const status = { name: 'статус', type: 1 }
  const member = { ...event.member, roles: [officerRole] }
  for (const change of [
    { application_id: guild }, { guild_id: undefined }, { guild_id: channel }, { context: 1 },
    { data: { ...event.data, guild_id: channel } }, { channel_id: guild }, { member: undefined },
    { member: { user: { id: user, bot: true } } }, { member: { user: { id: 1 } } },
    { channel_id: officers, data: status }, { member, data: status }, { member, channel_id: officers },
    { data: status, channel_id: officers, member: { ...member, roles: [officerRole + '1'] } },
  ]) assert.match(await send({ ...event, ...change }), /недоступна/)
  assert.equal(calls.length, 0)
})

test('subscriptions reject partial input and only explicit opt-out clears the selection', async () => {
  const { calls, send } = harness()
  const option = { name: 'классы', type: 3, value: 'маг' }
  const subscribe = options => send({ ...event, data: { name: 'подписки', type: 1, options } })
  for (const invalid of [[], [option, option], [null], [{ ...option, type: 4 }], [{ ...option, name: 'класс' }],
    ...['', ' ', 'маг, выкл', 'маг неизвестно', 'ма'.repeat(80), 12, null].map(value => [{ ...option, value }])]) {
    assert.match(await subscribe(invalid), /не изменены/)
  }
  assert.equal(calls.length, 0)
  await subscribe([{ ...option, value: 'Маг, паладин; HUNTER маг' }])
  await subscribe([{ ...option, value: 'ВЫКЛ' }])
  assert.deepEqual(calls.map(call => JSON.parse(call.opts.body).classes), [['mage', 'paladin', 'hunter'], []])
})

test('unknown commands and invalid balance choices never reach the publisher', async () => {
  const { calls, send } = harness()
  for (const data of [{ type: 1, name: 'удалить' }, { ...event.data, type: 2 },
    { type: 1, name: 'баланс' }, { type: 1, name: 'баланс', options: [{ name: 'класс', type: 3, value: 'evoker' }] }]) {
    assert.match(await send({ ...event, data }), /Проверьте/)
  }
  assert.equal(calls.length, 0)
})

test('publisher failures get a private generic answer with no error text or automatic retry', async () => {
  for (const backend of [
    () => { throw new Error('private details') }, () => new Response('private details', { status: 500 }),
    () => new Response('broken'), () => Response.json({ content: 'x'.repeat(2001) }), () => Response.json({ content: [] }),
  ]) {
    const { calls, send } = harness(backend)
    assert.match(await send(event), /^Не удалось/)
    assert.equal(calls.length, 1)
  }
})

test('a stalled publisher cannot consume the full Discord acknowledgement window', { timeout: 2900 }, async () => {
  const { calls, send } = harness(() => new Promise(() => {}))
  assert.match(await send(event), /^Не удалось/)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].opts.signal.aborted, true)
})

test('signed commands read confirmed cards, opt out and reject older opt-ins across the private binding', async () => {
  const { guildRequest } = await import('../forever-patch-feed/guild.mjs')
  const { env, send } = harness()
  const message = '900000000000000028'
  const patches = '900000000000000005'
  const backend = {
    GUILD_CATALOG: 'true', DISCORD_GUILD_ID: guild, DISCORD_CHANNEL_ID: patches, DISCORD_NEWS_CHANNEL_ID: channel,
    DISCORD_BOT_FROM: '2026-01-01', DISCORD_BOT_ID: application,
    DISCORD_ALERT_CHANNEL_ID: officers, DISCORD_DMS_ENABLED: 'true', DISCORD_BOT_TOKEN: 'offline-only',
  }
  const values = new Map([
    ['guild:news', { at: Date.now(), items: [{ messageId: message, title: 'Новость' }] }],
    ['guild:patches', [{ guid: 'test', messageId: message, title: 'Исправления', changes: [{ key: 'mage', tags: ['buff'] }] }]],
    ['patch:test', { hash: 'verified', ids: [message] }],
  ])
  const store = {
    async get(key) { return Array.isArray(key) ? new Map(key.map(k => [k, values.get(k)])) : values.get(key) },
    async put(key, value) { values.set(key, value) },
    async transaction(callback) { return callback(this) },
  }
  env.PUBLISHER.fetch = (url, opts) => guildRequest(new Request(url, opts), backend, store)
  assert.ok((await send(event)).includes('/' + guild + '/' + channel + '/' + message))
  const query = (name, options = []) => ({ ...event, channel_id: patches, data: { type: 1, name, options } })
  for (const q of [query('патч'), query('баффы'), query('баланс', [{ name: 'класс', type: 3, value: 'mage' }])]) {
    assert.ok((await send(q)).includes('/' + guild + '/' + patches + '/' + message))
  }
  assert.ok(!(await send(query('нерфы'))).includes(message))
  const subscription = value => query('подписки', [{ name: 'классы', type: 3, value }])
  const selection = subscription('маг, друид')
  assert.match(await send(selection), /Маг, Друид/)
  assert.match(await send({ ...subscription('выкл'), id: String(BigInt(interaction) + 1n) }), /отключены/)
  assert.match(await send(selection), /устарела/)
  assert.equal(values.get('subscriptions:' + guild + ':' + user).classes, undefined)
  assert.match(await send({ ...query('статус'), channel_id: officers, member: { ...event.member, roles: [officerRole] } }),
    /Новости/)
})
