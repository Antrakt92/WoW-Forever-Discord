import { validTexture } from './spellbook.mjs'

const dayMs = 86_400_000
const months = 'January February March April May June July August September October November December'.split(' ')
const dated = /(?:^| [-–—] )WoW: Forever Hotfixes for ([A-Z][a-z]+) ([1-9]\d?)(st|nd|rd|th)?(?:, (\d{4}))?$/
const tuning = /\b(?:Buffed|Nerfed|Class Tuning) in (?:Latest )?Hotfixes for WoW: Forever$/

export function utcDay(date) {
  if (Number.isSafeInteger(date) && date > 0 && date < 8.64e15) return new Date(date).toISOString().slice(0, 10)
}

function releaseDay(match, date) {
  const [, month, digits, ordinal, year] = match
  const n = Number(digits)
  const suffix = n >= 11 && n <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'
  if (ordinal && ordinal !== suffix || !months.includes(month)) return
  const published = new Date(date).getUTCFullYear()
  for (const y of year ? [Number(year)] : [published, published - 1, published + 1]) {
    const time = Date.UTC(y, months.indexOf(month), n)
    if (new Date(time).getUTCDate() === n && Math.abs(time - date) < 2 * dayMs) return utcDay(time)
  }
}

// Keep the full identity, not just texture names (some spells share an icon).
export function spellSet(abilities) {
  if (!Array.isArray(abilities) || abilities.length < 2 || abilities.length > 32) return
  const rows = new Map()
  for (const ability of abilities) {
    const { name, texture } = ability ?? {}
    if (typeof name !== 'string' || !name.trim() || name.length > 160 || rows.has(name) || !validTexture(texture)) return
    rows.set(name, texture)
  }
  const key = JSON.stringify([...rows].sort(([a],[b]) => a < b ? -1 : 1))
  if (key.length <= 1024) return key
}

// Derive the day again at the receiving Worker. A bare date never selects a post.
export function patchCriteria(hint) {
  const { title, date, abilities } = hint ?? {}
  const day = utcDay(date)
  if (!day || typeof title !== 'string' || title.length > 300 || /[\r\n]/.test(title)) return
  const match = dated.exec(title)
  if (match) {
    const release = releaseDay(match, date)
    if (release) return { day: release }
  } else if (tuning.test(title)) {
    const spells = spellSet(abilities)
    if (spells) return { day, spells }
  }
}

export function patchHint(item, abilities) {
  if (item?.sourceBlizzardLinks?.length) return
  const criteria = patchCriteria({ title: item?.title, date: item?.date, abilities })
  if (!criteria) return
  return { title: item.title, date: item.date,
    ...(criteria.spells && { abilities: abilities.map(({ name, texture }) => ({ name, texture })) }) }
}
