import { newsLines } from './layout.mjs'
import { reviewNewsDelivery } from './release-review.mjs'
import { withEntities } from '../forever-spell-icons/entities.mjs'
import { newsTransport, checkedNewsEdit, newsFingerprint } from '../forever-spell-icons/publisher.mjs'
import { newsStatus } from '../forever-spell-icons/status.mjs'
import { destinationVerified, discordBot, messageAuthor, publicationEndpoints } from '../forever-spell-icons/discord-bot.mjs'
import { resolveEmojis } from '../forever-spell-icons/registry.mjs'
import { patchHint } from '../forever-spell-icons/patch-hint.mjs'
import { abilityLine, classTextures, withClassIcons, findNamedAbilities } from '../forever-spell-icons/ability-line.mjs'

const SNOWFLAKE = /^\d{17,20}$/
const WEBHOOK = /^https:\/\/discord\.com\/api\/(?:v10\/)?webhooks\/(\d{17,20})\/[\w-]+$/
const FIVE_MINUTES = 5 * 60 * 1000
const VERIFY_EVERY = 30 * 60 * 1000
const ONE_HOUR = 60 * 60 * 1000
const RETAIN_RECEIPTS = 14 * 24 * 60 * 60 * 1000
const MAX_DESCRIPTION = 4096
const PAYLOAD_ERRORS = new Set([400, 405, 413, 415, 422])
const DESTINATION_ERRORS = new Set([401, 403, 404])
const archivedReceiptKey = id => 'discord-news:receipt:' + id

function reviewDue(env, date) {
  if (!env.FINAL_REVIEW_SINCE) return false
  const since = Date.parse(env.FINAL_REVIEW_SINCE)
  if (!Number.isFinite(since) || !Number.isFinite(date)) throw Error('Invalid final review date')
  return date >= since
}

// Keep the approved wording only when the original still needs cosmetic repairs.
// The existing fingerprint check rejects any mismatch on reconstruction.
function revisedBase(before, after, linked) {
  if (before.title === after.title && before.description === after.description) return
  const description = after.description?.replace(/<:wow_[0-9a-f]{24}:\d{17,20}>\u00a0/g, '')
  const suffix = linked && '\n\n[Подробнее в «Патчи и баланс»](' + linked + ')'
  return { title: after.title, description: suffix && description?.endsWith(suffix)
    ? description.slice(0, -suffix.length) : description }
}

export function readArchivedReceipt(storage, articleId) {
  return storage.get(archivedReceiptKey(articleId))
}

export function discordWebhookVerified(state, webhookUrl, channel, now = Date.now(), bot) {
  const sender = bot && now >= bot.from ? bot : undefined
  const hookId = sender?.id ?? WEBHOOK.exec(webhookUrl ?? '')?.[1]
  return Boolean(hookId && state?.verifiedHook === hookId && state.channel === channel &&
    state.verifiedGuild === sender?.guildId &&
    Number.isFinite(state.verifiedAt) && state.verifiedAt <= now && now - state.verifiedAt < VERIFY_EVERY)
}

export function articleImage(url) {
  return /^https:\/\/wow\.zamimg\.com\/uploads\/blog\/images\/[a-z0-9._-]{1,250}\.(?:jpe?g|png|webp|gif)$/i.test(url ?? '')
    ? url : undefined
}

export function newsCard(article, { legacy = false } = {}) {
  if (!/^\d{1,16}$/.test(article.id)) throw new Error('Invalid Wowhead article ID')
  const lines = newsLines(article, legacy)
  let description = lines.join('\n')
  if (description.length > MAX_DESCRIPTION) {
    const continuation = '\n\nПодробности на Wowhead.'
    let length = continuation.length
    const kept = []
    for (const line of lines) {
      length += line.length + Number(kept.length > 0)
      if (length > MAX_DESCRIPTION) break
      kept.push(line)
    }
    description = kept.length ? kept.join('\n').trimEnd() + continuation : continuation.trim()
  }
  const image = articleImage(article.image)
  return {
    allowed_mentions: { parse: [] },
    flags: 4096,
    embeds: [{
      title: article.title,
      url: 'https://www.wowhead.com/forever/ru/news/' + article.id,
      color: 0xf99000,
      ...(description && { description }),
      ...(image && { image: { url: image } }),
      footer: { text: 'Оригинал на Wowhead · WoW Forever' },
      timestamp: new Date(article.date).toISOString(),
    }],
  }
}

export function newsTextures(card, abilities = []) {
  const description = card.embeds[0].description ?? ''
  return [...new Set([...classTextures(description), ...findNamedAbilities(description, withEntities(description, abilities)).map(a => a.texture)])]
}

export function withNewsEmojis(card, abilities, emojis) {
  const [embed] = card.embeds
  if (!emojis?.size || !embed.description) return card
  const lines = embed.description.split('\n')
  let remaining = MAX_DESCRIPTION - embed.description.length
  const description = lines.map(line => {
    const decorated = withClassIcons(abilityLine(line, withEntities(line, abilities), emojis, value => value), emojis)
    const cost = decorated.length - line.length
    if (cost > remaining) return line
    remaining -= cost
    return decorated
  }).join('\n')
  return { ...card, embeds: [{ ...embed, description }] }
}

// An idle retry may add the missing application emojis only if every other
// part of the confirmed card (including any related patch link) is unchanged.
function withoutIcons(embed) {
  return newsFingerprint({ ...embed,
    description: embed.description?.replace(/<:wow_[0-9a-f]{24}:\d{17,20}>\u00a0/g, '') })
}

