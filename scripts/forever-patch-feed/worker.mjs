import { afterSync, guildRequest, indexPatch, probeBot, subscriptionSweep } from './guild.mjs'
import { publishRequest } from '../forever-spell-icons/publisher.mjs'
import { findNamedAbilities } from '../forever-spell-icons/ability-line.mjs'
import { withEntities } from '../forever-spell-icons/entities.mjs'
import { spellbookLookup } from '../forever-spell-icons/spellbook-cache.mjs'
import { emojiRegistry, resolveEmojis } from '../forever-spell-icons/registry.mjs'
export { SpellEmojis } from '../forever-spell-icons/registry.mjs'
import { destinationVerified, discordBot, messageAuthor, publicationEndpoints } from '../forever-spell-icons/discord-bot.mjs'
import { articleIndex, extractArticle, FEED, formatPatch, isPatchGuid, NOTES, readArticle, readFeed, SITE } from './format.mjs'
import { clearPending, PENDING_ALERT, reportHealth, reportNewsHealth, savePending } from './alerts.mjs'
import { isOfficialGuid, mechanicsCovered, officialPostKey, readOfficialHotfixes } from './official.mjs'
import { russianArticle } from './russian.mjs'
import { editPatch, checkedCards, EditorialHold } from './patch-editor.mjs'
import { reviewPatchDelivery } from './release-patch.mjs'

const RECHECK_AGE = 14 * 24 * 60 * 60 * 1000
const FORMAT_VERSION = 11
const DELIVERY_RETRY_VERSION = 7
const REQUEST_TIMEOUT = 20_000
const MAX_REQUESTS = 40
const MAX_OFFICIAL_REQUESTS = 16
const MAX_SOURCE_RUN_BYTES = 12 * 1024 * 1024
const MAX_OFFICIAL_RUN_BYTES = 4 * 1024 * 1024
export const MAX_SOURCE_PAGE_BYTES = 3 * 1024 * 1024
export const MAX_RSS_BYTES = 512 * 1024
const MAX_ARTICLE_SNAPSHOT = 96 * 1024
const COMPACT_MESSAGE_BYTES = 6500
const INBOX_SCAN_SIZE = 200
const ITEM_RETRY_DELAY = 60 * 60 * 1000
const TRANSIENT_DELIVERY_RETRY_DELAY = 30 * 60 * 1000
const SNOWFLAKE = /^\d+$/

class RequestBudgetError extends Error {
  constructor(message = 'Request budget exhausted; queued work will resume on the next run') { super(message) }
}

class PatchSourceError extends Error {}

class DestinationMismatchError extends Error {}

class DiscordConnectionError extends Error {}

async function source(url, { allowMissing, label = 'ForeverChanges', ...options } = {}, fetcher) {
  const response = await fetcher(url, {
    ...options, redirect: 'manual', signal: AbortSignal.timeout(REQUEST_TIMEOUT),
  })
  if (!response.ok && !(response.status === 304 && options.headers?.['If-None-Match']) &&
      !(response.status === 404 && allowMissing)) {
    throw new Error(`${label} returned HTTP ${response.status}`)
  }
  return response
}

export function sourceReader(budget = MAX_SOURCE_RUN_BYTES, label = 'ForeverChanges') {
  let total = 0
  return async (response, limit) => {
    if (!response.body) throw new Error(`${label} response body is missing`)
    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    const parts = []
    let bytes = 0
    try {
      for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
        bytes += chunk.value.byteLength
        total += chunk.value.byteLength
        if (total > budget) {
          throw new RequestBudgetError('Source byte budget exhausted; queued work will resume on the next run')
        }
        if (bytes > limit) throw new Error(`${label} response exceeds the source size limit`)
        parts.push(decoder.decode(chunk.value, { stream: true }))
      }
      parts.push(decoder.decode())
      return parts.join('')
    } catch (error) {
      await reader.cancel().catch(() => {})
      throw error
    } finally {
      reader.releaseLock()
    }
  }
}

