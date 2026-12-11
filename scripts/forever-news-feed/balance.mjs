const ENGLISH_CHANGE_PREFIX = String.raw`^(.*?)\s+(melee damage|initial hit damage|initial damage|direct damage|periodic damage|damage|health|healing|threat)\s+(?:is |was |now )?(increas(?:e|ed|es)|reduc(?:e|ed|es)|decreas(?:e|ed|es))`
const ENGLISH_CHANGE = new RegExp(ENGLISH_CHANGE_PREFIX + String.raw` by (\d+(?:\.\d+)?)%\s*(per stack)?[.!]?$`, 'i')
const ENGLISH_RANGE = new RegExp(ENGLISH_CHANGE_PREFIX + String.raw` (from|to) (\d+(?:\.\d+)?)% (from|to) (\d+(?:\.\d+)?)%[.!]?$`, 'i')
const RUSSIAN_RANGE = /(?<!\p{L})с\s+(\d+(?:[.,]\d+)?)\s*%\s+до\s+(\d+(?:[.,]\d+)?)\s*%/iu
const STACK = /(?:за (?:каждый )?|на )(?:стак|эффект)|per stack/iu
const UP = /увелич|повыш|повыс|усил|вырос|выраст|подня|сильнее|мощнее|больше|выше|buff|increase/iu
const DOWN = /снизи|сниже|уменьш|сократи|ослаб|пониз|слабее|меньше|упал|упад|ниже|nerf|reduc|decreas/iu
const DELTA = /(?:^|[^\p{L}])(?:на|by)\s+\d/iu
const ABSOLUTE = /(?:^|[^\p{L}])(?:до|to)\s+\d|составля\p{L}*\s+\d/iu
const NEGATION = /(?:^|[^\p{L}])(?:не|not)\s+(?:был[оаи]?\s+)?(?:измен|увелич|повыш|повыс|усил|снизи|сниже|уменьш|ослаб|упал|упад|ниже|выше|increas|reduc|decreas)/iu
const BOTH_RAIDS = /\b(?:both raids|two raids)\b|(?:обои[хм]|двух|двум) (?:этих )?рейд/iu
const EXTRA_QUALIFIER = /(?:^|[^\p{L}])(?:только|лишь|кроме|против|если|при|когда|пока|после|без|only|except|against|while|when|unless|with(?:out)?)(?!\p{L})|во время|(?<!\p{L})(?:pvp|pve|пвп|пве)(?!\p{L})|(?:в открытом мире|по нежити|по игрокам|на поле боя)/iu
const ENGLISH_STAT = /\b(?:damage|health|healing|threat)\b/i
const ENGLISH_ADJUSTMENT = /\b(?:increas(?:ed|es)|reduc(?:ed|es)|decreas(?:ed|es)|lower(?:ed|s)?|raise[ds]|buffed|nerfed)\b/i
const ENGLISH_AMOUNT = /\b(?:by|to|from)\s+\d+(?:\.\d+)?%|\b\d+(?:\.\d+)?% (?:more|less|higher|lower)\b/i
const GENERIC_MELEE_WORD = /^(?:в|и|на|у|за|все(?:х|м)?|вражеск\p{L}*|(?:противник|враг|моб|атак|урон|ближн|бой|бо[юйя]|обои[хм]|двух|этих|рейд|снизи|сниже|уменьш|сократи|ослаб|пониз|увелич|повыш|усил|вырос|подня|теперь|стал|сильнее|слабее|меньше|больше|бьют|кажд|стак|эффект)\p{L}*)$/iu
const METRICS = [
  ['melee damage', /ближн\p{L}* (?:урон|ата[кч])|(?:атак\p{L}*|урон\p{L}*|бьют) (?:в )?ближн|melee damage/iu],
  ['initial hit damage', /(?:перв\p{L}*|начальн\p{L}*)\s+(?:попад|удар|урон)|(?:initial hit|initial) damage/iu],
  ['direct damage', /прям\p{L}* урон|direct damage/iu],
  ['periodic damage', /периодическ\p{L}* урон|урон\p{L}* со временем|periodic damage/iu],
  ['damage', /урон|бьют|бь[её]т|damage/iu],
  ['health', /здоровь|\bhp\b|\bhealth\b|(?<!\p{L})хп(?!\p{L})/iu],
  ['healing', /исцелен|лечен|лечение|healing/iu],
  ['threat', /угроз|threat/iu],
]
const RAID_NAMES = ['Barrow Deeps', 'Hyjal Summit']
const ABILITY_ALIASES = new Map([
  ['arcane shot', /чародейск\p{L}* выстрел|выстрел\p{L}* (?:аркан|чародейск)/iu],
  ['righteous fury', /праведн\p{L}* (?:гнев|неистовств)/iu],
  ['snow giant frostbolt volley', /frostbolt volley|залп\p{L}* ледян\p{L}* стрел|залп\p{L}* снежн\p{L}* великана/iu],
  ['power overwhelming', /power overwhelming|подавляющ\p{L}* мощ/iu],
  ['boiling scream', /boiling scream|кипящ\p{L}* крик/iu],
])