async function missingIcons(embed, now, link, retry) {
  return { textHash: await withoutIcons(embed), ...(link && { link }),
    after: retry?.after ?? now + FIVE_MINUTES, attempts: retry?.attempts ?? 0 }
}

async function discord(fetcher, url, method, data, auth) {
  try {
    return await fetcher(url, {
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json', ...auth },
      ...(data && { body: JSON.stringify(data) }),
    })
  } catch {
    // Transport errors may contain the webhook URL. Keep the token out of logs.
    return undefined
  }
}

function confirmed(message, hookId, channel, bot) {
  return messageAuthor(message) === hookId && Boolean(message?.webhook_id) !== Boolean(bot) &&
    message?.channel_id === channel && typeof message.id === 'string' && SNOWFLAKE.test(message.id)
}

function retryDelay(response, data) {
  const seconds = [response.headers.get('retry-after'), data?.retry_after]
    .map(Number).filter(value => Number.isFinite(value) && value > 0)
  return Math.max(FIVE_MINUTES, ...seconds.map(value => Math.ceil(value * 1000)))
}

async function reconcile(state, command, fetcher, webhook, hookId, channel, currentTime, bot) {
  const [, id, action] = /^(\d{1,16}):(retry|\d{17,20}):[a-zA-Z0-9_-]{1,48}$/.exec(command) ?? []
  const queued = state.queue[id]
  if (!queued?.sending) return { issue: 'no matching unconfirmed post' }
  if (action === 'retry') {
    delete queued.sending
    delete queued.sendingHook
    delete queued.retryAt
  } else {
    const sender = bot && queued.sendingHook === bot.id ? bot : undefined
    if (sender) hookId = sender.id
    if (queued.sendingHook && queued.sendingHook !== hookId) return { issue: 'post was attempted by a different webhook' }
    const endpoints = publicationEndpoints(webhook, sender)
    const readback = await discord(fetcher, endpoints.message(action), 'GET', undefined, endpoints.headers)
    if (readback?.status === 429) {
      const data = await readback.json().catch(() => undefined)
      state.retryAt = currentTime() + retryDelay(readback, data)
      return { issue: 'Discord rate limited the recovery check' }
    }
    const message = readback?.ok ? await readback.json().catch(() => undefined) : undefined
    if (!confirmed(message, hookId, channel, sender) || message.id !== action ||
        message.embeds?.[0]?.url !== queued.card.embeds[0].url) return { issue: 'message did not match' }
    state.receipts[id] = { messageId: action, at: currentTime() }
    delete state.queue[id]
  }
  state.reconciled = [...state.reconciled, command].slice(-50)
  return { retryId: action === 'retry' ? id : undefined }
}

