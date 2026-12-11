import { discordBot } from './discord-bot.mjs'

// This module is bundled with both Workers. The bot credential lives only in the private Worker.
export const guild = '900000000000000001'
export const application = '900000000000000010'
export const newsChannel = '900000000000000003'
export const patchChannel = '900000000000000005'
const api = 'https://discord.com/api/v10'
const internal = 'https://publisher.internal'
const channelPath = '/channels/' + newsChannel
const messagePath = channelPath + '/messages'

function allowed(method, path) {
  if (method === 'POST') return path === messagePath
  if (method === 'GET' && (path === '/users/@me' || path === channelPath)) return true
  return (method === 'GET' || method === 'PATCH') && path.startsWith(messagePath + '/') &&
    /^\d{17,20}$/.test(path.slice(messagePath.length + 1))
}

// Discord adds image dimensions, proxy URLs and fractional seconds to the original embed.
// Compare the publisher-controlled fields only, including any icons and related-patch links.
export async function newsFingerprint(embed) {
  const content = JSON.stringify([embed.title, embed.url, embed.description, embed.image?.url,
    embed.color, embed.footer?.text, Date.parse(embed.timestamp)])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('')
}

// An edit is never a new message. A lost PATCH response is recovered by the next GET.
export async function checkedNewsEdit(transport, url, auth, { senderId, channel, messageId, bot, previousHash, pendingHash, embed }) {
  const call = (method, body) => transport(url, {
    method, redirect: 'manual', signal: AbortSignal.timeout(8000),
    headers: { ...auth, 'Content-Type': 'application/json' }, body,
  })
  const desired = await newsFingerprint(embed)
  let response = await call('GET')
  for (const phase of ['read', 'verify']) {
    const data = await response.json().catch(() => undefined)
    if (!response.ok) return Response.json({ retry_after: data?.retry_after }, {
      status: response.status >= 400 ? response.status : 502,
      headers: response.headers.has('retry-after') ? { 'retry-after': response.headers.get('retry-after') } : {},
    })
    const owned = bot ? !data?.webhook_id && data?.author?.bot === true && data.author.id === senderId :
      data?.webhook_id === senderId
    const current = data?.embeds?.[0]
    if (!owned || data.channel_id !== channel || data.id !== messageId || data.embeds?.length !== 1 ||
        current?.url !== embed.url || data.content || data.attachments?.length || data.components?.length ||
        current.author || current.thumbnail || current.fields?.length || current.footer?.icon_url) {
      return new Response(null, { status: 409 })
    }
    const hash = await newsFingerprint(current)
    if (hash === desired) return Response.json({ id: messageId, hash })
    if (phase === 'verify' || hash !== previousHash && hash !== pendingHash) return new Response(null, { status: 409 })
    response = await call('PATCH', JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }))
  }
}

export async function newsSettings(env, storage, refresh = false) {
  if (!env.NEWS_PUBLISHER) return env
  const key = 'publisherSettings'
  const previous = await storage.get(key)
  let settings = previous
  if (refresh) {
    const response = await env.NEWS_PUBLISHER.fetch(internal + '/settings', { signal: AbortSignal.timeout(6000) })
    if (!response.ok) throw new Error('Discord publisher settings unavailable')
    settings = await response.json()
    if (!settings || settings.channel !== env.DISCORD_CHANNEL_ID || settings.channel !== newsChannel ||
        settings.id !== application || settings.guild !== guild ||
        !(settings.from === null || typeof settings.from === 'string' && Number.isFinite(Date.parse(settings.from)))) {
      throw new Error('Discord publisher settings mismatch')
    }
    if (JSON.stringify(previous) !== JSON.stringify(settings)) await storage.put(key, settings)
  }
  if (!settings) throw new Error('Awaiting Discord publisher settings')
  return { ...env, DISCORD_BOT_FROM: settings.from, DISCORD_BOT_ID: settings.id, DISCORD_GUILD_ID: settings.guild }
}

export function newsTransport(binding, fallback) {
  return (url, options) => {
    if (!url.startsWith(api + '/') || url.startsWith(api + '/webhooks/')) return fallback(url, options)
    const path = url.slice(api.length)
    if (!allowed(options.method, path)) throw new Error('Unsupported news operation')
    return binding.fetch(internal + path, options)
  }
}

export async function publishRequest(request, env, transport = fetch) {
  const { pathname } = new URL(request.url)
  if (request.method === 'GET' && request.url === internal + '/settings') {
    const active = discordBot(env, newsChannel)
    if (env.DISCORD_CHANNEL_ID !== patchChannel || active && (active.id !== application || active.guildId !== guild)) {
      return new Response(null, { status: 403 })
    }
    return Response.json({ id: application, guild, channel: newsChannel, from: env.DISCORD_BOT_FROM || null })
  }
  if (request.url !== internal + pathname || !allowed(request.method, pathname)) {
    return new Response(null, { status: 404 })
  }
  const bot = discordBot(env, newsChannel)
  if (!bot || bot.id !== application || bot.guildId !== guild || env.DISCORD_CHANNEL_ID !== patchChannel ||
      !bot.auth || request.method !== 'GET' && Date.now() < bot.from) return new Response(null, { status: 403 })
  let body
  if (request.method !== 'GET') {
    const card = await request.json().catch(() => null)
    if (!Array.isArray(card?.embeds) || card.embeds.length !== 1 ||
        !/^https:\/\/www\.wowhead\.com\/forever\/ru\/news\/\d{1,16}$/.test(card.embeds[0]?.url ?? '')) {
      return new Response(null, { status: 400 })
    }
    if (request.method === 'PATCH') {
      const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
      if (!digest(card.previousHash) || card.pendingHash !== undefined && !digest(card.pendingHash))
        return new Response(null, { status: 400 })
      return checkedNewsEdit(transport, api + pathname, bot.auth, {
        senderId: application, channel: newsChannel, messageId: pathname.slice(messagePath.length + 1),
        bot: true, previousHash: card.previousHash, pendingHash: card.pendingHash, embed: card.embeds[0],
      })
    }
    body = JSON.stringify({ embeds: card.embeds, allowed_mentions: { parse: [] }, flags: 4096 })
  }
  const response = await transport(api + pathname, {
    method: request.method, redirect: 'manual', signal: AbortSignal.timeout(9000),
    headers: { ...bot.auth, 'Content-Type': 'application/json' }, body,
  })
  // Return only the receipt fields required for verification and reconciliation.
  const data = await response.json().catch(() => null)
  const headers = {}
  if (response.headers.has('retry-after')) headers['retry-after'] = response.headers.get('retry-after')
  if (!response.ok) {
    return Response.json({ code: data?.code, retry_after: data?.retry_after },
      { status: response.status >= 400 ? response.status : 502, headers })
  }
  if (pathname === '/users/@me') return Response.json({ id: data?.id, bot: data?.bot })
  if (pathname === channelPath) return Response.json({ id: data?.id, guild_id: data?.guild_id, type: data?.type })
  if (data?.author?.id !== application || data?.author?.bot !== true || data.webhook_id ||
      data.channel_id !== newsChannel) {
    // Preserve the halt signal without forwarding unrelated Discord identifiers.
    const wrongDestination = Boolean(data?.webhook_id || data?.author?.id && data.author.id !== application ||
      data?.channel_id && data.channel_id !== newsChannel)
    return Response.json({ wrongDestination }, { status: 502 })
  }
  return Response.json({ id: data.id, author: { id: application, bot: true }, channel_id: newsChannel,
    embeds: [{ url: data.embeds?.[0]?.url }] })
}
