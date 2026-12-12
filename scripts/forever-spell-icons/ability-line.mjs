import { classLabels } from '../forever-interactions/commands.mjs'
import { quotedSpellName } from './quoted-spells.mjs'

const emojiCode = /^<:wow_[0-9a-f]{24}:\d{17,20}>$/
const classSlugs = new Map([...classLabels].map(([slug, name]) => [name, slug]))

const specializations = new Map([
  ['холи-паладин', 'paladin'], ['ретри-паладин', 'paladin'], ['прот-паладин', 'paladin'],
  ['рестор-шаман', 'shaman'], ['рестор-друид', 'druid'], ['холи-жрец', 'priest'],
  ['дц-жрец', 'priest'], ['шп-жрец', 'priest'], ['прот-воин', 'warrior'],
  ['фури-воин', 'warrior'], ['армс-воин', 'warrior'],
])
const headingSlug = name => classSlugs.get(name) ?? specializations.get(name?.toLowerCase())
export const isClassName = name => classSlugs.has(name)
export const isClassHeading = name => Boolean(headingSlug(name))

// Limit class badges to section labels, never an incidental word or a name in a sentence.
function classLabel(line) {
  const match = /^(\s*(?:[•-]\s+)?)(\*\*|)(\p{L}+(?:-\p{L}+)?)\2(?=$|[.:](?:\s|$)|\s+[·—]\s)/u.exec(line)
  const slug = match && headingSlug(match[3])
  if (slug) return { texture: 'classicon_' + slug, start: match[1].length }
}

function classLabelsIn(line) {
  // A tier token has an explicit, closed list. Don't decorate other names in prose.
  const list = /^• (?:Harbinger|Sentinel|Warden) — (\p{L}+, \p{L}+, \p{L}+)\.$/u.exec(line)
  if (list && list[1].split(', ').every(isClassName)) {
    return [...line.matchAll(/\p{Script=Cyrillic}+/gu)].map(match =>
      ({ start: match.index, texture: 'classicon_' + classSlugs.get(match[0]) }))
  }
  const label = classLabel(line)
  return label ? [label] : []
}

export function classTextures(description) {
  if (typeof description !== 'string') return []
  return [...new Set(description.split('\n').flatMap(classLabelsIn).map(label => label.texture))]
}

export function withClassIcons(line, emojis) {
  for (const { texture, start } of classLabelsIn(line).reverse()) {
    const code = emojis?.get(texture)
    if (typeof code === 'string' && emojiCode.test(code)) line = line.slice(0, start) + code + '\u00a0' + line.slice(start)
  }
  return line
}

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// These longer names do not appear in the class spellbook. A generic resurrection
// and the Feral talent also share words with unrelated player abilities.
function differentEffect(text, match, name) {
  if (text.endsWith('Improved ', match.index)) return true
  if (name === 'Гнев') return /Сила зверя:\s*$/u.test(text.slice(0, match.index))
  if (name === 'Judgement') return text.startsWith(' of ', match.index + name.length)
  if (name === 'Правосудие') return /^ (?:повиновения|ярости)(?!\p{L})/u.test(text.slice(match.index + name.length))
  if (name === 'Воскрешение') return text.startsWith(' камнем души', match.index + name.length)
  if (name === 'Растерзать') return text.startsWith(' противника', match.index + name.length)
  return false
}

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
  const pattern = new RegExp(String.raw`«([^«»\n]*)»|(?<![\p{L}\p{M}\p{N}_])(?:` + names.map(escapeRegex).join('|') +
    String.raw`)(?![\p{L}\p{M}\p{N}_])`, 'gu')
  for (const match of text.matchAll(pattern)) {
    const quoted = match[1]
    const ability = quoted === undefined ? byName.get(match[0]) :
      byName.get(byName.has(quoted) ? quoted : quotedSpellName(quoted))
    if (ability && !differentEffect(text, match, nameOf(ability))) yield { ability, index: match.index }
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