async function fingerprint(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

function endpoint(secret) {
  if (!/^https:\/\/discord\.com\/api\/(?:v10\/)?webhooks\/\d+\/[\w-]+$/.test(secret ?? '')) {
    throw new Error('DISCORD_WEBHOOK must be a Discord incoming webhook URL')
  }
  return secret.replace('/api/webhooks/', '/api/v10/webhooks/')
}

class DiscordError extends Error {
  constructor(status, code, retryAfter) {
    super(`Discord returned HTTP ${status}${Number.isInteger(code) ? ' (code ' + code + ')' : ''}`)
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

class LargeDiscordEditError extends DiscordError {}

function discordUnavailable(error) {
  return error instanceof DestinationMismatchError ||
    error instanceof DiscordError && ([401, 403, 429].includes(error.status) ||
    error.status === 404 && error.code === 10015)
}

// An old sender can lose access after cutover. Report its failed edit, but
// leave the independently verified active sender available for new cards.
function stopDelivery(error, ownerId, bot, now, signals) {
  if (!discordUnavailable(error)) return false
  if (!bot || bot.unavailable || !ownerId || error.status === 429 || (ownerId === bot.id) === (now >= bot.from)) return true
  signals.unavailableSender = ownerId
  return false
}

function rejectedPayload(error) {
  return error instanceof DiscordError && [400, 405, 413, 415, 422].includes(error.status)
}

function transientDiscordFailure(error) {
  return error instanceof DiscordConnectionError ||
    error instanceof DiscordError && (error.status === 408 || error.status >= 500)
}

async function discord(fetcher, url, method, payload, multipart = false, auth) {
  // Fetch errors can include the webhook token. Report only the method and outcome.
  let response
  const json = payload && JSON.stringify(payload)
  let body = json
  if (multipart) {
    body = new FormData()
    body.set('payload_json', json)
  }
  try {
    response = await fetcher(url, {
      method, redirect: 'manual',
      headers: multipart ? auth : { 'Content-Type': 'application/json', ...auth },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    })
  } catch (error) {
    if (error instanceof RequestBudgetError) throw error
    const token = new URL(url).pathname.split('/')[5]
    const detail = !auth && error instanceof Error ? error.message
      .replaceAll(token, '[redacted]')
      .replace(/https?:\/\/[^\s'"]+/gi, '[URL]')
      .replace(/\/webhooks\/[^\s'"]+/gi, '/webhooks/[redacted]')
      .replace(/[\r\n]/g, ' ').slice(0, 160) : ''
    throw new DiscordConnectionError(`Discord ${method} connection failed${detail ? ' (' + detail + ')' : ''}`)
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}))
    const retryAfter = Math.max(0, ...[response.headers.get('Retry-After'), data?.retry_after]
      .map(value => value === null || value === '' ? NaN : Number(value))
      .filter(Number.isFinite))
    throw new DiscordError(response.status, data?.code, retryAfter)
  }
  return response
}

function messageMatches(data, destination, id = data?.id) {
  return typeof id === 'string' && SNOWFLAKE.test(id) && data?.id === id &&
    data.channel_id === destination.channelId && messageAuthor(data) === destination.hookId &&
    Boolean(data.webhook_id) !== Boolean(destination.bot)
}

async function validateDestination(fetcher, webhook, destination) {
  const bot = destination.bot
  if (bot && !bot.verified) {
    const response = await discord(fetcher, bot.identityUrl, 'GET', undefined, false, bot.auth)
    const actual = await response.json().catch(() => null)
    if (actual?.id !== bot.id || actual.bot !== true) {
      throw new DestinationMismatchError('Discord bot token belongs to a different application')
    }
    bot.verified = true
  }
  const endpoints = publicationEndpoints(webhook, destination.bot)
  const metadata = await discord(fetcher, endpoints.target, 'GET', undefined, false, endpoints.headers)
  const actual = await metadata.json().catch(() => null)
  if (destinationVerified(actual, destination)) return
  if (bot) throw new DestinationMismatchError('Discord bot channel or guild differs')
  if (actual?.channel_id === destination.channelId && actual?.id === destination.hookId) {
    throw new DestinationMismatchError('Discord webhook belongs to a different guild')
  }
  throw new DestinationMismatchError('Discord webhook belongs to a different channel or webhook')
}

async function changeMessage(fetcher, webhook, destination, id, method, payload) {
  const endpoints = publicationEndpoints(webhook, destination.bot)
  const url = endpoints.message(id)
  const send = async multipart => {
    await validateDestination(fetcher, webhook, destination)
    try {
      const response = await discord(fetcher, url, method, payload, multipart, endpoints.headers)
      if (method === 'PATCH' && response.status !== 204) {
        const receipt = await response.json().catch(() => null)
        if (!messageMatches(receipt, destination, id)) {
          throw new DestinationMismatchError('Discord response did not confirm the edited message, sender and channel')
        }
      } else {
        await response.body?.cancel().catch(() => {})
      }
    } catch (error) {
      // Discord has returned HTTP 500 for a large edit that fits its embed limits.
      // Only a PATCH to a known message can be retried in compact form safely.
      if (method === 'PATCH' && error instanceof DiscordError && error.status === 500 &&
          new TextEncoder().encode(JSON.stringify(payload)).length > COMPACT_MESSAGE_BYTES) {
        throw new LargeDiscordEditError(error.status, error.code, error.retryAfter)
      }
      throw error
    }
  }
  try {
    await send(false)
  } catch (error) {
    if (!payload || !(error instanceof DiscordError) || error.status !== 413) throw error
    await send(true)
  }
}

function messageBody(payload) {
  return { embeds: payload.embeds, allowed_mentions: payload.allowed_mentions }
}

function embedContent(embeds) {
  return embeds.map(({ title, color, description, author }) => ({
    title, color, description,
    author: author && { name: author.name, icon_url: author.icon_url },
  }))
}

async function assertUnclaimedMessage(store, key, messageId) {
  let startAfter
  for (;;) {
    const records = await store.list({ prefix: 'patch:', startAfter, limit: INBOX_SCAN_SIZE })
    for (const [otherKey, otherState] of records) {
      if (otherKey !== key &&
          (otherState.ids?.includes(messageId) || otherState.pendingReceipt === messageId)) {
        throw new Error('Recovery message is already claimed by another patch')
      }
    }
    if (records.size < INBOX_SCAN_SIZE) return
    startAfter = [...records.keys()].at(-1)
  }
}

async function recover(command, store, webhook, destination, legacy, fetcher, bot) {
  if (!command) return
  let request
  try { request = JSON.parse(command) } catch { throw new Error('Invalid DISCORD_RECOVERY JSON') }
  const { id, guid, part, action, messageId } = request ?? {}
  if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) ||
      !(isPatchGuid(guid) || isOfficialGuid(guid)) ||
      !Number.isSafeInteger(part) || part < 1 ||
      !(action === 'adopt' && typeof messageId === 'string' && SNOWFLAKE.test(messageId) ||
        action === 'retry' && messageId === undefined)) {
    throw new Error('Invalid DISCORD_RECOVERY fields')
  }
  const receipt = 'recovery:' + id
  const operation = { guid, part, action, messageId: messageId ?? null }
  const previous = await store.get(receipt)
  if (previous) {
    if (JSON.stringify(previous) !== JSON.stringify(operation)) throw new Error('Recovery command ID is already in use')
    return
  }
  const key = 'patch:' + guid
  const state = await store.get(key)
  if (bot && state?.hookId === bot.id) {
    if (bot.unavailable) return
    destination = { ...destination, bot, hookId: bot.id }
  }
  if (state?.pending !== part || state.ids.length !== part - 1 ||
      (state.hookId ?? legacy.hookId) !== destination.hookId) {
    throw new Error('Recovery does not match pending delivery on this webhook')
  }
  if (action === 'adopt') {
    const endpoints = publicationEndpoints(webhook, destination.bot)
    const response = await discord(fetcher, endpoints.message(messageId), 'GET', undefined, false, endpoints.headers)
      .catch(error => {
        if (error instanceof DiscordError) error.recoveryOwnerId = destination.hookId
        throw error
      })
    const data = await response.json().catch(() => null)
    if (!messageMatches(data, destination, messageId) || state.ids.includes(messageId) ||
        (state.pendingReceipt && state.pendingReceipt !== messageId) ||
        (state.pendingContent && (!Array.isArray(data.embeds) ||
          await fingerprint(embedContent(data.embeds)) !== state.pendingContent))) {
      throw new Error('Recovery message does not match this webhook, channel, and pending content')
    }
    await assertUnclaimedMessage(store, key, messageId)
    state.ids.push(messageId)
    delete state.retryFromSnapshot
  } else {
    state.retryFromSnapshot = true
  }
  state.hookId = destination.hookId
  state.hash = null
  await Promise.all([clearPending(store, guid, state, { [receipt]: operation }), store.delete('source')])
  console.log('ForeverChanges delivery recovered', { guid, part, action })
}

function clearSnapshot(record) {
  if (!Object.hasOwn(record, 'article') && !Object.hasOwn(record, 'articleVersion')) return false
  delete record.article
  delete record.articleVersion
  return true
}

const inboxKeyFor = guid => (isOfficialGuid(guid) ? 'blizzardInbox:' : 'inbox:') + guid

async function saveDeliveryResult(store, key, state, record) {
  delete state.retryFromSnapshot
  if (clearSnapshot(record)) {
    await store.put({ [key]: state, [inboxKeyFor(record.entry.guid)]: record })
  } else {
    await store.put(key, state)
  }
}

async function saveSnapshot(store, record, article) {
  const serialized = JSON.stringify(article)
  if (record.articleVersion === FORMAT_VERSION && JSON.stringify(record.article) === serialized) return
  const key = inboxKeyFor(record.entry.guid)
  if (new TextEncoder().encode(serialized).length <= MAX_ARTICLE_SNAPSHOT) {
    record.article = article
    record.articleVersion = FORMAT_VERSION
    await store.put(key, record)
  } else {
    if (clearSnapshot(record)) await store.put(key, record)
    console.warn('ForeverChanges patch exceeds archived snapshot size', { guid: record.entry.guid })
  }
}

async function publish(record, article, payloads, store, webhook, destination, legacy, fetcher) {
  const { entry } = record
  const key = 'patch:' + entry.guid
  const state = await store.get(key) ?? { ids: [], hash: null, hookId: destination.hookId }
  if (state.tombstone) return false
  if (destination.bot) state.botOwner = destination.bot.id
  if ((state.ids.length || state.pending) && (state.hookId ?? legacy.hookId) !== destination.hookId) {
    state.hookId ??= legacy.hookId
    state.retired = true
    await saveDeliveryResult(store, key, state, record)
    console.log('ForeverChanges publication owned by a different webhook', { guid: entry.guid })
    return false
  }
  if (state.pending) throw new Error(`Discord delivery needs reconciliation for ${entry.guid}, part ${state.pending}`)
  state.hookId = destination.hookId
  state.partHashes ??= []
  const hash = await fingerprint(payloads)
  if (state.hash === hash) {
    if (article.editorHash && article.editorHash !== state.editorHash) {
      state.editorHash = article.editorHash
      await saveDeliveryResult(store, key, state, record)
    }
    return false
  }
  // Only keep the text while a confirmed delivery is still outstanding.
  await saveSnapshot(store, record, article)
  if (state.hash) {
    state.hash = null
    await store.put(key, state)
  }

  for (const [part, payload] of payloads.entries()) {
    const partHash = await fingerprint(messageBody(payload))
    if (state.ids[part]) {
      if (state.partHashes[part] === partHash) continue
      // Discord may apply a PATCH while its reply is lost. A source rollback
      // must then send the old content again instead of using the old hash.
      if (state.partHashes[part]) {
        state.partHashes[part] = null
        await store.put(key, state)
      }
      try {
        await changeMessage(fetcher, webhook, destination, state.ids[part], 'PATCH', messageBody(payload))
      } catch (error) {
        if (!(error instanceof DiscordError) || error.status !== 404 || error.code !== 10008) throw error
        state.tombstone = true
        await saveDeliveryResult(store, key, state, record)
        console.log('ForeverChanges publication removed in Discord', { guid: entry.guid, part: part + 1 })
        return false
      }
      state.partHashes[part] = partHash
      await store.put(key, state)
      continue
    }

    const pendingContent = await fingerprint(embedContent(payload.embeds))
    const send = async multipart => {
      await validateDestination(fetcher, webhook, destination)
      // A successful POST with a lost reply must never be automatically repeated.
      state.pending = part + 1
      state.pendingContent = pendingContent
      await savePending(store, entry.guid, state)
      const endpoints = publicationEndpoints(webhook, destination.bot)
      try {
        return await discord(fetcher, endpoints.send, 'POST', payload, multipart, endpoints.headers)
      } catch (error) {
        if (error instanceof RequestBudgetError ||
            error instanceof DiscordError && [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(error.status)) {
          await clearPending(store, entry.guid, state)
        }
        throw error
      }
    }
    let response
    try {
      response = await send(false)
    } catch (error) {
      if (!(error instanceof DiscordError) || error.status !== 413) throw error
      response = await send(true)
    }
    const data = await response.json().catch(() => null)
    if (!messageMatches(data, destination)) {
      if (typeof data?.id === 'string' && SNOWFLAKE.test(data.id)) {
        state.pendingReceipt = data.id
        await store.put(key, state)
      }
      const message = 'Discord response did not confirm the message ID, webhook, and channel'
      if (data?.channel_id && data.channel_id !== destination.channelId ||
          messageAuthor(data) && messageAuthor(data) !== destination.hookId) {
        throw new DestinationMismatchError(message)
      }
      throw new Error(message)
    }
    state.ids.push(data.id)
    state.partHashes[part] = partHash
    await clearPending(store, entry.guid, state)
  }

  while (state.ids.length > payloads.length) {
    const tail = state.ids.length - 1
    // A lost DELETE reply can leave the ID recorded after Discord removed the message.
    // A later expansion must verify the tail rather than reuse an old successful edit hash.
    if (state.partHashes[tail]) {
      state.partHashes[tail] = null
      await store.put(key, state)
    }
    try {
      await changeMessage(fetcher, webhook, destination, state.ids[tail], 'DELETE')
    } catch (error) {
      if (!(error instanceof DiscordError) || error.status !== 404 || error.code !== 10008) throw error
    }
    state.ids.pop()
    state.partHashes.pop()
    await store.put(key, state)
  }
  state.hash = hash
  if (article.editorHash) state.editorHash = article.editorHash
  else delete state.editorHash
  await saveDeliveryResult(store, key, state, record)
  return true
}

async function readInboxPage(store, name) {
  const cursorKey = name + 'Cursor'
  const startAfter = await store.get(cursorKey)
  const records = await store.list({ prefix: name + ':', startAfter, limit: INBOX_SCAN_SIZE })
  if (records.size === INBOX_SCAN_SIZE) {
    await store.put(cursorKey, [...records.keys()].at(-1))
  } else if (startAfter) {
    await store.delete(cursorKey)
  }
  return records
}

async function inbox(env, store, cutoff, now, fetcher, readSource) {
  const eligible = entry => entry.date >= cutoff && entry.guid !== env.EXISTING_GUID &&
    (!env.ONLY_GUID || entry.guid === env.ONLY_GUID)
  const due = entry => eligible(entry) && entry.date <= now
  let upstreamError
  let observed = []
  const issues = []
  const quarantined = new Set()
  try {
    const feed = await source(FEED, {}, fetcher)
    observed = readFeed(await readSource(feed, MAX_RSS_BYTES), {
      onIssue: issue => issues.push(issue),
      onQuarantine: guid => quarantined.add(guid),
    })
  } catch (error) {
    upstreamError = error
  }
  if (issues.length) console.warn('ForeverChanges RSS entries were quarantined', { sample: issues })
  for (const guid of quarantined) {
    const key = 'inbox:' + guid
    const record = await store.get(key)
    if (!record || record.quarantined) continue
    if (!(await store.get('patch:' + guid))?.pending) clearSnapshot(record)
    record.quarantined = true
    await store.put(key, record)
  }
  for (const [rank, entry] of observed.entries()) {
    const key = 'inbox:' + entry.guid
    const prior = await store.get(key)
    if (!eligible(entry)) {
      if (prior && entry.date < cutoff) {
        if (!(await store.get('patch:' + entry.guid))?.pending) {
          await store.delete(key)
        } else if (JSON.stringify(prior.entry) !== JSON.stringify(entry)) {
          // Keep the ambiguous delivery's copy, but stop using the original
          // publication date and require new source validation before reusing text.
          prior.entry = entry
          delete prior.articleVersion
          await store.put(key, prior)
        }
      }
      continue
    }
    if (!prior?.quarantined && JSON.stringify(prior?.entry) === JSON.stringify(entry)) continue
    const patch = await store.get('patch:' + entry.guid)
    if (!prior && (patch?.tombstone || patch?.retired ||
        patch?.hash && entry.date < now - RECHECK_AGE && !env.ONLY_GUID)) continue
    const sameLocation = prior?.entry.link === entry.link
    await store.put(key, {
      entry, firstSeen: prior?.firstSeen ?? now, rank: prior?.rank ?? rank,
      ...(prior?.abilityIcons && { abilityIcons: prior.abilityIcons }),
      ...(prior?.editorialSourceHash && { editorialSourceHash: prior.editorialSourceHash }),
      ...(prior?.editor && { editor: prior.editor }),
      ...(prior?.baseline && { baseline: prior.baseline }),
      archivePage: sameLocation ? prior.archivePage : undefined,
      archiveNext: sameLocation ? prior.archiveNext : undefined,
      ...(patch?.pending && prior?.article ? { article: prior.article } : {}),
    })
  }
  const records = await readInboxPage(store, 'inbox')
  let removed = 0
  for (const [key, record] of records) {
    const expired = eligible(record.entry) && record.entry.date < now - RECHECK_AGE && !env.ONLY_GUID
    const belowCutover = record.entry.date < cutoff
    const hasSnapshot = Object.hasOwn(record, 'article') || Object.hasOwn(record, 'articleVersion')
    if (!expired && !belowCutover && !hasSnapshot) continue
    const state = await store.get('patch:' + record.entry.guid)
    if (state?.pending) continue
    if (belowCutover || (state?.hash && expired)) {
      await store.delete(key)
      records.delete(key)
    } else if (hasSnapshot && (state?.hash && (!record.article?.editorHash ||
        state.editorHash === record.article.editorHash) || record.quarantined)) {
      clearSnapshot(record)
      await store.put(key, record)
    } else {
      continue
    }
    if (hasSnapshot) removed++
  }
  if (removed) console.log('ForeverChanges removed inbox snapshots', { count: removed })
  const held = [...records.values()].filter(record => record.quarantined && due(record.entry))
  return {
    blocked: held.some(record => quarantined.has(record.entry.guid)),
    deferred: held.length > 0,
    entries: [...records.values()].filter(record => !record.quarantined && due(record.entry))
      .sort((a, b) => a.entry.date - b.entry.date ||
        (a.firstSeen ?? 0) - (b.firstSeen ?? 0) || (a.rank ?? 0) - (b.rank ?? 0)),
    upstreamError,
  }
}

function archiveSearch(mainHtml, fetcher, readSource) {
  const cached = new Map()
  const links = [...(mainHtml ?? '').matchAll(/href="(?:https:\/\/foreverchanges\.pro)?\/ru\/patch-notes\/page\/(\d+)"/g)]
    .map(match => Number(match[1])).filter(number => number >= 2 && number <= 24)
  const knownLastArchive = Math.max(8, ...links)
  let budgetError
  return async record => {
    const preferred = Number(new URL(record.entry.link).pathname.split('/').at(-1))
    const known = [record.archivePage, preferred].filter(number => Number.isSafeInteger(number) && number >= 2)
    const last = Math.max(knownLastArchive, ...known.map(number => Math.min(24, number + 2)))
    // During a main-page failure only try explicit or previously verified archive pages.
    const range = mainHtml === null ? [] : Array.from({ length: last - 1 }, (_, index) => index + 2)
    const pages = [...new Set([...known, ...range])]
    const resume = Math.max(0, pages.indexOf(record.archiveNext))
    let archiveError
    let malformedArchive = false
    for (const number of pages.slice(resume)) {
      if (!cached.has(number)) {
        if (budgetError) return { pauseAt: number, budgetError, malformedArchive }
        let html
        try {
          const archive = await source(SITE + NOTES + '/page/' + number, { allowMissing: true }, fetcher)
          if (archive.status === 404) {
            cached.set(number, null)
          } else {
            html = await readSource(archive, MAX_SOURCE_PAGE_BYTES)
            cached.set(number, { html, index: articleIndex(html) })
          }
        } catch (error) {
          if (error instanceof RequestBudgetError) {
            budgetError = error
            return { pauseAt: number, budgetError, malformedArchive }
          }
          cached.set(number, { error, malformed: html !== undefined })
        }
      }
      const archive = cached.get(number)
      archiveError ??= archive?.error
      if (archive?.malformed && known.includes(number)) malformedArchive = true
      const start = archive?.index?.get(record.entry.anchor)
      if (start !== undefined) return { html: archive.html, start, archivePage: number }
    }
    return { archiveError, malformedArchive }
  }
}

function patchDestination(destination, bot, state, date) {
  if (bot && (state?.hookId === bot.id || !bot.unavailable && !state?.ids?.length &&
      !state?.pending && !state?.retryFromSnapshot && date >= bot.from)) {
    return { ...destination, hookId: bot.id, bot }
  }
  return destination
}

const patchClasses = new Set(['druid', 'hunter', 'mage', 'paladin', 'priest', 'rogue', 'shaman', 'warlock', 'warrior'])

export async function patchAbilities(article, lookup) {
  const abilities = [...(article.abilities ?? [])]
  const linked = new Set(abilities.map(({ id }) => id))
  for (const section of article.sections) {
    if (!patchClasses.has(section.key)) continue
    const catalog = await lookup(section.key)
    const candidates = catalog.map(({ key, ru, texture }) => ({ id: key, name: ru, texture }))
    for (const candidate of candidates) {
      const match = abilities.findIndex(ability => ability.id === candidate.id)
      if (match >= 0 && abilities[match].texture !== candidate.texture) abilities.splice(match, 1)
    }
    for (const ability of findNamedAbilities(section.lines.join('\n'), candidates)) {
      if (!linked.has(ability.id)) {
        abilities.push(ability)
        linked.add(ability.id)
      }
    }
  }
  return abilities
}

async function resolvePatchIcons(env, store, record, bot, abilities) {
  const textures = [...new Set(abilities.map(ability => ability.texture))]
  const icons = await resolveEmojis(emojiRegistry(env), textures)
  const previous = record.abilityIcons
  if (previous?.owner === bot.id) {
    for (const [texture, code] of previous.pairs) {
      if (!icons.has(texture) && textures.includes(texture)) icons.set(texture, code)
    }
  }
  if (icons.size) {
    const next = { owner: bot.id, pairs: [...icons].slice(0, 128) }
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      record.abilityIcons = next
      await store.put(inboxKeyFor(record.entry.guid), record)
    }
  }
  return icons
}

async function deliver(entries, env, store, webhook, destination, legacy, now, fetcher, readSource, signals, bot) {
  const started = Date.now()
  const eligible = []
  const pending = []
  let coolingDown = 0
  const lookup = bot ? spellbookLookup(store, fetcher, now) : undefined
  for (const record of entries) {
    const { entry } = record
    const state = await store.get('patch:' + entry.guid)
    if (state?.tombstone || state?.retired) {
      await store.delete('inbox:' + entry.guid)
    } else if (state?.pending) {
      pending.push({ guid: entry.guid, part: state.pending })
      const alertKey = PENDING_ALERT + entry.guid
      if (!state.pendingAlerted && !await store.get(alertKey)) {
        await store.put(alertKey, { guid: entry.guid, part: state.pending })
      }
    } else if (state?.botOwner && state.botOwner !== bot?.id) {
      // Keep bot posts editable across a temporary pause instead of retiring them as old webhook posts.
      signals.deferred = true
    } else if (record.failureVersion === FORMAT_VERSION && record.retryAt > now ||
        record.deliveryFailureVersion === DELIVERY_RETRY_VERSION && record.deliveryRetryAt > now) {
      coolingDown++
    } else {
      eligible.push({ record, mayUseSnapshot: !state?.ids.length, retryFromSnapshot: state?.retryFromSnapshot,
        wasComplete: Boolean(state?.hash), existingParts: state?.ids.length ?? 0,
        approved: state?.hash && state.editorHash,
        owner: patchDestination(destination, bot, state, entry.date) })
    }
  }
  if (coolingDown) {
    signals.deferred = true
    console.log('ForeverChanges is waiting to retry patch items', { count: coolingDown })
  }
  if (pending.length) console.warn('ForeverChanges delivery requires attention', {
    count: pending.length, latest: pending.slice(-5).reverse(),
  })
  if (!eligible.length) return 0
  const editorialSince = env.PATCH_EDITORIAL_SINCE ? Date.parse(env.PATCH_EDITORIAL_SINCE) : 0
  const editorSince = env.EDITORIAL_V2_SINCE ? Date.parse(env.EDITORIAL_V2_SINCE) : Infinity
  if (Number.isNaN(editorSince)) throw new Error('Invalid EDITORIAL_V2_SINCE')
  if (!Number.isFinite(editorialSince)) throw new Error('Invalid PATCH_EDITORIAL_SINCE')
  const spellIconsSince = env.PATCH_SPELL_ICONS_SINCE ? Date.parse(env.PATCH_SPELL_ICONS_SINCE) : Infinity
  if (Number.isNaN(spellIconsSince)) throw new Error('Invalid PATCH_SPELL_ICONS_SINCE')
  const feedHash = await fingerprint([FORMAT_VERSION, editorialSince, editorSince, now >= editorSince, spellIconsSince, destination.hookId, bot?.id, bot?.from,
    eligible.map(({ record }) => record.entry)])
  const previous = await store.get('source')
  const headers = previous?.feedHash === feedHash && previous.etag
    ? { 'If-None-Match': previous.etag } : {}
  let page
  let mainHtml
  let mainIndex
  let mainError
  try {
    page = await source(SITE + NOTES, { headers }, fetcher)
    if (page.status === 304) return 0
    mainHtml = await readSource(page, MAX_SOURCE_PAGE_BYTES)
    mainIndex = articleIndex(mainHtml)
  } catch (error) {
    mainError = error
  }
  // The old ETag is only valid while all published parts still match that version.
  await store.delete('source')
  const findArchived = archiveSearch(mainIndex ? mainHtml : null, fetcher, readSource)
  // Archive discovery can consume a whole source budget. Process direct matches first.
  const mainRecords = eligible.filter(({ record }) => mainIndex?.has(record.entry.anchor))
  const archivedRecords = eligible.filter(({ record }) => !mainIndex?.has(record.entry.anchor))
  let updates = 0
  let editedParts = 0
  let editDeferred = false
  let archiveBudgetError
  const issues = mainError ? [mainError.message] : []
  for (const { record, mayUseSnapshot, retryFromSnapshot, wasComplete, existingParts, owner, approved } of [...mainRecords, ...archivedRecords]) {
    if (signals.unavailableSender === owner.hookId) continue
    const { entry } = record
    const key = 'inbox:' + entry.guid
    try {
      const mainStart = mainIndex?.get(entry.anchor)
      const { html, start, archivePage, pauseAt, budgetError, archiveError, malformedArchive } = mainStart === undefined
        ? await findArchived(record) : { html: mainHtml, start: mainStart }
      archiveBudgetError ??= budgetError
      const knownPage = pauseAt === undefined ? archivePage : record.archivePage
      if ((!mainError || start !== undefined) &&
          (record.archiveNext !== pauseAt || record.archivePage !== knownPage)) {
        record.archiveNext = pauseAt
        record.archivePage = knownPage
        await store.put(key, record)
      }
      let article
      let sourceError = archiveError
      if (start !== undefined) {
        try {
          article = readArticle(extractArticle(html, start))
        } catch (error) {
          sourceError = error
        }
      }
      const sourceContradictsSnapshot = !article && (start !== undefined || malformedArchive ||
        (mainHtml !== undefined && !mainIndex) ||
        !mainError && !archiveError && pauseAt === undefined && !retryFromSnapshot)
      // An unreadable or withdrawn article must not come back from an old copy
      // on a later outage. An incomplete archive search is deferred separately.
      if (sourceContradictsSnapshot && clearSnapshot(record)) await store.put(key, record)
      const useSnapshot = !article && mayUseSnapshot && pauseAt === undefined &&
        record.articleVersion === FORMAT_VERSION && record.article
      if (useSnapshot) article = record.article
      if (!article) {
        if (mainError || pauseAt !== undefined || (wasComplete && !sourceError)) continue
        throw new PatchSourceError(sourceError?.message ?? 'Patch entry missing from the site')
      }
      if (useSnapshot && sourceError) issues.push(`${entry.guid}: ${sourceError.message}`)
      const historical = wasComplete && entry.date < editorialSince
      let editorialSourceHash
      // Remember the current source for existing posts without editing solely for layout changes.
      if (historical && !useSnapshot) {
        editorialSourceHash = await fingerprint([
          entry.title, entry.link, article.sections, article.official, article.provenance, article.officialCoverage,
        ])
        if (!record.editorialSourceHash) {
          record.editorialSourceHash = editorialSourceHash
          await store.put(key, record)
        }
        if (record.editorialSourceHash === editorialSourceHash) {
          await indexPatch(store, env, entry, article)
          continue
        }
      }
      // Moving to /page/2 or receiving a numbered RSS update is not a text change.
      // Preserve approved prose across a rollback while the original is unchanged.
      const original = useSnapshot ? undefined : article
      const active = now >= editorSince
      const digest = (active || approved) && !useSnapshot && await fingerprint([entry.title, entry.guid, article])
      // Take the first successful pre-cutover revision as a baseline. No historical
      // replay solely because a new policy was enabled. Changes use the original ID.
      const authored = active && (entry.date >= editorSince || approved || article.editorHash ||
        record.baseline && record.baseline !== digest)
      if (approved && approved === digest) {
        if (record.editor || record.article) {
          delete record.editor
          clearSnapshot(record)
          await store.put(key, record)
        }
        if (env.BLIZZARD_PUBLISH_SINCE) await recordOfficialCoverage(store, entry, article)
        continue
      }
      if (authored && !useSnapshot) {
        if (record.article?.editorHash === digest && record.articleVersion === FORMAT_VERSION) {
          article = record.article
        } else {
          clearSnapshot(record)
          if (record.editor?.digest !== digest) record.editor = { digest, rejects: 0 }
          if (record.editor.rejects >= 3 || record.editor.retryAt > now) throw new EditorialHold()
          await store.put(key, record)
          try {
            article = await editPatch(env.NEWS_EDITOR, entry, article, record.editor.rejects)
            if (!article) {
              record.editor.continuations = (record.editor.continuations ?? 0) + 1
              if (record.editor.continuations > 8) throw new EditorialHold()
              await store.put(key, record)
              editDeferred = signals.deferred = true
              continue
            }
          } catch (error) {
            if (error instanceof EditorialHold) record.editor.rejects++
            else {
              record.editor.outages = (record.editor.outages ?? 0) + 1
              if (record.editor.outages >= 3) record.editor.retryAt = now + ITEM_RETRY_DELAY
            }
            await store.put(key, record)
            throw new Error('Patch editor could not approve the current revision')
          }
          delete record.editor
          article.editorHash = digest
          await saveSnapshot(store, record, article)
        }
      } else if (authored && !article.editorHash) {
        throw new PatchSourceError('Patch editor requires current source')
      } else if (!authored && !article.editorHash) article = await russianArticle(entry, article, fingerprint)
      if (!article) throw new PatchSourceError('Waiting for Russian translation')
      if (!useSnapshot && record.failures) {
        delete record.failures
        delete record.retryAt
        delete record.failureVersion
        await store.put(key, record)
      }
      const compactKey = 'compact:' + entry.guid
      const compact = await store.get(compactKey)
      const showSpellIcons = entry.date >= spellIconsSince
      const withAbilities = owner.bot ? { ...article, abilities: await patchAbilities(article, lookup) } : article
      const emojis = owner.bot
        ? await resolvePatchIcons(env, store, record, owner.bot, withEntities(
          article.sections.flatMap(section => section.lines).join('\n'),
          [...withAbilities.abilities, ...(article.items ?? [])]))
        : undefined
      const render = limit => {
        const cards = formatPatch(entry, withAbilities, limit, showSpellIcons, emojis)
        return authored ? checkedCards(cards) : cards
      }
      const renderCompact = () => render(COMPACT_MESSAGE_BYTES)
      const payloads = compact ? renderCompact() : render(Infinity)
      // Discord cannot insert continuations into history. Check both layouts before
      // editing part one, including the fallback used after a rejected large edit.
      const archiveEdit = existingParts && (wasComplete || record.editorialSourceHash) &&
        (entry.date < editorialSince || now - entry.date >= 86400_000)
      if (archiveEdit && (payloads.length > existingParts || (!compact && renderCompact().length > existingParts))) {
        console.warn('Keeping existing archive post to avoid detached continuations', { guid: entry.guid })
        continue
      }
      // Discord can throttle edits of older messages (30046). Reserve a whole
      // batch for a long rewrite. Never prevent the first patch from progressing.
      const oldParts = now - entry.date >= 3_600_000 ? existingParts : 0
      if (oldParts && editedParts && editedParts + oldParts > 3 &&
          (await store.get('patch:' + entry.guid))?.hash !== await fingerprint(payloads)) {
        editDeferred = signals.deferred = true
        console.log('Deferring patch edits to the next cycle', { guid: entry.guid, existingParts })
        continue
      }
      const before = updates
      // Check the actual layout, including the compact fallback, before any
      // pending marker or write. A partial review leaves the feed ETag unset.
      const publishLayout = async cards => {
        if (authored && entry.date >= Date.parse(env.FINAL_REVIEW_SINCE)) {
          cards = await reviewPatchDelivery({
            env, store, entry, article: withAbilities, source: original, payloads: cards, emojis,
          })
          if (cards === null) {
            editDeferred = signals.deferred = true
            return false
          }
          checkedCards(cards)
        }
        if (await publish(record, article, cards, store, webhook, owner, legacy, fetcher)) updates++
        return true
      }
      try {
        if (!await publishLayout(payloads)) continue
      } catch (error) {
        if (compact || !(error instanceof DiscordError) ||
            (error.status !== 413 && !(error instanceof LargeDiscordEditError))) throw error
        await store.put(compactKey, true)
        if (!await publishLayout(renderCompact())) continue
      }
      if (updates > before) editedParts += oldParts
      if (active && !authored && digest && !record.baseline && (await store.get('patch:' + entry.guid))?.hash) {
        record.baseline = digest
        await store.put(key, record)
      }
      await indexPatch(store, env, entry, withAbilities)
      if (!useSnapshot && env.BLIZZARD_PUBLISH_SINCE) await recordOfficialCoverage(store, entry, article)
      if (editorialSourceHash && (await store.get('patch:' + entry.guid))?.hash) {
        record.editorialSourceHash = editorialSourceHash
        await store.put(key, record)
      }
    } catch (error) {
      if (error instanceof RequestBudgetError) {
        signals.deferred = true
        console.warn(error.message)
        if (issues.length) throw new Error(issues.join('\n'))
        return updates
      }
      if (error instanceof PatchSourceError) {
        record.failures = (record.failures ?? 0) + 1
        record.failureVersion = FORMAT_VERSION
        if (record.failures >= 2) record.retryAt = now + ITEM_RETRY_DELAY
        await store.put(key, record)
      } else if (rejectedPayload(error) || transientDiscordFailure(error) &&
          !(await store.get('patch:' + entry.guid))?.pending) {
        const delay = rejectedPayload(error) ? ITEM_RETRY_DELAY : TRANSIENT_DELIVERY_RETRY_DELAY
        record.deliveryFailureVersion = DELIVERY_RETRY_VERSION
        record.deliveryRetryAt = now + (Date.now() - started) + delay
        await store.put(key, record)
      }
      issues.push(`${entry.guid}: ${error.message}`)
      if (stopDelivery(error, owner.hookId, bot, now, signals)) throw error
    }
  }
  if (archiveBudgetError) {
    signals.deferred = true
    console.warn(archiveBudgetError.message)
  }
  if (issues.length) throw new Error(issues.join('\n'))
  // Failed recovery can skip an owner's edits without raising a local delivery error.
  if (!archiveBudgetError && !signals.unavailableSender && !editDeferred) {
    await store.put('source', { etag: archivedRecords.length ? null : page.headers.get('etag'), feedHash })
  }
  return updates
}

async function recordOfficialCoverage(store, entry, article) {
  const key = 'patch:' + entry.guid
  const state = await store.get(key)
  if (!state?.hash || state.pending || state.retired || state.tombstone) return
  const posts = [...new Set((article.officialCoverage ?? []).map(officialPostKey).filter(Boolean))]
  if (!posts.length && !state.officialCoverage?.length) return
  // Persist the precise coverage and the reverse index together.
  const updates = {}
  for (const post of posts) {
    const indexKey = 'blizzardCoverage:' + post
    if (await store.get(indexKey) !== entry.guid) updates[indexKey] = entry.guid
  }
  if (JSON.stringify(state.officialCoverage) !== JSON.stringify(posts)) updates[key] = { ...state, officialCoverage: posts }
  if (Object.keys(updates).length) await store.put(updates)
}

async function officialEvidence(store, entry) {
  if (!entry.editorialDay || !entry.mechanics?.length) return
  const key = 'blizzardMechanics:' + entry.editorialDay
  return { key, receipts: await store.get(key) ?? [] }
}

async function recordOfficialMechanics(store, entry, bulletin, evidence) {
  if (!evidence) return
  const { key, receipts } = evidence
  const receipt = { guid: entry.guid, bulletin, topicId: entry.topicId, post: officialPostKey(entry.link),
    mechanics: entry.mechanics }
  const previous = receipts.find(record => record.guid === entry.guid)
  if (JSON.stringify(previous) !== JSON.stringify(receipt)) {
    await store.put(key, [...receipts.filter(record => record.guid !== entry.guid), receipt].slice(-24))
  }
}

async function confirmedMechanicsCover(store, entry, evidence) {
  for (const receipt of evidence?.receipts ?? []) {
    if (receipt.topicId === entry.topicId || !mechanicsCovered(entry.mechanics, receipt.mechanics)) continue
    const state = await store.get('patch:' + receipt.bulletin)
    if (!state?.hash || state.pending || state.retired || state.tombstone) continue
    if (receipt.bulletin === receipt.guid || state.officialCoverage?.includes(receipt.post)) return true
  }
  return false
}

async function stageOfficial(official, store) {
  for (const entry of official) {
    const inboxKey = inboxKeyFor(entry.guid)
    const prior = await store.get(inboxKey)
    if (prior?.entry.updatedAt > entry.updatedAt || JSON.stringify(prior?.entry) === JSON.stringify(entry)) continue
    const state = await store.get('patch:' + entry.guid)
    if (state?.retired || state?.tombstone) continue
    const revision = await fingerprint(entry)
    if (state?.hash && state.officialRevision === revision) continue
    await store.put(inboxKey, { ...prior, entry, revision })
  }
}

async function deliverOfficial(store, webhook, destination, legacy, fetcher, now, signals, bot, env) {
  let updates = 0
  const issues = []
  const queue = await readInboxPage(store, 'blizzardInbox')
  // When both versions arrive together, try the consolidated hotfix first.
  const records = [...queue.values()].sort((a, b) => Number(a.entry.kind === 'standalone') -
    Number(b.entry.kind === 'standalone') || a.entry.date - b.entry.date)
  for (const record of records) {
    const { entry } = record
    const key = 'patch:' + entry.guid
    const inboxKey = inboxKeyFor(entry.guid)
    const state = await store.get(key)
    if (state?.pending) continue
    if (state?.tombstone || state?.retired) {
      await store.delete(inboxKey)
      continue
    }
    if (state?.botOwner && state.botOwner !== bot?.id) {
      signals.deferred = true
      continue
    }
    // A changed launch date also applies to previously queued, unsent items.
    // Pending recovery and edits keep their sender even outside the discovery window.
    if (!state?.ids?.length && !state?.retryFromSnapshot) {
      const cutoff = Date.parse(env.BLIZZARD_PUBLISH_SINCE)
      const since = entry.kind === 'standalone' ? Math.max(cutoff, Date.parse(env.BLIZZARD_STANDALONE_SINCE)) : cutoff
      if (!(entry.date >= since && entry.date < now)) continue
    }
    const post = officialPostKey(entry.link)
    const coverage = await store.get('blizzardCoverage:' + post)
    const covered = coverage && await store.get('patch:' + coverage)
    const evidence = await officialEvidence(store, entry)
    if (!state?.ids.length && covered?.hash && !covered.retired && !covered.tombstone && covered.officialCoverage?.includes(post)) {
      await recordOfficialMechanics(store, entry, coverage, evidence)
      if (await store.get(inboxKey)) await store.delete(inboxKey)
      continue
    }
    if (!state?.ids.length && await confirmedMechanicsCover(store, entry, evidence)) {
      if (await store.get(inboxKey)) await store.delete(inboxKey)
      continue
    }
    if (record.deliveryRetryAt > now) {
      signals.deferred = true
      continue
    }
    const article = {
      provenance: 'official', official: [entry.link],
      sections: entry.summary ? [{ key: 'general', title: 'Обновление', lines: [entry.summary] }] : [],
    }
    const owner = patchDestination(destination, bot, state, entry.date)
    if (signals.unavailableSender === owner.hookId) continue
    try {
      let payloads = formatPatch(entry, article)
      if (entry.date >= Date.parse(env.FINAL_REVIEW_SINCE)) {
        payloads = await reviewPatchDelivery({ env, store, entry, article, source: article, payloads })
        if (payloads === null) {
          signals.deferred = true
          continue
        }
        checkedCards(payloads)
      }
      if (await publish(record, article, payloads, store, webhook, owner, legacy, fetcher)) {
        updates++
      }
      const current = await store.get(key)
      if (current?.hash && !current.retired && !current.tombstone) {
        await indexPatch(store, env, entry, article)
        await recordOfficialMechanics(store, entry, entry.guid, evidence)
        const revision = record.revision ?? await fingerprint(entry)
        if (current.officialRevision !== revision) await store.put(key, { ...current, officialRevision: revision })
      }
      if (await store.get(inboxKey)) await store.delete(inboxKey)
    } catch (error) {
      if (error instanceof RequestBudgetError || stopDelivery(error, owner.hookId, bot, now, signals)) throw error
      if ((rejectedPayload(error) || transientDiscordFailure(error)) && !(await store.get(key))?.pending) {
        record.deliveryRetryAt = now + ITEM_RETRY_DELAY
        await store.put(inboxKey, record)
      }
      issues.push(`${entry.guid}: ${error.message}`)
    }
  }
  if (issues.length) throw new Error(issues.join('\n'))
  return updates
}

async function discoverOfficial(env, store, now, loadJson, issues) {
  const since = Math.max(Date.parse(env.BLIZZARD_PUBLISH_SINCE), now - RECHECK_AGE)
  const discover = env.BLIZZARD_DISCOVER_TOPICS === 'true'
  const standaloneSince = env.BLIZZARD_STANDALONE_SINCE
    ? Math.max(Date.parse(env.BLIZZARD_STANDALONE_SINCE), since) : undefined
  if (!Number.isFinite(since) || standaloneSince !== undefined && !Number.isFinite(standaloneSince)) {
    throw new Error('Invalid Blizzard publication window')
  }
  if (since >= now) return []
  const topicKey = 'blizzardTopics'
  const known = discover ? (await store.get(topicKey) ?? []).filter(topic => topic.seen >= now - RECHECK_AGE) : []
  const offset = Math.floor(now / (15 * 60_000)) % (known.length || 1)
  const knownTopicIds = [...known.slice(offset), ...known.slice(0, offset)].map(({ id }) => id)
  let observedTopics = []
  const official = await readOfficialHotfixes(loadJson, {
    since, before: now, discover, standaloneSince, knownTopicIds,
    onTopics: ids => { observedTopics = ids },
    onIssue: issue => issues.push(`post ${issue.postNumber}`),
    onDiscoveryIssue: issue => issues.push(`${issue.source}${issue.topicId ? ` ${issue.topicId}` : ''}: ${issue.reason}`),
  })
  if (discover && (known.length || observedTopics.length)) {
    const topics = new Map(known.map(topic => [topic.id, topic]))
    for (const id of observedTopics) topics.set(id, { id, seen: now })
    await store.put(topicKey, [...topics.values()].sort((a, b) => b.seen - a.seen).slice(0, 6))
  }
  const cutoffDay = new Date(now - RECHECK_AGE).toISOString().slice(0, 10)
  const cleanupKey = 'blizzardMechanicsCleanup'
  if ((discover || standaloneSince !== undefined) && await store.get(cleanupKey) !== cutoffDay) {
    const prefix = 'blizzardMechanics:'
    const receipts = await store.list({ prefix, limit: 60 })
    for (const [key] of receipts) if (key.slice(prefix.length) < cutoffDay) await store.delete(key)
    if (receipts.size < 60) await store.put(cleanupKey, cutoffDay)
  }
  return official
}

export async function sync(env, store, transport = (url, options) => fetch(url, options), now = Date.now(), signals = {}) {
  const started = Date.now()
  let requests = 0
  const fetcher = (url, options) => {
    if (requests >= MAX_REQUESTS) throw new RequestBudgetError()
    requests++
    return transport(url, options)
  }
  const webhook = endpoint(env.DISCORD_WEBHOOK)
  const cutoff = Date.parse(env.PUBLISH_SINCE)
  if (env.FINAL_REVIEW_SINCE && !Number.isFinite(Date.parse(env.FINAL_REVIEW_SINCE))) {
    throw new Error('Invalid FINAL_REVIEW_SINCE')
  }
  if (!Number.isFinite(cutoff)) throw new Error('Set PUBLISH_SINCE to the first eligible RSS date')
  if (typeof env.DISCORD_CHANNEL_ID !== 'string' || !SNOWFLAKE.test(env.DISCORD_CHANNEL_ID)) {
    throw new Error('Set DISCORD_CHANNEL_ID')
  }
  const bot = discordBot(env, env.DISCORD_CHANNEL_ID)
  const officialEnabled = Boolean(env.BLIZZARD_PUBLISH_SINCE && !env.ONLY_GUID)
  const readSource = sourceReader(officialEnabled ? MAX_SOURCE_RUN_BYTES - MAX_OFFICIAL_RUN_BYTES : MAX_SOURCE_RUN_BYTES)
  const { entries, upstreamError, blocked, deferred } = await inbox(env, store, cutoff, now, fetcher, readSource)
  delete signals.unavailableSender
  signals.blocked = blocked
  signals.deferred = deferred
  const destination = { hookId: webhook.split('/').at(-2), channelId: env.DISCORD_CHANNEL_ID }
  const previous = await store.get('destination')
  if (previous?.channelId && previous.channelId !== destination.channelId) {
    throw new Error('Changing the Discord channel requires isolated state')
  }
  let legacy = await store.get('legacyOwner')
  if (!legacy) {
    legacy = { hookId: previous?.hookId ?? null }
    await store.put('legacyOwner', legacy)
  }
  let officialError
  if (officialEnabled) {
    try {
      const readBlizzardSource = sourceReader(MAX_OFFICIAL_RUN_BYTES, 'Blizzard')
      let requests = 0
      const readOfficialJson = async url => {
        if (requests >= MAX_OFFICIAL_REQUESTS) throw new RequestBudgetError('Blizzard lookup budget exhausted')
        requests++
        const response = await source(url, { label: 'Blizzard' }, fetcher)
        return JSON.parse(await readBlizzardSource(response, MAX_SOURCE_PAGE_BYTES))
      }
      const issues = []
      const official = await discoverOfficial(env, store, now, readOfficialJson, issues)
      await stageOfficial(official, store)
      if (issues.length) officialError = new Error(`Incomplete Blizzard hotfix coverage: ${issues.join('; ')}`)
    } catch (error) {
      officialError = error
    }
  }
  const activeDestination = bot && now >= bot.from ? { ...destination, bot, hookId: bot.id } : destination
  let retryKey = 'discordRetry:' + activeDestination.hookId
  const waitUntil = await store.get(retryKey)
  if (waitUntil > now) {
    signals.deferred = true
    console.warn('ForeverChanges is waiting for Discord rate-limit cooldown', {
      retryAt: waitUntil, queued: entries.length,
    })
    if (upstreamError || officialError) throw upstreamError ?? officialError
    return 0
  }
  if (waitUntil) await store.delete(retryKey)
  try {
    try {
      await validateDestination(fetcher, webhook, activeDestination)
    } catch (error) {
      // Only a definitive missing-access response to the channel GET can switch a new delivery.
      // Keep the bot identity available for existing receipts and defer its edits and recovery.
      if (env.DISCORD_WEBHOOK_FALLBACK !== 'true' || !activeDestination.bot?.verified ||
          !(error instanceof DiscordError) || error.status !== 403 || error.code !== 50001) throw error
      retryKey = 'discordRetry:' + destination.hookId
      if ((await store.get(retryKey)) > now) throw error
      destination.guildId = bot.guildId
      await validateDestination(fetcher, webhook, destination)
      bot.unavailable = true
      signals.unavailableSender = bot.id
      signals.blocked = true
      console.warn('Patch bot lost channel access. Using the verified webhook for new patches.')
    }
    if (previous?.hookId !== destination.hookId || !previous?.channelId) await store.put('destination', destination)
    let recoveryError
    try {
      await recover(env.DISCORD_RECOVERY, store, webhook, destination, legacy, fetcher, bot)
    } catch (error) {
      if (stopDelivery(error, error.recoveryOwnerId, bot, now, signals)) throw error
      recoveryError = error
      console.warn('ForeverChanges recovery requires attention', { message: error.message })
    }
    let updates = 0
    let deliveryError
    try {
      updates = await deliver(entries, env, store, webhook, destination, legacy, now, fetcher, readSource, signals, bot)
    } catch (error) {
      if (discordUnavailable(error)) throw error
      deliveryError = error
    }
    if (officialEnabled) {
      try {
        updates += await deliverOfficial(store, webhook, destination, legacy, fetcher, now, signals, bot, env)
      } catch (error) {
        if (discordUnavailable(error)) throw error
        if (error instanceof RequestBudgetError) signals.deferred = true
        else officialError ??= error
      }
    }
    const failures = [recoveryError, upstreamError, deliveryError, officialError].filter(Boolean)
    if (failures.length === 1) throw failures[0]
    if (failures.length) throw new Error(failures.map(error => error.message).join('\n'))
    return updates
  } catch (error) {
    if (error instanceof DiscordError && error.status === 429 && error.retryAfter > 0) {
      await store.put(retryKey, now + Date.now() - started + Math.ceil(error.retryAfter * 1000))
    }
    throw error
  }
}

export async function syncWithAlerts(env, store, transport = (url, options) => fetch(url, options), now = Date.now()) {
  const started = Date.now()
  const signals = {}
  let updated
  let failure
  try {
    updated = await sync(env, store, transport, now, signals)
  } catch (error) {
    failure = error
  }

  if (env.DISCORD_ALERT_CHANNEL_ID) {
    try {
      const alertChannel = env.DISCORD_ALERT_CHANNEL_ID
      const smoke = /^[\w-]{1,60}$/.test(env.DISCORD_ALERT_TEST ?? '') ? env.DISCORD_ALERT_TEST : undefined
      if (env.DISCORD_ALERT_TEST && !smoke) console.warn('Invalid DISCORD_ALERT_TEST')
      const outcome = failure || signals.blocked ? 'failed' : signals.deferred ? 'deferred' : 'clean'
      const send = async (payload, reserve, channelId) => {
        if (![alertChannel, env.DISCORD_ALERT_GUILD_ID, channelId].every(id => SNOWFLAKE.test(id ?? '')) ||
            alertChannel === channelId) throw new Error('Invalid Discord alert destination')
        const hook = endpoint(env.DISCORD_ALERT_WEBHOOK)
        const destination = { hookId: hook.split('/').at(-2), channelId: alertChannel, guildId: env.DISCORD_ALERT_GUILD_ID }
        await validateDestination(transport, hook, destination)
        await reserve()
        try {
          const response = await discord(transport, hook + '?wait=true', 'POST', payload)
          if (!messageMatches(await response.json().catch(() => null), destination)) {
            throw new Error('Discord did not confirm the service alert')
          }
        } catch (error) {
          if (error instanceof DiscordError && ([401, 403, 404, 429].includes(error.status) || rejectedPayload(error))) {
            error.definitive = true
          }
          throw error
        }
      }
      const sent = await reportHealth(store, outcome, {
        guildId: env.DISCORD_ALERT_GUILD_ID, channelId: env.DISCORD_CHANNEL_ID, smoke,
      }, (payload, reserve) => send(payload, reserve, env.DISCORD_CHANNEL_ID), now + Date.now() - started)
      if (sent) console.log('ForeverChanges officer alert sent', { kind: sent })
      const newsSent = await reportNewsHealth(store, env,
        (payload, reserve) => send(payload, reserve, env.DISCORD_NEWS_CHANNEL_ID), now + Date.now() - started)
      if (newsSent) console.log('Wowhead officer alert sent', { kind: newsSent })
    } catch (error) {
      console.warn('ForeverChanges officer alert could not be confirmed', { message: error.message })
    }
  }
  if (failure) throw failure
  await probeBot(store, env, transport).catch(() => console.warn('Bot preflight unavailable'))
  if (!signals.blocked && !signals.deferred && !signals.unavailableSender) await afterSync(store, env, now)
  return updated
}

export class PatchFeed {
  constructor(state, env) {
    this.store = state.storage
    this.env = env
  }

  async alarm() {
    await subscriptionSweep(this.store, this.env)
  }

  async fetch(request) {
    if (request && new URL(request.url).origin === 'https://guild.internal') return guildRequest(request, this.env, this.store)
    if (!this.running) {
      this.running = syncWithAlerts(this.env, this.store).finally(() => { this.running = null })
    }
    return Response.json({ updated: await this.running })
  }
}

export default {
  fetch(request, env) {
    if (new URL(request.url).origin === 'https://guild.internal' && env.GUILD_CATALOG === 'true') {
      return env.PATCH_FEED.get(env.PATCH_FEED.idFromName(env.STATE_KEY || 'foreverchanges-ru')).fetch(request)
    }
    if (new URL(request.url).origin === 'https://publisher.internal') return publishRequest(request, env)
    const registry = emojiRegistry(env)
    if (!registry) return new Response(null, { status: 404 })
    return registry.fetch(request)
  },
  async scheduled(_event, env) {
    const feed = env.PATCH_FEED.get(env.PATCH_FEED.idFromName(env.STATE_KEY || 'foreverchanges-ru'))
    const response = await feed.fetch('https://patch-feed.internal/sync')
    if (!response.ok) throw new Error(`Patch feed run failed (HTTP ${response.status})`)
    console.log('ForeverChanges channel sync', await response.json())
  },
}
