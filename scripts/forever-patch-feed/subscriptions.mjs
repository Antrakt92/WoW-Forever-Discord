import { classLabels as labels } from '../forever-interactions/commands.mjs'

const validId = id => typeof id === 'string' && /^[1-9]\d{16,19}$/.test(id)
const enabled = env => env.DISCORD_DMS_ENABLED === 'true' && validId(env.DISCORD_GUILD_ID) &&
  typeof env.DISCORD_BOT_TOKEN === 'string' && !!env.DISCORD_BOT_TOKEN.trim()
const prefixFor = env => 'subscriptions:' + env.DISCORD_GUILD_ID + ':'
const classText = keys => keys.map(key => labels.get(key)).join(', ')

// Only the private binding accepting signed guild interactions may call this function.
// An empty selection keeps just the interaction watermark so a replay cannot opt someone back in.
export async function subscribe(store, env, { userId, classes, interactionId }, now = Date.now()) {
  if (!validId(userId) || !validId(env.DISCORD_GUILD_ID) || !validId(interactionId) ||
      !Array.isArray(classes) || classes.length > labels.size || classes.some(c => !labels.has(c))) {
    return 'Проверьте список классов. Подписки не изменены.'
  }
  if (classes.length && !enabled(env)) return 'Личные уведомления сейчас отключены. Подписки не изменены.'
  const selected = [...new Set(classes)]
  const key = prefixFor(env) + userId
  return store.transaction(async tx => {
    const prior = await tx.get(key)
    if (prior && BigInt(prior.interactionId) >= BigInt(interactionId)) return 'Эта команда уже устарела. Подписки не изменены.'
    if (!selected.length) {
      await tx.put(key, { interactionId })
      return 'Личные уведомления об изменениях классов отключены.'
    }
    await tx.put(key, { interactionId, classes: selected, since: now })
    return 'Пришлю в личку ссылки на новые патчи для выбранных классов (' + classText(selected) +
      '). Чтобы отключить уведомления, введите `/подписки классы:выкл`.'
  })
}