export async function publishNews(storage, env, published, fetcher = fetch, now = Date.now(), clock = Date.now,
  { blockedIds = [], images = [], withdrawnIds = [] } = {}) {
  const started = clock()
  const currentTime = () => now + Math.max(0, clock() - started)
  const cutoff = Date.parse(env.DISCORD_PUBLISH_SINCE)
  const channel = env.DISCORD_CHANNEL_ID
  const secret = env.DISCORD_NEWS_WEBHOOK
  const hookId = WEBHOOK.exec(secret ?? '')?.[1]
  if (!Number.isFinite(cutoff) || !SNOWFLAKE.test(channel ?? '') || !hookId) {
    throw new Error('Missing or invalid Discord news delivery configuration')
  }
  const bot = discordBot(env, channel)
  if (bot && env.NEWS_PUBLISHER) fetcher = newsTransport(env.NEWS_PUBLISHER, fetcher)
  const webhook = secret.replace('/api/webhooks/', '/api/v10/webhooks/')
  const key = 'discord-news'
  const saved = await storage.get(key)
  const state = saved ?? { channel, queue: {}, receipts: {}, reconciled: [] }
  if (state.channel !== channel) throw new Error('Discord news channel requires separate delivery history')
  const excluded = new Set((env.DISCORD_EXISTING_IDS ?? '').split(',').map(id => id.trim()))
  const blocked = new Set(blockedIds)
  const withdrawn = new Set(withdrawnIds)
  const wanted = (id, item) => item.date >= cutoff && !excluded.has(id) && !withdrawn.has(id)
  const eligible = (id, item) => wanted(id, item) && item.date <= now
  let pruned = false
  if (state.newsEdit?.until <= now) {
    delete state.newsEdit
    pruned = true
  }
  for (const [id, item] of Object.entries(state.queue)) {
    // Leave uncertain sends available for explicit reconciliation after a cutoff change.
    if (!item.sending && !wanted(id, item)) {
      delete state.queue[id]
      pruned = true
    }
  }
  const entries = published.filter(article => eligible(article.id, article)).sort((a, b) => a.date - b.date)
  const unblocked = entries.filter(article => !blocked.has(article.id))
  const known = new Set([...Object.keys(state.queue), ...Object.keys(state.receipts)])
  const additions = []
  let restored = false
  for (const article of unblocked) {
    if (known.has(article.id)) continue
    known.add(article.id)
    const receipt = await readArchivedReceipt(storage, article.id)
    if (receipt) {
      state.receipts[article.id] = receipt
      restored = true
    } else {
      additions.push(article)
    }
  }
  const space = Math.max(0, 120 - Object.keys(state.queue).length)
  for (const article of additions.slice(0, space)) {
    state.queue[article.id] = { date: article.date, card: newsCard(article),
      links: article.sourceBlizzardLinks ?? [], ...(article.catalogIncomplete && { catalogIncomplete: true }),
      ...(article.patchHint && { hint: article.patchHint }),
      ...(article.abilities?.length && { abilities: article.abilities }),
      ...(article.sourceHash && { sourceHash: article.sourceHash }) }
  }
  let repaired = false
  for (const article of unblocked) {
    const queued = state.queue[article.id]
    if (!queued || queued.sending) continue
    const revision = article.sourceHash && article.sourceHash !== queued.sourceHash
    const repair = queued.payloadRejected && (!queued.sourceHash || article.sourceHash)
    if (!revision && !repair) continue
    const card = newsCard(article)
    if (revision) {
      if (queued.reviewFailures) {
        delete queued.reviewFailures
        delete queued.retryAt
      }
      queued.links = article.sourceBlizzardLinks ?? []
      queued.hint = article.patchHint
      queued.catalogIncomplete = article.catalogIncomplete
      queued.sourceHash = article.sourceHash
      queued.date = article.date
      repaired = true
    }
    if (JSON.stringify(queued.abilities ?? []) !== JSON.stringify(article.abilities ?? [])) {
      queued.abilities = article.abilities ?? []
      repaired = true
    }
    if (JSON.stringify(card) === JSON.stringify(queued.card)) continue
    queued.card = card
    delete queued.payloadRejected
    delete queued.retryAt
    repaired = true
  }
  for (const [id, url] of images) {
    const queued = state.queue[id]
    if (!queued || queued.sending || blocked.has(id)) continue
    const image = articleImage(url)
    if (!image || queued.card.embeds[0].image?.url === image) continue
    queued.card.embeds[0].image = { url: image }
    if (queued.payloadRejected) {
      delete queued.payloadRejected
      delete queued.retryAt
    }
    repaired = true
  }
  if (additions.length > space) console.error('Discord news queue is full', { deferred: additions.length - space })
  // Keep receipts for any article still able to enter the current publication window.
  const liveIds = new Set(entries.map(article => article.id))
  for (const [id, receipt] of Object.entries(state.receipts)) {
    if (receipt.reviewBase && now - receipt.at > 48 * ONE_HOUR) {
      delete receipt.reviewBase
      pruned = true
    }
    if (!liveIds.has(id) && now - receipt.at > RETAIN_RECEIPTS) {
      // Checkpoint the compact receipt before evicting it from hot delivery state.
      // A failure between the two writes leaves both copies eligible for deduplication.
      await storage.put(archivedReceiptKey(id), receipt)
      delete state.receipts[id]
      pruned = true
    }
  }
  if (!saved || pruned || repaired || restored || additions.length && space) await storage.put(key, state)
  const list = () => Object.entries(state.queue)
  const result = sent => ({ sent, queued: list().length, uncertain: list().filter(([, item]) => item.sending).length,
    ...(list().some(([, item]) => item.reviewFailures >= 3) && { reviewBlocked: true }) })
  let activeSender = bot && now >= bot.from ? bot : undefined
  let fallback = false
  // A destination rejection is sender-specific. A 429 has no retryHook and
  // continues to pause both paths, including across sender changes.
  if (state.retryHook && (state.retryHook !== (activeSender?.id ?? hookId) || state.retryAt <= now)) {
    if (activeSender && state.retryHook === hookId) {
      state.legacyHook = hookId
      state.legacyRetryAt = state.retryAt
    }
    delete state.retryHook
    delete state.retryAt
    await storage.put(key, state)
  }
  const legacy = item => activeSender && item.date < activeSender.from
  const due = ([id, item]) => eligible(id, item) && !blocked.has(id) && !item.sending && (item.retryAt ?? 0) <= now &&
    !(legacy(item) && state.legacyHook === hookId && state.legacyRetryAt > now)
  const deferLegacy = status => {
    state.legacyHook = hookId
    state.legacyRetryAt = currentTime() + ONE_HOUR
    console.warn('Discord legacy webhook paused', { status })
  }
  const recovery = env.DISCORD_RECONCILE
  const shouldRecover = recovery && !state.reconciled.includes(recovery)
  if ((!shouldRecover && !list().some(due) && discordWebhookVerified(state, secret, channel, now, bot)) ||
      (state.retryAt ?? 0) > now) return result(0)

  const invalidateVerification = () => {
    delete state.verifiedHook
    delete state.verifiedGuild
    delete state.verifiedAt
    delete state.fallbackFor
  }
  const verifyDestination = async sender => {
    const endpoints = publicationEndpoints(webhook, sender)
    const name = sender ? 'bot' : 'webhook'
    const verify = async (target, matches) => {
      const response = await discord(fetcher, target, 'GET', undefined, endpoints.headers)
      const metadata = await response?.json().catch(() => undefined)
      if (response?.ok && matches(metadata)) return true
      if (sender && sender === activeSender && target === sender.channelUrl && sender.verified &&
          response?.status === 403 && metadata?.code === 50001 && env.DISCORD_WEBHOOK_FALLBACK === 'true' &&
          !shouldRecover && !list().some(([, item]) => item.sending)) {
        invalidateVerification()
        await storage.put(key, state)
        return false
      }
      if (sender !== activeSender && response?.status !== 429) {
        deferLegacy(response?.status)
        await storage.put(key, state)
        return false
      }
      invalidateVerification()
      if (response?.status === 429) state.retryAt = currentTime() + retryDelay(response, metadata)
      if (DESTINATION_ERRORS.has(response?.status)) {
        state.retryHook = sender?.id ?? hookId
        state.retryAt = currentTime() + ONE_HOUR
      }
      await storage.put(key, state)
      if (response?.ok) throw new Error('Discord news ' + name + ' returned a different channel or identity')
      const status = response?.status ?? 'connection error'
      const code = Number.isInteger(metadata?.code) ? ' / ' + metadata.code : ''
      throw new Error('Discord news ' + name + ' destination could not be verified (' + status + code + ')')
    }
    if (sender && !sender.verified) {
      await verify(sender.identityUrl, identity => identity?.id === sender.id && identity.bot === true)
      sender.verified = true
    }
    const verified = await verify(endpoints.target, metadata => destinationVerified(metadata, { bot: sender, channelId: channel, hookId, guildId: fallback ? bot.guildId : undefined }))
    if (!verified || sender !== activeSender) return verified
    const checkedAt = currentTime()
    if (!discordWebhookVerified(state, secret, channel, checkedAt, bot)) {
      const verifiedId = sender?.id ?? hookId
      const changed = state.verifiedHook !== verifiedId
      state.verifiedHook = verifiedId
      if (sender) state.verifiedGuild = sender.guildId
      else delete state.verifiedGuild
      if (fallback) state.fallbackFor = { id: bot.id, guildId: bot.guildId }
      else delete state.fallbackFor
      state.verifiedAt = checkedAt
      await storage.put(key, state)
      if (changed) console.log('Discord news ' + name + ' destination verified')
    }
    return true
  }
  if (!await verifyDestination(activeSender)) {
    // Definitive denial during read-only preflight, before any POST. Recheck the bot next cycle.
    fallback = true
    activeSender = undefined
    if (state.legacyHook === hookId && state.legacyRetryAt > now) return result(0)
    await verifyDestination(undefined)
    console.warn('News bot lost channel access, verified fallback webhook')
  }
  let deferredRetryId
  if (shouldRecover) {
    const { issue, retryId } = await reconcile(state, recovery, fetcher, webhook, hookId, channel, currentTime, bot)
    if (issue) console.warn('Discord news reconciliation deferred', { reason: issue })
    if (!issue || state.retryAt > now) await storage.put(key, state)
    if (state.retryAt > now) return result(0)
    // Let the next source check validate a manually unlocked card before it can send again.
    deferredRetryId = retryId
  }
  const batch = list().filter(entry => entry[0] !== deferredRetryId && due(entry))
    .sort(([, a], [, b]) => a.date - b.date)
  let sent = 0
  let attempts = 0
  for (const [index, [id, item]] of batch.entries()) {
    if (attempts >= 5) break
    if (!due([id, item])) continue
    const sender = activeSender && item.date >= activeSender.from ? activeSender : undefined
    const activeId = sender?.id ?? hookId
    const endpoints = publicationEndpoints(webhook, sender)
    if ((index > 0 || shouldRecover || sender !== activeSender) && !await verifyDestination(sender)) {
      if (sender === activeSender) break
      continue
    }
    attempts++
    const textures = sender && newsTextures(item.card, item.abilities)
    const emojis = sender ? await resolveEmojis(env.NEWS_PUBLISHER ?? env.SPELL_EMOJIS, textures) : undefined
    let card = withNewsEmojis(structuredClone(item.card), item.abilities, emojis)
    const linked = await appendRelatedPatch(env, item.links, card, item.hint)
    let reviewBase
    if (reviewDue(env, item.date)) {
      const article = { id, date: item.date, sourceHash: item.sourceHash, abilities: item.abilities,
        title: item.card.embeds[0].title, patchHint: item.hint, sourceBlizzardLinks: item.links }
      try {
        const before = structuredClone(card.embeds[0])
        card = await reviewNewsDelivery({ env, storage, article, card, emojis })
        reviewBase = revisedBase(before, card.embeds[0], linked)
        delete item.reviewFailures
      } catch {
        item.reviewFailures = (item.reviewFailures ?? 0) + 1
        item.retryAt = currentTime() + (item.reviewFailures >= 3 ? ONE_HOUR : FIVE_MINUTES)
        await storage.put(key, state)
        console.warn('Final news review deferred', { id })
        continue
      }
    }
    item.sending = true
    item.sendingHook = activeId
    await storage.put(key, state)
    const response = await discord(fetcher, endpoints.send, 'POST', card, endpoints.headers)
    const data = await response?.json().catch(() => undefined)
    const wrongDestination = sender && env.NEWS_PUBLISHER && response?.status === 502 && data?.wrongDestination === true ||
      response?.ok && (
        SNOWFLAKE.test(data?.channel_id ?? '') && data.channel_id !== channel ||
        SNOWFLAKE.test(messageAuthor(data) ?? '') && messageAuthor(data) !== activeId
      )
    const linkMatches = data?.embeds === undefined || data?.embeds?.[0]?.url === card.embeds[0].url
    if (response?.ok && linkMatches && confirmed(data, activeId, channel, sender)) {
      state.receipts[id] = { messageId: data.id, at: currentTime(), senderId: activeId,
        ...(sender && item.sourceHash && (item.catalogIncomplete || emojis.size < textures.length) &&
          { iconRetry: await missingIcons(card.embeds[0], currentTime(), linked),
            ...(!linked && (item.links?.length || item.hint) && env.GUILD_CATALOG === 'true' && { linkIcons: [...emojis] }) }),
        ...(!linked && item.sourceHash && (item.links?.length || item.hint) && env.GUILD_CATALOG === 'true' &&
          { linkCheck: currentTime() + 15 * 60_000 }),
        ...(item.sourceHash && { sourceHash: item.sourceHash, cardHash: await newsFingerprint(card.embeds[0]) }) }
      if (reviewBase && (state.receipts[id].iconRetry || state.receipts[id].linkCheck)) state.receipts[id].reviewBase = reviewBase
      delete state.queue[id]
      sent++
    } else if (PAYLOAD_ERRORS.has(response?.status) || DESTINATION_ERRORS.has(response?.status) || response?.status === 429) {
      delete item.sending
      delete item.sendingHook
      const rejectedAt = currentTime()
      console.warn('Discord rejected Wowhead news', { id, status: response.status })
      if (response.status === 429) {
        item.retryAt = state.retryAt = rejectedAt + retryDelay(response, data)
      } else if (DESTINATION_ERRORS.has(response.status)) {
        delete item.retryAt
        if (sender !== activeSender) deferLegacy(response.status)
        else {
          invalidateVerification()
          state.retryHook = activeId
          state.retryAt = rejectedAt + ONE_HOUR
        }
      } else {
        item.retryAt = rejectedAt + ONE_HOUR
        item.payloadRejected = true
      }
    } else {
      console.error('Discord news post needs reconciliation', { id, status: response?.status })
      if (wrongDestination) invalidateVerification()
    }
    await storage.put(key, state)
    if (wrongDestination) throw new Error('Discord news post returned a different channel or webhook')
    if (response?.status === 429 || sender === activeSender && DESTINATION_ERRORS.has(response?.status)) break
  }
  return result(sent)
}

