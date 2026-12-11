const classes = ['druid', 'hunter', 'mage', 'paladin', 'priest', 'rogue', 'shaman', 'warlock', 'warrior']
const spellSlug = /^[a-z0-9]+(?:-[a-z0-9]+)+$/
export const validTexture = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{1,110}$/.test(value)
const origin = 'https://foreverchanges.pro'
const maxBytes = 2 * 1024 * 1024

function spellbookModel(html, classSlug) {
  // Next.js carries structured spellbook records as JSON strings in Flight chunks.
  // Read only JSON here. The page's scripts are never executed.
  let flight = ''
  for (const [, json] of html.matchAll(/<script[^>]*>\s*self\.__next_f\.push\((.*?)\)<\/script>/gs)) {
    const chunk = JSON.parse(json)
    if (chunk[0] === 1 && typeof chunk[1] === 'string') flight += chunk[1]
  }
  for (const line of flight.split('\n')) {
    if (!/^[\da-f]+:\[/.test(line) || !line.includes('"classSlug":"' + classSlug + '"') ||
        !line.includes('"book":{"tabs":')) continue
    const props = JSON.parse(line.slice(line.indexOf(':') + 1))[3]
    if (props?.classSlug !== classSlug || !Array.isArray(props.book?.tabs)) continue
    return props.book
  }
  throw new Error('Missing ForeverChanges spellbook model for ' + classSlug)
}

function rows(model) {
  return model.tabs.flatMap(tab => Array.isArray(tab?.spells) ? tab.spells : []).flatMap(spell => {
    if (typeof spell?.id !== 'string' || !spellSlug.test(spell.id) ||
        !validTexture(spell.icon) || typeof spell.name !== 'string' ||
        !spell.name.trim() || !Array.isArray(spell.ranks)) return []
    const ranks = spell.ranks.flatMap(rank => {
      const id = rank?.forever?.spell_id
      return Number.isSafeInteger(id) && id > 0 ? [id] : []
    })
    return ranks.length ? [{ key: spell.id, name: spell.name, texture: spell.icon, ranks: [...new Set(ranks)] }] : []
  })
}

export function pairedSpellbook(english, russian, classSlug) {
  if (!classes.includes(classSlug)) throw new Error('Unsupported ForeverChanges class')
  const en = rows(spellbookModel(english, classSlug))
  const ru = rows(spellbookModel(russian, classSlug))
  const russianByIdentity = new Map()
  for (const row of ru) {
    russianByIdentity.set(row.key, russianByIdentity.has(row.key) ? null : row)
  }
  const counts = new Map()
  for (const row of en) counts.set(row.key, (counts.get(row.key) ?? 0) + 1)
  return en.flatMap(row => {
    const other = russianByIdentity.get(row.key)
    if (counts.get(row.key) !== 1 || !other || row.texture !== other.texture ||
        row.ranks.length !== other.ranks.length || row.ranks.some(id => !other.ranks.includes(id))) return []
    return [{ key: row.key, classSlug, en: row.name, ru: other.name, texture: row.texture, ids: row.ranks }]
  })
}

async function spellbookPage(classSlug, locale, transport) {
  const url = origin + locale + '/spellbook/' + classSlug
  const response = await transport(url, { signal: AbortSignal.timeout(10000), redirect: 'manual' })
  if (!response.ok || Number(response.headers.get('content-length')) > maxBytes || !response.body) {
    await response.body?.cancel().catch(() => {})
    throw new Error('Could not read ForeverChanges spellbook for ' + classSlug + locale)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let html = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) throw new Error('ForeverChanges spellbook exceeded its size limit')
      html += decoder.decode(value, { stream: true })
    }
    return html + decoder.decode()
  } finally {
    if (bytes > maxBytes) await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export async function collectSpellbook(classSlug, transport = fetch) {
  if (!classes.includes(classSlug)) throw new Error('Unsupported ForeverChanges class')
  const [en, ru] = await Promise.all(['', '/ru'].map(locale => spellbookPage(classSlug, locale, transport)))
  return pairedSpellbook(en, ru, classSlug)
}