async function request(transport, env, path, body) {
  try {
    const response = await transport('https://discord.com/api/v10/' + path, {
      method: body ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(6000),
      headers: { Authorization: 'Bot ' + env.DISCORD_BOT_TOKEN, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    })
    const data = await response.json().catch(() => null)
    const delay = Math.max(Number(response.headers.get('retry-after')) || 0, Number(data?.retry_after) || 0)
    return { status: response.status, data, delay: Number.isFinite(delay) && delay > 0 ? Math.ceil(delay * 1000) : 60000 }
  } catch {
    return { status: 0 }
  }
}

function eligiblePatches(env, patches, now) {
  const root = 'https://discord.com/channels/' + env.DISCORD_GUILD_ID + '/' + env.DISCORD_CHANNEL_ID + '/'
  const eligible = new Map()
  for (const patch of patches) {
    if (!validId(patch?.messageId) || patch.url !== root + patch.messageId || !Array.isArray(patch.classes) ||
        !Number.isSafeInteger(patch.publishedAt) || patch.publishedAt > now) continue
    eligible.set(patch.messageId, patch)
  }
  return [...eligible.values()].sort((a, b) => BigInt(a.messageId) < BigInt(b.messageId) ? -1 : 1)
}

function summary(items, selected) {
  const lines = items.map(item => {
    const classes = classText(selected.filter(key => item.classes.includes(key)))
    const title = typeof item.title === 'string' && !/[\p{C}<>@\[\]*~|`\\]|https?:/iu.test(item.title)
      ? Array.from(item.title.trim()).slice(0, 100).join('') : ''
    return '• ' + classes + (title ? ' — ' + title : '') + '\n<' + item.url + '>'
  })
  return { content: ['**WoW Forever · изменения классов**', ...lines,
    'Отключить на сервере — `/подписки классы:выкл`.'].join('\n'), allowed_mentions: { parse: [] }, flags: 4096 }
}

const scanKey = env => 'subscription-scan:' + env.DISCORD_GUILD_ID
const pauseKey = env => 'subscription-pause:' + env.DISCORD_GUILD_ID

export async function pendingSweep(store, env, now = Date.now()) {
  if (!enabled(env) || !await store.get(scanKey(env))) return 0
  return Math.max(now + 10000, await store.get(pauseKey(env)) || 0)
}

// Keep receipts for the 30-item catalog plus a bounded tail of temporarily hidden
// posts. Multipart deliveries may finish after a newer message has already arrived.
function reserve(record, matches, items) {
  const active = new Set(items.map(item => item.messageId))
  const prior = record.receipts ?? []
  const receipts = [...prior.filter(id => !active.has(id)).slice(-30),
    ...prior.filter(id => active.has(id)), ...matches.map(item => item.messageId)]
  return { ...record, receipts: receipts.slice(-60) }
}

// At most two recipients per sweep, with at most three Discord requests each.
// The scan cursor also advances on an unavailable recipient, so others get a turn.
export async function sendSubscriptions(store, env, patches, now = Date.now(), transport = fetch) {
  if (!enabled(env) || !validId(env.DISCORD_CHANNEL_ID) || !Array.isArray(patches)) return
  const items = eligiblePatches(env, patches, now)
  const scan = scanKey(env)
  if (!items.length) {
    if (await store.get(scan)) await store.delete(scan)
    return
  }
  const started = Date.now()
  const clock = () => now + Math.max(0, Date.now() - started)
  const pause = pauseKey(env)
  if (await store.get(pause) > now) return
  const prefix = prefixFor(env)
  const startAfter = await store.get(scan)
  const page = await store.list({ prefix, ...(startAfter && { startAfter }), limit: 32 })
  let remaining = 2
  let next
  for (const [key, record] of page) {
    next = key
    const id = key.slice(prefix.length)
    if (!validId(id) || !record.classes?.length) continue
    // Older subscriptions retain their original delivery floor, but never advance it.
    const matches = items.filter(p => p.publishedAt > record.since && !record.receipts?.includes(p.messageId) &&
      (!record.cursor || BigInt(p.messageId) > BigInt(record.cursor)) && record.classes.some(c => p.classes.includes(c))).slice(0, 4)
    if (!matches.length) continue
    remaining--
    const advance = async (revision, update) => store.transaction(async tx => {
      const current = await tx.get(key)
      if (!current?.classes || current.interactionId !== record.interactionId || current.revision !== revision) return
      const nextRevision = (revision ?? 0) + 1
      await tx.put(key, update.classes ? { ...update, revision: nextRevision } : update)
      return nextRevision
    })
    const member = await request(transport, env, 'guilds/' + env.DISCORD_GUILD_ID + '/members/' + id)
    let result = member
    let reserved
    if (member.status === 200 && member.data?.user?.id === id && !member.data.user.bot && !member.data.pending) {
      result = await request(transport, env, 'users/@me/channels', { recipient_id: id })
      const dm = result.data
      if (result.status === 200 && validId(dm?.id) && dm.type === 1 && dm.recipients?.length === 1 && dm.recipients[0]?.id === id) {
        const body = summary(matches, record.classes)
        // Recheck consent after external calls. Keep the reservation on timeout or 5xx:
        // Discord may already have accepted the send, and replay would cause a duplicate.
        reserved = await advance(record.revision, reserve(record, matches, items))
        if (reserved) {
          result = await request(transport, env, 'channels/' + dm.id + '/messages', body)
        }
      }
    }
    if (member.status === 404 && member.data?.code === 10007 || result.status === 403 && result.data?.code === 50007) {
      await advance(reserved ?? record.revision, { interactionId: record.interactionId })
    } else if (reserved && [401, 403, 404, 429].includes(result.status)) {
      // A definitive refusal is safe to retry. Never restore an old selection over a new command.
      await advance(reserved, record)
    }
    if (result.status === 429 || result.status === 401) {
      await store.put(pause, clock() + (result.status === 429 ? result.delay : 15 * 60_000))
      break
    }
    if (!remaining) break
  }
  if (next && (page.size === 32 || next !== [...page.keys()].at(-1))) await store.put(scan, next)
  else if (startAfter) await store.delete(scan)
}