async function catalog(env, route, fields) {
  if (env.GUILD_CATALOG !== 'true' || !env.NEWS_PUBLISHER) return
  try {
    const response = await env.NEWS_PUBLISHER.fetch('https://guild.internal/' + route, {
      method: 'POST', signal: AbortSignal.timeout(1500),
      body: JSON.stringify({ channelId: env.DISCORD_CHANNEL_ID, ...fields }),
    })
    if (response.ok) return await response.json()
  } catch { /* Optional context must never block the feed. */ }
  console.warn('Guild catalog unavailable', { route })
}

export async function syncNewsIndex(env, storage, published, blocked = false) {
  if (env.GUILD_CATALOG !== 'true') return
  const delivery = await storage.get('discord-news')
  const receipts = delivery?.receipts ?? {}
  blocked ||= Object.values(delivery?.queue ?? {}).some(item => item.payloadRejected || item.sending)
  const items = published.filter(a => SNOWFLAKE.test(receipts[a.id]?.messageId ?? ''))
    .map(({ title, date, id }) => ({ title, date, messageId: receipts[id].messageId }))
    .sort((a,b) => b.date - a.date).slice(0, 10)
  await catalog(env, 'news', { items, ...(blocked && { blocked: true }) })
}

export async function appendRelatedPatch(env, links, card, hint) {
  if (!links?.length && !hint) return
  const { url } = await catalog(env, 'links', { links: links ?? [], ...(hint && { hint }) }) ?? {}
  return addPatchLink(card, url)
}

