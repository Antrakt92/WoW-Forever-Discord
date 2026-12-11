// The RSS often leaves the actual item links empty. An effect is evidence for
// that effect only, not for an item name, a boss or a particular equipment slot.
const articleTitle = /^(?:Over|More than) ([1-9]\d{0,4}) New Items Discovered (?:from|in) (?:the )?WoW: Forever['’]s (?:Newest Raids|First Raid Tier)$/i
const opening = /^(?:Over|More than) ([1-9]\d{0,4}) new items were discovered(?: yesterday)? (?:from|in) WoW: Forever['’]s first raid tier(?:[.!]| and we['’]re highlighting some of the coolest new items!)$/i

// Require the heading and a complete statement together. A revised condition
// or an extra sentence limiting the effect must not inherit the previous copy.
const details = [
  ['Full Bags', /^Plate players have an item with a special effect granting bonus strength if their bags are completely full\.$/i,
    'Один из предметов для латников даёт бонус к силе, если в сумках нет ни одного свободного места.'],
  ['Real Life Time', /^Some items from the new raids increase their effects when played at a certain point during the day \(or night\)! One item specifically will completely change its effect year-round, depending on the time of the year\.$/i,
    'Некоторые вещи сильнее в определённое время суток. У одной эффект полностью меняется в зависимости от времени года.'],
  ['Threat', /^Having trouble with threat\? Some items provide bonus threat or reduced threat\.$/i,
    'Одни предметы повышают угрозу, другие снижают.'],
  ['Anti-CC', /^Some items reduce the chance of being hit by specific CC effects\.$/i,
    'Часть экипировки снижает шанс попасть под отдельные виды контроля.'],
  ['Situational Utility', /^Many unique items offer situational utility\. If you want to avoid a knockback or have a chance of cleansing poisons, check these items out\.$/i,
    'Есть вещи, которые помогают избежать отбрасывания или дают шанс снять яд.'],
  ['Weapons', /^Weapons also have some interesting effects, such as reducing the chance to miss or having a chance to purge your foe on hit\.$/i,
    'Эффекты оружия — меньше промахов или шанс снять бафф с цели при попадании.'],
  ['Lock Picking', /^This staff looks like a key and has a unique effect: Key to the Kingdom\. What could this key open\?$/i,
    'У посоха в форме ключа есть эффект Key to the Kingdom. Что он открывает, пока неизвестно.'],
]

export function raidLoot({ title, body } = {}) {
  if (typeof title !== 'string' || typeof body !== 'string') return
  const count = articleTitle.exec(title)?.[1]
  if (!count || /\b(?:correction|retracted|erratum|update|incorrect|mistake|except|no longer|not actually)\b/i.test(body)) return
  const lines = body.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  if (opening.exec(lines[0])?.[1] !== count) return
  for (const [, total] of body.matchAll(/\b(\d+) new items\b/gi)) if (total !== count) return
  const facts = []
  for (const [heading, pattern, text] of details) {
    const index = lines.indexOf(heading)
    if (index < 0 || lines.lastIndexOf(heading) !== index || !pattern.test(lines[index + 1])) continue
    const next = lines[index + 2]
    if (next && !details.some(([label]) => label === next) && next !== 'Bonus Effects' && next !== 'Swimming') continue
    facts.push(text)
  }
  if (!facts.length) return
  const [description, ...highlights] = facts
  return { title: 'В первых рейдах WoW Forever нашли больше ' + count + ' новых предметов', description, highlights }
}
