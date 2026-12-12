import { classTextures, findNamedAbilities } from '../forever-spell-icons/ability-line.mjs'
import { newsLines } from './layout.mjs'

// The renderer can add derived percentages. Compare source figures before formatting
// and check icon anchors on the visible lines after grouping by class.
function figures(text) {
  const normalized = text.replace(/(?<=\d)[ \u00a0\u202f](?=\d{3}(?!\d))/gu, '')
    .replace(/(?<=\d),(?=\d)/g, '.').replace(/\s+%/g, '%')
  return normalized.match(/\d{1,2}:\d\d|\d+(?:\.\d+)?%?/gu) ?? []
}

function coversNumbers(expected, actual) {
  const available = new Set(figures(actual))
  return figures(expected).every(value => available.has(value))
}

function coversWaypoints(expected, actual) {
  const way = /\/way #\d+ \d+(?:\.\d+)? \d+(?:\.\d+)?(?!\d|\.\d)/g
  for (const line of expected) {
    for (const [command] of line.matchAll(way)) {
      const names = line.match(/[A-Z][a-z']+(?: [A-Z][a-z']+)+/g) ?? []
      const faction = /^(Орда|Альянс) —/u.exec(line)?.[1]
      const matches = actual.filter(part => part.match(way)?.includes(command))
      if (matches.length !== 1 || matches[0].match(way).length !== 1 || names.some(name => !matches[0].includes(name)) ||
          (faction && !matches[0].includes(faction))) return false
    }
  }
  return true
}

export function retainsDetails(candidate, verified, abilities = [], body = '') {
  const lines = digest => [digest.title, digest.description, ...(digest.highlights ?? [])].filter(Boolean)
  const actual = lines(candidate)
  if (!coversNumbers(lines(verified).join('\n'), actual.join('\n'))) return false
  if (!coversWaypoints(lines(verified), actual)) return false
  const reward = /For World of Warcraft, this reward is ([A-Z][A-Za-z' -]+),/u.exec(body)?.[1]
  if (reward && verified.description?.includes(reward) && !actual.some(line => line.includes(reward))) return false
  if (verified.title.includes('«Не откажусь»') && !actual.some(line => line.includes('Не откажусь'))) return false
  const render = digest => newsLines({ ...digest, abilities }).join('\n')
  const before = render(verified)
  const after = render(candidate)
  const classes = classTextures(after)
  if (classTextures(before).some(texture => !classes.includes(texture))) return false
  if (!abilities.length) return true
  const visible = new Set(findNamedAbilities(after, abilities))
  for (const ability of findNamedAbilities(before, abilities)) {
    if (!visible.has(ability)) return false
  }
  const byAbility = new Map()
  for (const line of actual) {
    for (const ability of findNamedAbilities(line, abilities)) {
      byAbility.set(ability, (byAbility.get(ability) ?? '') + '\n' + line)
    }
  }
  for (const line of lines(verified)) {
    for (const ability of findNamedAbilities(line, abilities)) {
      if (!coversNumbers(line, byAbility.get(ability) ?? '')) return false
    }
  }
  return true
}