function addPatchLink(card, url) {
  if (!/^https:\/\/discord\.com\/channels\/\d{17,20}\/\d{17,20}\/\d{17,20}$/.test(url ?? '')) return
  const embed = card.embeds[0]
  const description = [(embed.description ?? ''), '[Подробнее в «Патчи и баланс»](' + url + ')'].filter(Boolean).join('\n\n')
  if (description.length > MAX_DESCRIPTION) return
  embed.description = description
  return url
}

function editSender(env, delivery, owner, now) {
  if (!owner) return
  if (owner === env.DISCORD_BOT_ID) {
    const bot = discordBot(env, delivery.channel)
    if (bot && bot.from <= now) return { bot }
    return
  }
  if (WEBHOOK.exec(env.DISCORD_NEWS_WEBHOOK ?? '')?.[1] !== owner ||
      delivery.legacyHook === owner && delivery.legacyRetryAt > now) return
  return { webhook: env.DISCORD_NEWS_WEBHOOK.replace('/api/webhooks/', '/api/v10/webhooks/') }
}

// An href can change without altering the source's plain text hash.
const references = article => JSON.stringify([article.sourceBlizzardLinks ?? [], article.patchHint])

// Only receipt-backed articles can be edited. Older receipts require an explicit verified
// baseline from an editorial repair. Choosing a sender by date would break fallback posts.
export async function reviseNewsCard(storage, env, state, article, updated,
  { now = Date.now(), fetcher = fetch, previousCard, senderId, linkOnly = false, iconsOnly = false, proof } = {}) {
  const delivery = await storage.get('discord-news')
  const channel = env.DISCORD_CHANNEL_ID
  const receipt = delivery?.receipts?.[article.id]
  const messageId = receipt?.messageId
  if (!SNOWFLAKE.test(messageId ?? '') || delivery.channel !== channel || !SNOWFLAKE.test(channel ?? '') ||
      article.id !== updated.id || article.date !== updated.date || delivery.retryAt > now ||
      receipt.editRetry > now || delivery.queue?.[article.id]) return false
  const owner = receipt.senderId ?? senderId ?? WEBHOOK.exec(env.DISCORD_NEWS_WEBHOOK ?? '')?.[1]
  if (!owner || senderId && senderId !== owner) return false
  const sender = editSender(env, delivery, owner, now)
  if (!sender) return false
  const { bot, webhook } = sender
  const previousHash = receipt.cardHash ?? (previousCard && await newsFingerprint(previousCard.embeds[0]))
  if (!previousHash) return false
  const pending = delivery.newsEdit
  if (pending && (pending.id !== article.id || pending.article?.id !== article.id ||
      pending.article.date !== article.date || pending.messageId !== messageId || pending.until <= now ||
      pending.previousHash !== previousHash || pending.senderId && pending.senderId !== owner)) return false
  let embed
  let pendingHash
  let iconRetry
  let linkIcons
  let reviewBase
  let finalApproval
  const needsReview = reviewDue(env, updated.date)
  if (pending && pending.sourceHash === updated.sourceHash && references(pending.article) === references(updated)) {
    embed = pending.embed
    updated = pending.article
    pendingHash = pending.pendingHash
    iconRetry = pending.iconRetry
    linkIcons = pending.linkIcons
    reviewBase = pending.reviewBase
    finalApproval = pending.finalApproval
    // A replay must use the exact approved body. Never silently replace a
    // pending write that Discord might already have accepted.
    if (needsReview && finalApproval !== await newsFingerprint(embed)) {
      try {
        const card = await reviewNewsDelivery({ env, storage, article: updated,
          card: { embeds: [structuredClone(embed)] }, readonly: true })
        if (await newsFingerprint(card.embeds[0]) !== await newsFingerprint(embed)) return false
      } catch {
        return false
      }
    }
  } else {
    const base = newsCard(updated)
    if ((iconsOnly || linkOnly) && receipt.reviewBase) {
      reviewBase = receipt.reviewBase
      Object.assign(base.embeds[0], reviewBase)
    }
    const textures = bot && newsTextures(base, updated.abilities)
    // Never spend the emoji retry budget on a link-only check. Rebuild the
    // original partial set, even if Discord has gained new icons since then.
    const icons = linkOnly && receipt.linkIcons ? new Map(receipt.linkIcons) :
      bot && await resolveEmojis(env.NEWS_PUBLISHER ?? env.SPELL_EMOJIS, textures)
    if (iconsOnly && (!bot || !textures.length || icons.size !== textures.length)) return false
    const card = withNewsEmojis(base, updated.abilities, icons)
    // Late links may append to the exact original only. Never lose icons or change wording.
    if (linkOnly && await newsFingerprint(card.embeds[0]) !== previousHash) return false
    const linked = iconsOnly ? addPatchLink(card, proof?.link) :
      await appendRelatedPatch(env, updated.sourceBlizzardLinks, card, updated.patchHint)
    if (linkOnly && !linked && !pending) return false
    embed = card.embeds[0]
    if (iconsOnly && (await withoutIcons(embed) !== proof?.textHash ||
        ![...icons.values()].every(code => embed.description?.includes(code)))) return false
    if (needsReview) {
      try {
        const approved = await reviewNewsDelivery({ env, storage, article: updated,
          card: structuredClone(card), emojis: icons, readonly: linkOnly || iconsOnly })
        if (linkOnly || iconsOnly) {
          if (await newsFingerprint(approved.embeds[0]) !== await newsFingerprint(embed)) return false
        } else {
          reviewBase = revisedBase(embed, approved.embeds[0], linked)
          embed = approved.embeds[0]
        }
      } catch {
        const count = (receipt.reviewFailure?.hash === updated.sourceHash ? receipt.reviewFailure.count : 0) + 1
        receipt.reviewFailure = { hash: updated.sourceHash, count, until: updated.date + 48 * ONE_HOUR }
        receipt.editRetry = now + (count >= 3 ? ONE_HOUR : FIVE_MINUTES)
        await storage.put('discord-news', delivery)
        console.warn('Final news edit review deferred', { id: article.id })
        return false
      }
    }
    if (bot && (updated.catalogIncomplete || icons.size < textures.length) && (!linkOnly || receipt.iconRetry)) {
      iconRetry = await missingIcons(embed, now, linked, linkOnly ? receipt.iconRetry : undefined)
      if (!linked && (updated.patchHint || updated.sourceBlizzardLinks?.length) && env.GUILD_CATALOG === 'true') linkIcons = [...icons]
    }
    // Discord may already have applied this exact candidate before the response was lost.
    // A changed source can supersede it without accepting any other edit as a baseline.
    if (pending?.senderId === owner && pending.embed?.url === embed.url && pending.sourceHash === pending.article.sourceHash)
      pendingHash = await newsFingerprint(pending.embed)
  }
  const hash = await newsFingerprint(embed)
  const url = publicationEndpoints(webhook, bot).message(messageId)
  // Persist the precise candidate before the network call. An uncertain reply can be verified
  // without another translation, even if the model would have produced different wording.
  delivery.newsEdit = { id: article.id, messageId, senderId: owner, previousHash, pendingHash, sourceHash: updated.sourceHash,
    ...(needsReview && { finalApproval: hash }), ...(reviewBase && { reviewBase }),
    article: updated, embed, ...(iconsOnly && { iconsOnly }), ...(iconRetry && { iconRetry }),
    ...(linkIcons && { linkIcons }), until: now + 48 * ONE_HOUR }
  receipt.editRetry = now + FIVE_MINUTES
  await storage.put('discord-news', delivery)
  const response = bot && env.NEWS_PUBLISHER
    ? await discord(newsTransport(env.NEWS_PUBLISHER, fetcher), url, 'PATCH', { previousHash, pendingHash, embeds: [embed] })
    : await checkedNewsEdit(fetcher, url, bot?.auth, { senderId: owner, channel, messageId,
      bot: Boolean(bot), previousHash, pendingHash, embed }).catch(() => undefined)
  const result = await response?.json().catch(() => undefined)
  if (!response?.ok || result?.id !== messageId || result.hash !== hash) {
    if (response?.status === 429) delivery.retryAt = receipt.editRetry = now + retryDelay(response, result)
    else if ([400, 403, 404, 409].includes(response?.status)) {
      receipt.editRetry = now + 48 * ONE_HOUR
      delete delivery.newsEdit
    }
    await storage.put('discord-news', delivery)
    console.warn('Published news revision not verified', { id: article.id, status: response?.status })
    return false
  }
  delete delivery.newsEdit
  delete receipt.editRetry
  delete receipt.reviewFailure
  delete receipt.linkCheck
  if (iconRetry) receipt.iconRetry = iconRetry
  else delete receipt.iconRetry
  if (linkIcons) receipt.linkIcons = linkIcons
  else delete receipt.linkIcons
  if ((updated.patchHint || updated.sourceBlizzardLinks?.length) && env.GUILD_CATALOG === 'true' &&
      !embed.description?.includes('](https://discord.com/channels/')) receipt.linkCheck = now + 15 * 60_000
  if (reviewBase && (receipt.iconRetry || receipt.linkCheck)) receipt.reviewBase = reviewBase
  else delete receipt.reviewBase
  Object.assign(receipt, { senderId: owner, sourceHash: updated.sourceHash, cardHash: hash })
  // Keep the new source hash and the revised RSS entry together across a Worker restart.
  const commit = async tx => {
    const current = await tx.get('news')
    if (!current?.published.some(a => a.id === article.id && a.sourceHash === article.sourceHash)) return
    current.published = current.published.map(a => a.id === article.id ? updated : a)
    await tx.put('news', current)
    await tx.put('discord-news', delivery)
    return current.published
  }
  const published = storage.transaction ? await storage.transaction(commit) : await commit(storage)
  if (!published) return false
  state.published = published
  console.log('Published news revision verified', { id: article.id })
  return true
}

