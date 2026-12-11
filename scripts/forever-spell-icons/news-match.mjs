import { findNamedAbilities } from './ability-line.mjs'

const classHeadings = new Set(['druid', 'hunter', 'mage', 'paladin', 'priest', 'rogue', 'shaman', 'warlock', 'warrior'])
const plainName = value => value.normalize('NFC').replace(/\s+/gu, ' ').trim()

function classSections(source) {
  // A spell name in a dungeon or NPC story is not evidence that it is the player spell.
  // Only use class sections explicitly present in the English source.
  const sections = new Map()
  let classSlug
  for (const raw of source.split('\n')) {
    const line = plainName(raw)
    if (!line) continue
    const heading = line.replace(/:$/, '').toLowerCase()
    if (classHeadings.has(heading)) {
      classSlug = heading
      continue
    }
    if (/^(?:dungeons?|raids?|items?|professions?|quests?|pvp|world|zones?|creatures?|npcs?|bosses|races|classes)(?:\b|\s|$)/i.test(line) ||
        /^[A-Z][\p{L}\s'’:-]+:?$/u.test(line) && !/[.!?]$/.test(line)) {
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
