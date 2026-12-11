const emojiCode = /^<:wow_[0-9a-f]{24}:\d{17,20}>$/
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Include ambiguous names and missing icons in the pattern. Otherwise a shorter
// spell inside a longer name could silently receive the wrong icon.
function* abilityMatches(text, abilities, nameOf) {
  const byName = new Map()
  for (const ability of abilities) {
    const name = nameOf(ability)
    if (typeof name !== 'string' || !name.trim()) continue
    byName.set(name, byName.has(name) ? null : ability)
  }
  if (!byName.size) return
  const names = [...byName.keys()].sort((a, b) => b.length - a.length)
  const pattern = new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}_])(?:` + names.map(escapeRegex).join('|') +
    String.raw`)(?![\p{L}\p{M}\p{N}_])`, 'gu')
  for (const match of text.matchAll(pattern)) {
    const ability = byName.get(match[0])
    if (ability) yield { ability, index: match.index }
  }
}

const displayName = ability => ability.name

export function findNamedAbilities(text, abilities, nameOf = displayName) {
  const found = new Set()
  for (const { ability } of abilityMatches(text, abilities, nameOf)) found.add(ability)
  return abilities.filter(ability => found.has(ability))
}

export function abilityLine(line, abilities, emojis, escape) {
  if (!abilities?.length || !emojis?.size) return escape(line)
  const seen = new Set()
  let offset = 0
  let formatted = ''
  for (const { ability, index } of abilityMatches(line, abilities, displayName)) {
    const code = emojis.get(ability.texture)
    if (typeof code !== 'string' || !emojiCode.test(code) || seen.has(ability.name)) continue
    seen.add(ability.name)
    const start = line[index - 1] === '«' ? index - 1 : index
    formatted += escape(line.slice(offset, start)) + code + '\u00a0'
    offset = start
  }
  return formatted + escape(line.slice(offset))
}