// Recheck at most one generated story on an idle cycle. The source must still contain the
// full body. Feed expiry, conflicting copies and a formatter deployment are not revisions.
export async function refreshPublishedNews(storage, env, state, sourceById,
  { now, fetcher, sourceHash, getAbilities, translate, review }) {
  const delivery = await storage.get('discord-news')
  if (!delivery || delivery.channel !== env.DISCORD_CHANNEL_ID || delivery.retryAt > now ||
      Object.keys(delivery.queue ?? {}).length) return
  const pending = delivery.newsEdit
  if (pending && (pending.until <= now || !sourceById.has(pending.id) ||
      !state.published.some(a => a.id === pending.id && a.date >= now - 48 * ONE_HOUR))) {
    delete delivery.newsEdit
    await storage.put('discord-news', delivery)
  }
  const cutoff = Date.parse(env.DISCORD_PUBLISH_SINCE)
  const excluded = new Set((env.DISCORD_EXISTING_IDS ?? '').split(',').map(id => id.trim()))
  let repaired = 0
  for (const article of state.published) {
    const receipt = delivery.receipts[article.id]
    const item = sourceById.get(article.id)
    if (!receipt?.cardHash || receipt.sourceHash !== article.sourceHash || !article.sourceHash ||
        !item?.body || item.date !== article.date || !(item.date >= cutoff && item.date <= now) ||
        now - item.date > 48 * ONE_HOUR || excluded.has(article.id) || receipt.editRetry > now ||
        delivery.newsEdit && delivery.newsEdit.id !== article.id ||
        !editSender(env, delivery, receipt.senderId, now)) continue
    const hash = await sourceHash(item)
    if (receipt.reviewFailure && receipt.reviewFailure.hash !== hash) {
      delete receipt.reviewFailure
      await storage.put('discord-news', delivery)
    }
    if (hash === article.sourceHash) {
      // Only a digest matched to the exact source revision can supersede live copy.
      // Re-read the ledger in reviseNewsCard and stop on any uncertain write.
      if (review && !delivery.newsEdit?.iconsOnly) {
        const copy = await review(item)
        if (copy && (article.title !== copy.title || article.description !== copy.description ||
            JSON.stringify(article.highlights ?? []) !== JSON.stringify(copy.highlights ?? []))) {
          if (!await reviseNewsCard(storage, env, state, article, { ...article, ...copy }, { now, fetcher })) return
          if (++repaired >= 3 || delivery.newsEdit) return true
          continue
        }
      }
      if (repaired) continue
      const retry = receipt.iconRetry
      if (delivery.newsEdit?.iconsOnly || retry && !delivery.newsEdit && now >= retry.after) {
        if (!delivery.newsEdit) {
          retry.attempts++
          retry.after = now + retry.attempts * ONE_HOUR
          if (retry.attempts >= 3) delete receipt.iconRetry
          await storage.put('discord-news', delivery)
        }
        let updated = delivery.newsEdit?.article ?? article
        if (!delivery.newsEdit && article.catalogIncomplete) {
          if (!getAbilities) return
          let incomplete = false
          let abilities
          try { abilities = await getAbilities(item, () => { incomplete = true }) } catch { return }
          if (incomplete || article.abilities?.some(old => !abilities.some(a =>
            a.name === old.name && a.classSlug === old.classSlug && a.texture === old.texture))) return
          updated = { ...article, abilities, patchHint: patchHint(item, abilities) }
          delete updated.catalogIncomplete
        }
        return reviseNewsCard(storage, env, state, article, updated, { now, fetcher, iconsOnly: true, proof: retry })
      }
      if (env.GUILD_CATALOG === 'true' && receipt.linkCheck &&
          (delivery.newsEdit?.sourceHash === hash || !delivery.newsEdit && now >= receipt.linkCheck)) {
        receipt.linkCheck = now + ONE_HOUR
        await storage.put('discord-news', delivery)
        const updated = { ...article, sourceBlizzardLinks: item.sourceBlizzardLinks, patchHint: patchHint(item, article.abilities) }
        return reviseNewsCard(storage, env, state, article, updated, { now, fetcher, linkOnly: true })
      }
      if (delivery.newsEdit?.id === item.id) {
        delete delivery.newsEdit
        await storage.put('discord-news', delivery)
      }
      continue
    }
    if (repaired) continue
    const candidate = delivery.newsEdit?.sourceHash === hash ? delivery.newsEdit.article : undefined
    let updated = candidate && { ...candidate, patchHint: patchHint(item, candidate.abilities), sourceBlizzardLinks: item.sourceBlizzardLinks }
    if (!updated) {
      let abilities = []
      let catalogIncomplete = false
      if (getAbilities) {
        try { abilities = await getAbilities(item, () => { catalogIncomplete = true }) } catch {
          receipt.editRetry = now + ONE_HOUR
          await storage.put('discord-news', delivery)
          return
        }
      }
      const reviewed = await translate({ ...item, abilities })
      if (!reviewed) return
      if (reviewed.error || reviewed.needsReview || !reviewed.translation?.description) {
        const failures = (receipt.reviewFailure?.count ?? 0) + 1
        receipt.reviewFailure = { hash, count: failures, until: item.date + 48 * ONE_HOUR }
        receipt.editRetry = now + (failures >= 3 ? 24 : 1) * ONE_HOUR
        await storage.put('discord-news', delivery)
        return
      }
      updated = { id: item.id, date: item.date, link: article.link, ...reviewed.translation, sourceHash: hash,
        status: newsStatus(item), abilities, ...(catalogIncomplete && { catalogIncomplete }), patchHint: patchHint(item, abilities), sourceBlizzardLinks: item.sourceBlizzardLinks,
        image: item.image ?? article.image }
    }
    return reviseNewsCard(storage, env, state, article, updated, { now, fetcher })
  }
}

