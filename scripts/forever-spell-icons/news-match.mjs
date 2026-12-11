import { findNamedAbilities } from './ability-line.mjs'

const specializations = new Map([
  ['druid', ['balance', 'feral', 'feral combat', 'restoration']],
  ['hunter', ['beast mastery', 'marksmanship', 'survival']],
  ['mage', ['arcane', 'fire', 'frost']],
  ['paladin', ['holy', 'protection', 'retribution']],
  ['priest', ['discipline', 'holy', 'shadow']],
  ['rogue', ['assassination', 'combat', 'subtlety']],
  ['shaman', ['elemental', 'enhancement', 'restoration']],
  ['warlock', ['affliction', 'demonology', 'destruction']],
  ['warrior', ['arms', 'fury', 'protection']],
])
const plainName = value => value.normalize('NFC').replace(/\s+/gu, ' ').trim()

function classSections(source) {
  // A spell name in a dungeon or NPC story is not evidence that it is the player spell.
  // Only use class sections explicitly present in the English source.
  const sections = new Map()
  let classSlug
  for (const raw of source.split('\n')) {
    let line = plainName(raw)
    if (!line) continue
    const heading = line.split(':', 1)[0].trim().toLowerCase()
    if (specializations.get(classSlug)?.includes(line.replace(/:$/, '').toLowerCase())) continue
    if (specializations.has(heading)) {
      classSlug = heading
      if (!line.includes(':')) continue
      line = line.slice(line.indexOf(':') + 1).trim()
      if (!line) continue
    }
    // The source reader joins non-contiguous excerpts with this marker.
    const change = /\b(?:now|no longer|fixed|increased|reduced|decreased|changed|improved)\b/i.test(line)
    if (line === '[…]' ||
        /^(?:dungeons?|raids?|items?|professions?|quests?|pvp|world|zones?|creatures?|npcs?|boss(?:es)?|races|classes)\b/i.test(line) ||
        !change && /^[A-Z][\p{L}\s'’:-]+$/u.test(line)) {
      classSlug = undefined
    }
    if (!classSlug) continue
    const lines = sections.get(classSlug) ?? []
    lines.push(line)
    sections.set(classSlug, lines)
  }

  return sections
}

export function newsClasses(source) {
  return [...classSections(source).keys()]
}

export function identifiedNewsAbilities(source, spellbook) {
  const sections = classSections(source)
  const found = new Set()
  for (const [classSlug, lines] of sections) {
    const candidates = spellbook.filter(spell => spell.classSlug === classSlug)
    const matches = findNamedAbilities(lines.join('\n'), candidates, spell => plainName(spell.en))
    for (const spell of matches) found.add(spell)
  }
  return spellbook.filter(spell => found.has(spell))
}
