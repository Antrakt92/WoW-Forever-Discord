import { collectSpellbook } from './spellbook.mjs'

const cacheAge = 24 * 60 * 60 * 1000

export function spellbookLookup(storage, transport, now) {
  const active = new Map()
  return async classSlug => {
    if (!active.has(classSlug)) {
      const read = async () => {
        const key = 'spellbook:' + classSlug
        const cached = await storage.get(key)
        if (cached?.at <= now && now - cached.at < cacheAge && Array.isArray(cached.rows)) return cached.rows
        const rows = await collectSpellbook(classSlug, transport)
        if (rows.length) await storage.put(key, { rows, at: now })
        return rows
      }
      active.set(classSlug, read().catch(() => []))
    }
    return active.get(classSlug)
  }
}
