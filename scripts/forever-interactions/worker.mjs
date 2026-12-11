import { parseCommand } from './commands.mjs'

const maxBytes = 65536
const validId = value => typeof value === 'string' && /^[1-9]\d{16,19}$/.test(value)
const ids = csv => typeof csv === 'string' ? csv.split(',').map(value => value.trim()).filter(validId) : []
const empty = status => new Response(null, { status })
const reply = content => Response.json({
  type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] } },
}, { headers: { 'Cache-Control': 'no-store' } })

async function readBody(request) {
  if (!request.body || Number(request.headers.get('Content-Length')) > maxBytes) return
  const reader = request.body.getReader()
  const body = new Uint8Array(maxBytes)
  let length = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) return body.subarray(0, length)
      if (length + value.byteLength > maxBytes) {
        await reader.cancel().catch(() => {})
        return
      }
      body.set(value, length)
      length += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
}

const unhex = value => Uint8Array.from(value.match(/../g), byte => parseInt(byte, 16))

async function verify(request, publicKey) {
  const signature = request.headers.get('X-Signature-Ed25519')
  const timestamp = request.headers.get('X-Signature-Timestamp')
  if (!/^[\da-f]{64}$/i.test(publicKey) || /^0+$/.test(publicKey) ||
      !/^[\da-f]{128}$/i.test(signature) || !/^\d{10}$/.test(timestamp)) return
  const body = await readBody(request)
  if (!body || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return
  const signed = new Uint8Array(timestamp.length + body.length)
  signed.set(new TextEncoder().encode(timestamp))
  signed.set(body, timestamp.length)
  const key = await crypto.subtle.importKey('raw', unhex(publicKey), 'Ed25519', false, ['verify'])
  if (await crypto.subtle.verify('Ed25519', key, unhex(signature), signed)) return body
}

function allowed(event, env) {
  if (!validId(event.id) || !validId(event.application_id) || event.application_id !== env.DISCORD_BOT_ID ||
      !validId(event.guild_id) || event.guild_id !== env.DISCORD_GUILD_ID ||
      !validId(event.channel_id) || !validId(event.member?.user?.id) || event.member.user.bot ||
      event.context !== undefined && event.context !== 0 ||
      event.data?.guild_id !== undefined && event.data.guild_id !== event.guild_id) return false
  if (event.data?.name === 'статус') {
    const roles = ids(env.DISCORD_OFFICER_ROLE_IDS)
    return event.channel_id === env.DISCORD_ALERT_CHANNEL_ID &&
      Array.isArray(event.member.roles) && event.member.roles.some(role => roles.includes(role))
  }
  return ids(env.DISCORD_CHANNEL_IDS).includes(event.channel_id)
}

async function lookup(publisher, query, signal) {
  const response = await publisher.fetch('https://guild.internal/commands', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(query), redirect: 'manual', signal,
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    return
  }
  const result = await response.json()
  if (typeof result?.content === 'string' && result.content.trim() && result.content.length <= 2000) {
    return result.content
  }
}

// A service binding can outlive cancellation. Leave time to acknowledge Discord in three seconds.
async function boundedLookup(publisher, query) {
  const controller = new AbortController()
  let timer
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => {
      controller.abort()
      resolve(undefined)
    }, 1900)
  })
  try {
    return await Promise.race([lookup(publisher, query, controller.signal), deadline])
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname !== '/interactions' || url.search) return empty(404)
    if (request.method !== 'POST') return empty(405)
    const body = await verify(request, env.DISCORD_PUBLIC_KEY).catch(() => undefined)
    if (!body) return empty(401)
    let event
    try { event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) }
    catch { return empty(400) }
    if (event?.type === 1) return Response.json({ type: 1 })
    if (event?.type !== 2) return empty(400)
    if (!allowed(event, env)) return reply('Эта команда здесь недоступна.')
    const parsed = parseCommand(event.data)
    if (!parsed) return reply(event.data?.name === 'подписки'
      ? 'Укажите классы полностью, например «маг, воин». Для отключения введите «выкл». Подписки не изменены.'
      : 'Проверьте параметры команды и попробуйте ещё раз.')
    const result = await boundedLookup(env.PUBLISHER, {
      ...parsed, guildId: event.guild_id, userId: event.member.user.id,
      channelId: event.channel_id, interactionId: event.id,
    })
    return reply(result ?? 'Не удалось получить ответ от рассылки. Попробуйте ещё раз через минуту.')
  },
}
