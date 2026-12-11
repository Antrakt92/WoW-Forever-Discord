export const PENDING_ALERT = 'alert:pending:'
const HEALTH = 'alert:health'
const THRESHOLD = 3
const PENDING_PER_ALERT = 5

// Keep the pending alert index separate so delivery can be reconciled even during a source outage.
export async function savePending(store, guid, state) {
  await store.put({
    ['patch:' + guid]: state,
    [PENDING_ALERT + guid]: { guid, part: state.pending },
  })
}

export async function clearPending(store, guid, state, extra = {}) {
  delete state.pending
  delete state.pendingContent
  delete state.pendingReceipt
  delete state.pendingAlerted
  await Promise.all([
    store.put({ ['patch:' + guid]: state, ...extra }),
    store.delete(PENDING_ALERT + guid),
  ])
}

async function indexedPending(store) {
  const pending = []
  // An uncertain alert can leave one full batch of reservations in front of live entries.
  for (const [key, event] of await store.list({ prefix: PENDING_ALERT, limit: PENDING_PER_ALERT * 2 })) {
    const state = await store.get('patch:' + event.guid)
    if (state?.pending === event.part && !state.pendingAlerted) {
      pending.push({ ...event, key, state })
      if (pending.length === PENDING_PER_ALERT) break
    } else {
      await store.delete(key)
    }
  }
  return pending
}

function alertPayload({ pending, streak, failures, smoke, guildId, channelId }) {
  const lines = smoke
    ? ['Тест служебного сигнала. Вебхук офицерского чата подключён.']
    : [
      ...(streak ? [`Рассылка не прошла ${failures} проверки подряд. Подробности есть в журнале Cloudflare.`] : []),
      ...(pending.length
        ? ['Discord мог принять сообщение, но не подтвердил отправку. Сверьте канал перед повтором.',
          ...pending.map(({ guid, part }) => `• \`${guid.length > 200 ? guid.slice(0, 199) + '…' : guid}\` — часть ${part}`)]
        : []),
    ]
  return {
    content: ['**WoW Forever · Сигналы рассылки**', ...lines,
      `https://discord.com/channels/${guildId}/${channelId}`].join('\n'),
    allowed_mentions: { parse: [] },
    flags: 4 | 4096,
  }
}

// reserve() is called after verifying the webhook and just before a POST. Once
// the POST outcome becomes uncertain, don't resend an alert that may be visible.
export async function reportHealth(store, outcome, settings, send, now = Date.now()) {
  const started = Date.now()
  const retryAt = seconds => now + (Date.now() - started) + Math.ceil(seconds * 1000)
  const health = await store.get(HEALTH) ?? { failures: 0 }
  const original = JSON.stringify(health)
  // Older versions could reserve the outage alert at the first uncertain delivery.
  if (health.failures < THRESHOLD) delete health.alerted
  if (outcome === 'failed') health.failures = Math.min(THRESHOLD, health.failures + 1)
  if (outcome === 'clean') {
    health.failures = 0
    delete health.alerted
  }
  if (health.retryAt && health.retryAt <= now) delete health.retryAt
  if (original !== JSON.stringify(health)) await store.put(HEALTH, health)
  if (health.retryAt > now) return

  const pending = await indexedPending(store)
  const streak = health.failures >= THRESHOLD && !health.alerted
  const smoke = !pending.length && !streak && settings.smoke && health.smoke !== settings.smoke
  if (!pending.length && !streak && !smoke) return

  const payload = alertPayload({ ...settings, pending, streak, failures: health.failures, smoke })
  const unreserved = { ...health }
  let reserved = false
  try {
    await send(payload, async () => {
      const writes = {}
      if (streak) health.alerted = true
      if (smoke) health.smoke = settings.smoke
      writes[HEALTH] = health
      for (const event of pending) {
        writes['patch:' + event.guid] = { ...event.state, pendingAlerted: true }
      }
      await store.put(writes)
      reserved = true
    })
  } catch (error) {
    if (reserved && error.definitive) {
      const writes = { [HEALTH]: unreserved }
      if (error.retryAfter > 0) writes[HEALTH].retryAt = retryAt(error.retryAfter)
      for (const event of pending) writes['patch:' + event.guid] = event.state
      await store.put(writes)
    } else if (!reserved && error.retryAfter > 0) {
      await store.put(HEALTH, { ...health, retryAt: retryAt(error.retryAfter) })
    }
    throw error
  }
  // An ambiguous POST leaves the index for housekeeping on the following tick.
  await Promise.all(pending.map(event => store.delete(event.key)))
  return smoke ? 'test' : pending.length ? 'pending' : 'failed-checks'
}