const amount = number => String(Number(number.replace(',', '.')))
const russianAmount = number => number.replace('.', ',')
const normalizeEntity = entity => entity.toLowerCase().replace(/['’]s\b/gu, ' ').replace(/[^a-z0-9]+/g, ' ').trim()

// The English stat and its class heading must both match. Keep the two ranks paired.
const rankEffects = new Map([
  ['Mage/Ice Barrier shield', ['Маг. «Ледяная преграда» поглощает', /ледян\p{L}* (?:преград|барьер)|ice barrier/iu]],
  ['Mage/Fire Ward and Frost Ward shields', ['Маг. «Защита от огня» и «Защита от магии льда» поглощают',
    /защит\p{L}* от (?:огня|магии льда)|(?:огненн|ледян)\p{L}* щит|(?:fire|frost) ward/iu]],
  ['Mage/Mana Shield shield', ['Маг. «Щит маны» поглощает', /щит\p{L}* маны|mana shield/iu]],
  ['Priest/Power Word: Shield shield', ['Жрец. «Слово силы: Щит» поглощает', /слов\p{L}* силы:? щит|power word: shield/iu]],
  ['Warlock/Drain Life health drain', ['Чернокнижник. «Похищение жизни» вытягивает',
    /(?:похищени|истощени|вытягивани)\p{L}* жизни|drain life/iu]],
])

function verifiedRankFacts(lines) {
  let owner
  const changes = new Map()
  for (const line of lines) {
    if (/^[A-Za-z ]+:?$/.test(line)) owner = line.replace(/:$/, '')
    const match = /^(.+?) increased by (\d+(?:\.\d+)?)% at max rank,? (?:and|scaling down to) (\d+(?:\.\d+)?)% at lower ranks\.?$/.exec(line)
    if (!match) continue
    const [, effect, cap, low] = match
    const key = owner + '/' + effect
    if (!rankEffects.has(key)) continue
    const [label, topic] = rankEffects.get(key)
    const stat = effect.endsWith('health drain') ? 'здоровья' : 'урона'
    const text = label + ' на ' + russianAmount(cap) + '% больше ' + stat + ' на максимальном ранге и на ' +
      russianAmount(low) + '% больше на младших рангах.'
    changes.set(key, changes.has(key) && changes.get(key)?.text !== text ? null : { text, topic })
  }
  return [...changes.values()].filter(Boolean)
}

function verifiedRaidFacts(lines) {
  const facts = []
  const meleeByRaid = new Map()
  let raid
  for (const line of lines) {
    if (RAID_NAMES.includes(line)) raid = line
    const melee = /^All enemies['’] melee damage (reduced|increased) by (\d+(?:\.\d+)?)%\.$/i.exec(line)
    if (!raid || !melee) continue
    const [_line, direction, value] = melee
    const key = direction.toLowerCase() + ':' + amount(value)
    const previous = meleeByRaid.get(raid)
    meleeByRaid.set(raid, previous && previous !== key ? 'conflict' : key)
  }
  // An aggregate needs separate evidence for both raids, not just both names in the title.
  const [first, second] = RAID_NAMES.map(name => meleeByRaid.get(name))
  if (first && first === second && first !== 'conflict') {
    const [direction, number] = first.split(':')
    facts.push({
      topic: METRICS[0][1],
      text: `В Barrow Deeps и Hyjal Summit урон всех противников в ближнем бою ${direction === 'reduced' ? 'снижен' : 'повышен'} на ${russianAmount(number)}%.`,
    })
  }

  const volley = lines.map(line => /^Snow Giant Frostbolt Volley now impacts (\d+) targets? \(was (\d+)\) and damage (increased|reduced) by (\d+(?:\.\d+)?)%\.$/i.exec(line)).filter(Boolean)
  if (volley.length === 1) {
    const [_line, count, previous, direction, number] = volley[0]
    const frequency = lines.some(line => /^Snow Giant Frostbolt Volley casts less frequently\.$/i.test(line))
    facts.push({
      topic: ABILITY_ALIASES.get('snow giant frostbolt volley'),
      text: `Frostbolt Volley снежных великанов: целей теперь ${count} (было ${previous}), урон ${direction.toLowerCase() === 'increased' ? 'повышен' : 'снижен'} на ${russianAmount(number)}%.` +
        (frequency ? ' Способность применяется реже.' : ''),
    })
  }
  const power = lines.map(line => /^Power Overwhelming damage (reduced|increased) by (\d+(?:\.\d+)?)% per stack\.$/i.exec(line)).filter(Boolean)
  if (power.length === 1) {
    const [_line, direction, number] = power[0]
    facts.push({ topic: ABILITY_ALIASES.get('power overwhelming'),
      text: `Power Overwhelming: урон ${direction.toLowerCase() === 'reduced' ? 'снижен' : 'повышен'} на ${russianAmount(number)}% за стак.` })
  }
  const boiling = lines.map(line => /^Boiling Scream initial damage (reduced|increased) by (\d+(?:\.\d+)?)% and periodic damage (reduced|increased) by (\d+(?:\.\d+)?)%\.$/i.exec(line)).filter(Boolean)
  if (boiling.length === 1) {
    const [_line, initialDirection, initial, periodicDirection, periodic] = boiling[0]
    const change = (direction, number) => `${direction.toLowerCase() === 'reduced' ? 'снижен' : 'повышен'} на ${russianAmount(number)}%`
    facts.push({ topic: ABILITY_ALIASES.get('boiling scream'),
      text: `Boiling Scream: начальный урон ${change(initialDirection, initial)}, периодический — ${change(periodicDirection, periodic)}.` })
  }
  return facts
}

export function normalizePercentUnits(text) {
  return text.replace(/(\d)\s*(?:процент(?:а|ов)?|percent)(?!\p{L})/giu, '$1%')
}

export function balanceEvidence(body, terms = []) {
  const lines = normalizePercentUnits(body ?? '').split(/\r?\n/).map(line => line.trim())
  let raid
  const clauses = lines.flatMap(line => {
    if (RAID_NAMES.includes(line)) raid = line
    return line.split(/(?<=[.!?;])\s+/).map(text => ({ text, raid }))
  })
  const source = []
  for (const { text, raid: scope } of clauses) {
    const change = ENGLISH_CHANGE.exec(text) ?? ENGLISH_RANGE.exec(text)
    if (!change) continue
    const [_clause, entity, metric, direction, value, condition, secondEnd, secondValue] = change
    const up = /^increase/i.test(direction)
    let before
    let after
    if (secondEnd) {
      const firstEnd = value.toLowerCase()
      if (firstEnd === secondEnd.toLowerCase()) continue
      before = amount(firstEnd === 'from' ? condition : secondValue)
      after = amount(firstEnd === 'from' ? secondValue : condition)
      if (Number(before) === Number(after) || (Number(before) < Number(after)) !== up) continue
    }
    const spell = entity.match(/['’]s\s+(.+)$/i)?.[1]
    source.push({
      entity: normalizeEntity(entity).replace(/ bonus$/, ''), metric: metric.toLowerCase().replace('initial damage', 'initial hit damage'),
      spell: spell ? normalizeEntity(spell) : undefined,
      up, amount: secondEnd ? undefined : amount(value), before, after, perStack: !secondEnd && Boolean(condition), raid: scope,
    })
  }

  const spellOwners = new Map()
  for (const fact of source) {
    if (!fact.spell) continue
    const previous = spellOwners.get(fact.spell)
    spellOwners.set(fact.spell, previous !== undefined && previous !== fact.entity ? '' : fact.entity)
  }
  const known = Boolean(source.length) || clauses.some(({ text }) => ENGLISH_STAT.test(text) &&
    ENGLISH_ADJUSTMENT.test(text) && ENGLISH_AMOUNT.test(text))

  return {
    facts: [...verifiedRankFacts(lines), ...verifiedRaidFacts(lines)],
    known,
    supports(text) {
      if (!known) return true
      return normalizePercentUnits(text).split(/(?<=[.!?;])\s+/).every(clause => {
        const values = [...clause.matchAll(/(?<sign>[+−-])?(?<number>\d+(?:[.,]\d+)?)\s*%/gu)]
        const metrics = METRICS.filter(([, pattern]) => pattern.test(clause)).map(([key]) => key)
        const sign = values[0]?.groups.sign
        const up = sign === '+' || UP.test(clause)
        const down = sign === '−' || sign === '-' || DOWN.test(clause)
        const range = RUSSIAN_RANGE.exec(clause)
        // Measurements without a signed stat change keep the existing source-number guard.
        if (!values.length || !metrics.length) return true
        if (NEGATION.test(clause)) return false
        if (!(range || up || down || ABSOLUTE.test(clause))) return true
        if (EXTRA_QUALIFIER.test(clause) || up && down) return false
        const metric = metrics[0]
        if (metrics.slice(1).some(other => other !== 'damage')) return false
        const target = normalizeEntity(clause)
        // One matching ability must not validate the same change for a second, different one.
        const mentioned = new Set(source.filter(fact => fact.entity &&
          ((' ' + target + ' ').includes(' ' + fact.entity + ' ') || ABILITY_ALIASES.get(fact.entity)?.test(clause)))
          .map(fact => fact.entity))
        if (mentioned.size > 1) return false
        const perStack = STACK.test(clause)
        const eligible = source.filter(fact => fact.metric === metric && fact.perStack === perStack)
        let matching
        if (range) {
          if (values.length !== 2 || values.some(value => value.groups.sign)) return false
          const before = amount(range[1])
          const after = amount(range[2])
          matching = eligible.filter(fact => fact.before === before && fact.after === after && (!up || fact.up) && (!down || !fact.up))
        } else {
          if (values.length !== 1 || up === down || ABSOLUTE.test(clause) || !sign && !DELTA.test(clause)) return false
          const value = amount(values[0].groups.number)
          matching = eligible.filter(fact => fact.up === up && fact.amount === value)
        }
        const namedRaids = RAID_NAMES.filter(name => target.includes(name.toLowerCase()))
        const raids = BOTH_RAIDS.test(clause) ? RAID_NAMES : namedRaids
        return matching.some(fact => {
          if (fact.entity === 'all enemies') {
            // A raid-wide melee adjustment cannot substantiate a named ability or narrower target group.
            const generic = namedRaids.reduce((line, name) => line.replace(new RegExp(name, 'giu'), ''), clause)
            if (generic.match(/\p{L}+/gu)?.some(word => !GENERIC_MELEE_WORD.test(word))) return false
            if (raids.length) return raids.every(name => matching.some(other => other.entity === 'all enemies' && other.raid === name))
            return !fact.raid || source.filter(other => other.entity === 'all enemies' && other.metric === metric)
              .every(other => matching.includes(other))
          }
          if (raids.length && (!fact.raid || raids.length !== 1 || raids[0] !== fact.raid)) return false
          const knownAlias = ABILITY_ALIASES.get(fact.entity)
          const glossaryAlias = terms.find(([english]) => english.test(fact.entity))?.[1]?.split(' = ')[1]
          const names = ` ${target} `
          return Boolean(fact.entity) && (names.includes(` ${fact.entity} `) || knownAlias?.test(clause) ||
            glossaryAlias && clause.includes(glossaryAlias) ||
            fact.spell && spellOwners.get(fact.spell) === fact.entity && names.includes(` ${fact.spell} `))
        })
      })
    },
  }
}
