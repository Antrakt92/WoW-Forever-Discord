// Only compare explicit before/after values. Never infer a missing rank or reconstruct a base from a percentage.
const number = String.raw`(?:0|[1-9]\d{0,7})(?:[.,]\d{1,4})?`
const unit = String.raw`(?:%|ед\.(?: здоровья)?(?: в секунду)?|сек\.|секунд(?:а|ы|у)?|мин\.|минут(?:а|ы|у)?)`
const value = String.raw`(${number})(?:\s?(${unit}))?`
const range = /на рангах (\d{1,2})[–-](\d{1,2}): /iu
const byRank = new RegExp(String.raw`${value} вместо ${value} на (\d{1,2})-м(?: ранге)?(, | и |\.(?: |$)|$)`, 'iyu')
const scalar = new RegExp(String.raw`(?<![\p{L}\d.,+−–—/\-])${value}( урона (?:от )?оружия)? (?:\(было:? ${value}\)|вместо ${value})(?=$|\.(?!\d)|[,;] )`, 'iu')
const fromTo = new RegExp(String.raw`(?:^| )с ${value} до ${value}(?=$|\.(?!\d)|[,;] )`, 'iu')
const sequence = String.raw`(${number}(?:, ${number}){0,14} и ${number})(?:\s?(${unit}))?`
const byOrder = new RegExp(String.raw`по рангам(?: на)? ${sequence} вместо ${sequence}(?=$|\.(?!\d)|[,;] )`, 'iu')
const series = String.raw`(${number}(?:/${number}){1,15})(?:\s?(${unit}))?`
const bySlash = new RegExp(String.raw`(?<![\p{L}\d.,+−–—/\-])${series} \(было:? ${series}\)(?=$|\.(?!\d)|[,;] )`, 'iu')
const player = new Set(['mage','warlock','priest','druid','shaman','paladin','warrior','rogue','hunter','undead'])
const sign = { buff: '🟢 ', nerf: '🔴 ' }

function canonical(unit) {
  if (!unit) return ''
  if (/^сек/u.test(unit)) return 'сек.'
  if (/^мин/u.test(unit)) return 'мин.'
  return unit
}

function direction(text, key) {
  if (key && !player.has(key)) return 0
  if (/Оникси|босс|противник|получа|получ[её]н|входящ|по вам|урон по |угроз|исступлен|не измен|по-прежнему|не более|не менее|штраф|снижени[ея] урона/iu.test(text)) return 0
  if (/время восстановления|кулдаун|(?:^| )КД(?: |$)|стоимость|затраты маны/iu.test(text)) {
    if (/сокращает|уменьшает|снижает|увеличивает|бонус/iu.test(text)) return 0
    return -1
  }
  if (/(?:снижает|уменьшает|сокращает) .*урон/iu.test(text)) return 0
  if (/поглоща|похищает|исцелен|лечит|урон|сила атаки|броня|уклонени|восстанавливает здоровье/iu.test(text)) return 1
  return 0
}

// Exact integer arithmetic gives consistent half-up rounding, including decimal inputs.
function scaled(value) {
  const [whole, fraction = ''] = value.split(/[.,]/)
  return BigInt(whole + fraction.padEnd(4, '0'))
}

function comparison(before, after, unit, effect, rank) {
  const base = scaled(before)
  const change = scaled(after) - base
  const tag = !change || !effect ? '' : (change > 0n) === (effect > 0) ? 'buff' : 'nerf'
  const pctUnit = unit === '%' ? '%' : ''
  const suffix = unit && !pctUnit ? ' ' + unit : ''
  let text = (sign[tag] ?? '') + (rank ? 'Ранг ' + rank + ' — ' : '') +
    before.replace('.', ',') + pctUnit + ' → **' + after.replace('.', ',') + pctUnit + '**' + suffix
  if (base && change) {
    const absolute = change < 0n ? -change : change
    const hundredths = (10000n * absolute + base / 2n) / base
    const digits = String(hundredths).padStart(3, '0')
    const percent = (digits.slice(0, -2) + ',' + digits.slice(-2)).replace(/,?0{1,2}$/, '')
    text += hundredths ? ' (' + (change > 0n ? '+' : '−') + percent + '%)' :
      change > 0n ? ' (рост менее 0,01%)' : ' (снижение менее 0,01%)'
  }
  return { text, tag }
}

