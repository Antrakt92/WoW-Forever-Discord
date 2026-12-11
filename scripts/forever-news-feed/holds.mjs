const HOLD_WARNING_AFTER = 30 * 60 * 1000

export function updateHolds(previous, blocked, { now, sourceById, quarantined, corrections, checked }) {
  const priorById = new Map((previous ?? []).map(hold => [hold.id, hold]))
  return [...blocked].map(id => {
    const prior = priorById.get(id)
    const revision = sourceById.get(id)
    const reason = quarantined.has(id) ? 'source-conflict'
      : corrections.has(id) ? 'source-revision' : prior?.reason ?? 'source-unverified'
    // Transport failures do not establish that an article disappeared from the feed.
    const missing = checked ? !sourceById.has(id) && !quarantined.has(id) : prior?.missing ?? false
    const dueAt = quarantined.has(id) ? undefined : revision?.date ?? prior?.dueAt
    return { id, reason, missing, since: prior?.since ?? now, reported: prior?.reported ?? false,
      ...(Number.isFinite(dueAt) && { dueAt }) }
  })
}

export function activeHolds(state) {
  const blocked = new Set(state?.discordBlocked ?? [])
  return (state?.discordHolds ?? []).filter(hold => blocked.has(hold.id))
}

const actionableAge = (hold, now) => Math.max(0, now - Math.max(hold.since, hold.dueAt ?? 0))

export function holdHealth(holds, now) {
  let ageSeconds = 0
  let missing = 0
  const reasons = new Set()
  for (const hold of holds) {
    ageSeconds = Math.max(ageSeconds, Math.floor(actionableAge(hold, now) / 1000))
    if (hold.missing) missing++
    reasons.add(hold.reason)
  }
  return { count: holds.length, ageSeconds, missing, reasons: [...reasons].sort(),
    overdue: holds.some(hold => actionableAge(hold, now) >= HOLD_WARNING_AFTER) }
}

export async function reportOverdueHolds(storage, state, now) {
  const stale = activeHolds(state).filter(hold => !hold.reported && actionableAge(hold, now) >= HOLD_WARNING_AFTER)
  if (!stale.length) return
  // This is a diagnostic warning; the held source remains excluded from Discord.
  console.warn('Wowhead Discord articles are held for source validation', {
    count: stale.length, oldestSeconds: holdHealth(stale, now).ageSeconds,
    sample: stale.slice(0, 5).map(({ id, reason, missing }) => ({ id, reason, missing })),
  })
  for (const hold of stale) hold.reported = true
  await storage.put('news', state)
}
