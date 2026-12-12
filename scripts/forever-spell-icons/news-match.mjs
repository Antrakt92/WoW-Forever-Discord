import { findNamedAbilities } from './ability-line.mjs'

const specializations = new Map([
  ['druid', ['balance', 'feral', 'feral combat', 'guardian', 'restoration']],
  ['hunter', ['beast mastery', 'marksmanship', 'survival']],
  ['mage', ['arcane', 'fire', 'frost']],
  ['paladin', ['holy', 'protection', 'retribution']],
  ['priest', ['discipline', 'holy', 'shadow']],
  ['rogue', ['assassination', 'combat', 'subtlety']],
  ['shaman', ['elemental', 'enhancement', 'restoration']],
  ['warlock', ['affliction', 'demonology', 'destruction']],
  ['warrior', ['arms', 'fury', 'protection']],
])
const plainName = value => value.normalize('NFC').replace(/[’‘]/g, "'").replace(/\s+/gu, ' ').trim()
const explicitSpell = /\b([A-Z][a-z]+) (?:spell|ability) ([A-Z][A-Za-z’':-]*(?: (?:[A-Z][A-Za-z’':-]*|of|the|and)){0,7})(?=[.,;!?]|$)/g

export function classSections(source) {
  // A spell name in a dungeon or NPC story is not evidence that it is the player spell.
  // Only use class sections explicitly present in the English source.
  const sections = new Map()
  function add(slug, line) {
    if (!sections.has(slug)) sections.set(slug, [])
    sections.get(slug).push(line)
  }
  // Some one-class reports have a headline sentence instead of a section.
  // Match just the explicitly named trio, never adjacent anonymous numbers.
  if (/^With new hotfixes on live servers, Hunters have been nerfed!/u.test(source) &&
      /^Strider Kick now shares a cooldown with Aimed Shot and Multi-Shot\.$/mu.test(source)) {
    add('hunter', '«Strider Kick» «Aimed Shot» «Multi-Shot»')
  }
  let classSlug
  for (const raw of source.split('\n')) {
    let line = plainName(raw)
    if (!line) continue
    const heading = line.split(':', 1)[0].trim().toLowerCase()
    if (classSlug && /^(?:DPS|Heals|Tank|Prot):?$/.test(line)) continue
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
    // Item notes may explicitly identify e.g. "the Druid spell Revive".
    // Quote the label for exact matching and do not transfer the class to nearby text.
    line = line.replace(explicitSpell, (phrase, playerClass, name) => {
      const slug = playerClass.toLowerCase()
      if (!specializations.has(slug)) return phrase
      add(slug, '«' + name + '»')
      return ''
    })
    if (classSlug) add(classSlug, line)
  }

  return sections
}

export function newsClasses(source) {
  return [...classSections(source).keys()]
}

// Passive talents missing from the active spellbook. The English and Russian
// ForeverChanges talent trees agree on the node identity and texture.
const talents = [
  ['paladin', 'Infusion of Light', 'Прилив Света', 'ability_paladin_infusionoflight'],
  ['paladin', 'Illumination', 'Свечение', 'spell_holy_greaterheal'],
  ['priest', 'Soul Warding', 'Оберег души', 'spell_holy_pureofheart'],
  ['shaman', 'Purification', 'Чистота', 'spell_frost_wizardmark'],
  ['shaman', 'Tidal Focus', 'Приливная концентрация', 'spell_frost_manarecharge'],
  ['warrior', 'Enrage', 'Исступление', 'spell_shadow_unholyfrenzy'],
  ['warrior', 'Iron Will', 'Железная воля', 'spell_magic_magearmor'],
].map(([classSlug, en, ru, texture]) => ({ classSlug, en, ru, texture }))

export function identifiedNewsAbilities(source, spellbook) {
  const sections = classSections(source)
  const catalog = spellbook.concat(talents.filter(talent => sections.has(talent.classSlug) &&
    !spellbook.some(spell => spell.classSlug === talent.classSlug && (spell.en === talent.en || spell.ru === talent.ru))))
  const found = new Set()
  for (const [classSlug, lines] of sections) {
    const candidates = catalog.filter(spell => spell.classSlug === classSlug)
    const matches = findNamedAbilities(lines.join('\n'), candidates, spell => plainName(spell.en))
    for (const spell of matches) found.add(spell)
  }
  return catalog.filter(spell => found.has(spell))
}