function ranked(line, match, key) {
  const head = line.slice(0, match.index + match[0].length).trimEnd()
  const effect = direction(head, key)
  let commonUnit
  const rows = []
  byRank.lastIndex = match.index + match[0].length
  for (;;) {
    const part = byRank.exec(line)
    if (!part) return
    const [, after, currentUnit, before, previousUnit, ordinal, separator] = part
    const rank = Number(ordinal)
    if (!rank || rank < +match[1] || rank > +match[2] || rank <= (rows.at(-1)?.rank ?? 0)) return
    commonUnit ??= canonical(currentUnit || previousUnit)
    if ([currentUnit, previousUnit].some(u => u && canonical(u) !== commonUnit)) return
    rows.push({ rank, ...comparison(before, after, commonUnit, effect, rank) })
    if (!separator || separator.startsWith('.')) break
  }
  return { head, rows, tail: line.slice(byRank.lastIndex) }
}

function ordered(line, key, match, explicitRanks) {
  const [, current, currentUnit, previous, previousUnit] = match
  const head = line.slice(0, match.index).trimEnd()
  const tail = line.slice(match.index + match[0].length)
  if (previousUnit && canonical(currentUnit) !== canonical(previousUnit) || /^, \d/u.test(tail)) return
  const after = current.split(/, | и |\//u)
  const before = previous.split(/, | и |\//u)
  if (before.length !== after.length) return
  const effect = direction(head, key)
  const rows = before.map((old, i) => comparison(old, after[i], canonical(currentUnit), effect, explicitRanks ? i + 1 : undefined))
  return { head: head.replace(/ (?:до|на)$/iu, '') + ':', rows, tail: tail.replace(/^\. ?/u, '').replace(/^, /u, '') }
}

function parse(line, key) {
  if (!/вместо|было|до \d/iu.test(line)) return
  const ranks = range.exec(line)
  if (ranks) return ranked(line, ranks, key)
  if (/по рангам/iu.test(line)) {
    const ranks = byOrder.exec(line)
    return ranks && ordered(line, key, ranks, true)
  }
  const series = bySlash.exec(line)
  if (series) return ordered(line, key, series, false)
  const direct = fromTo.exec(line)
  const match = direct ?? scalar.exec(line)
  if (!match) return
  const head = line.slice(0, match.index).trimEnd()
  const tail = line.slice(match.index + match[0].length)
  if (/\d%?(?:,| и)$/iu.test(head) || /^, \d/u.test(tail)) return
  if (!head || /\d$|(?:снижен|повышен|увеличен|уменьшен)[а-я]* на$|(?:больше|меньше) на$/iu.test(head)) return
  const [, first, firstUnit] = match
  const [qualifier = '', other, otherUnit, instead, insteadUnit] = direct ? ['', ...match.slice(3)] : match.slice(3)
  const second = other ?? instead
  const secondUnit = otherUnit ?? insteadUnit
  if (secondUnit && canonical(firstUnit) !== canonical(secondUnit)) return
  const [before, after] = direct ? [first, second] : [second, first]
  const row = comparison(before, after, canonical(firstUnit), direction(head + qualifier, key))
  return { head: head.replace(/ до$/iu, ':'), rows: [row], tail: qualifier + tail }
}

function clauses(line) {
  // A single spell may have separate, even opposite changes to damage and cooldown.
  return line.split(/(?<=\)), (?=а время восстановления )/iu)
}

export function comparisonTags(lines, key) {
  const tags = new Set()
  for (const line of lines.flatMap(clauses)) {
    for (const { tag } of parse(line, key)?.rows ?? []) if (tag) tags.add(tag)
  }
  return [...tags]
}

export function comparisonLine(line, render, key) {
  return clauses(line).map(text => renderClause(text, render, key)).join(', ')
}

function renderClause(line, render, key) {
  const result = parse(line, key)
  if (!result) return render(line)
  const { head, rows, tail } = result
  if (rows.length > 1 || rows[0].rank) {
    return [render(head), ...rows.map(row => row.text), ...(tail ? [render(tail)] : [])].join('\n')
  }
  return render(head) + ' ' + rows[0].text + render(tail)
}