// Approved editorial copy applies only to this published article and this translation defect.
const corrections = new Map([['384199', {
  originalTitle: 'Снижение стоимости расходников в WoW: Forever',
  defect: 'в подземелье Подземелье',
  title: 'На рейдовые расходники скоро понадобится меньше материалов',
  description: 'Игроки жалуются, что собирать расходники на рейды становится всё дороже. Джош Гринфилд рассказал, что уже изменили и чего ждать дальше.',
  highlights: [
    'Уже в игре — ящики за Undermine Real стали ценнее, а их содержимого стало больше.',
    'В ближайшее время — на изготовление многих зелий, эликсиров и настоев будет уходить заметно меньше материалов. Точных цифр и даты пока нет.',
    'Совет для освоения босса — начните с еды или настоя, пока учите механики. Полный набор расходников пригодится, когда уже близки к убийству.',
  ],
}]])

// Never create another message. Read back the original sender, article and text before changing an embed.
export async function correctPublishedCard(storage, env, saved, fetcher) {
  const article = saved.published.find(a => {
    const fix = corrections.get(a.id)
    return fix && a.title === fix.originalTitle && a.highlights?.some(line => line.includes(fix.defect))
  })
  if (!article) return
  const { defect, title, description, highlights } = corrections.get(article.id)
  const state = await storage.get('discord-news')
  const id = state?.receipts?.[article.id]?.messageId
  const hookId = WEBHOOK.exec(env.DISCORD_NEWS_WEBHOOK ?? '')?.[1]
  if (!hookId || !SNOWFLAKE.test(id ?? '') || state.channel !== env.DISCORD_CHANNEL_ID ||
      state.retryAt > Date.now() || state.correctionRetry > Date.now()) return
  const corrected = { ...article, title, description, highlights }
  const card = newsCard(corrected)
  const [embed] = card.embeds
  const url = publicationEndpoints(env.DISCORD_NEWS_WEBHOOK.replace('/api/webhooks/', '/api/v10/webhooks/')).message(id)
  const matches = data => confirmed(data, hookId, state.channel) && data.id === id &&
    data.embeds?.length === 1 && data.embeds[0].url === embed.url
  const final = data => matches(data) && data.embeds[0].title === title && data.embeds[0].description === embed.description
  const original = await discord(fetcher, url, 'GET')
  let data = original?.ok && await original.json()
  let response = original
  if (matches(data) && data.embeds[0].description?.includes(defect) &&
      data.embeds[0].description === newsCard(article, { legacy: true }).embeds[0].description && data.embeds[0].title === article.title) {
    if (reviewDue(env, corrected.date)) {
      const approved = await reviewNewsDelivery({ env, storage, article: corrected, card: structuredClone(card), readonly: true })
      if (await newsFingerprint(approved.embeds[0]) !== await newsFingerprint(embed)) return
    }
    response = await discord(fetcher, url, 'PATCH', { embeds: [embed], allowed_mentions: { parse: [] } })
    data = response?.ok && await response.json()
  }
  if (!final(data)) {
    const delay = response?.status === 429 ? retryDelay(response, await response.json().catch(() => null)) : ONE_HOUR
    await storage.put('discord-news', { ...state, correctionRetry: Date.now() + delay })
    console.warn('News correction not verified', { article: article.id })
    return
  }
  const current = await storage.get('news')
  current.published = current.published.map(a => a.id === article.id && a.sourceHash === article.sourceHash ? corrected : a)
  if (state.correctionRetry) {
    delete state.correctionRetry
    await storage.put('discord-news', state)
  }
  await storage.put('news', current)
  saved.published = current.published
  console.log('News correction verified', { article: article.id })
}
