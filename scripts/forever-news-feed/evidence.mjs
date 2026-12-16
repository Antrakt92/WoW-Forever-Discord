import { classLabels } from '../forever-interactions/commands.mjs'
import { recipeAmounts, isDiscount } from '../forever-patch-feed/comparisons.mjs'
import { normalizePercentUnits } from './balance.mjs'
import { coversHotfix } from './brief.mjs'

// Operate on visible prose. URLs, Discord emoji snowflakes and dates are not
// evidence for a combat value. Leave schedule/date translation to the editor.
function prose(input) {
  return normalizePercentUnits(input.normalize('NFC'))
    .replace(/<a?:\w+:\d+>|<t:\d+(?::\w)?>|https?:\/\/\S+/gu, '')
    .replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? +\d{1,2}(?:st|nd|rd|th)?(?:,? +20\d\d)?\b/gi, '')
    .replace(/\b\d{1,2} +(января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)(?: +20\d\d)?/giu, '')
    .replace(/\b(?:20\d\d-\d\d-\d\d|\d\d?\.\d\d?\.20\d\d)\b/g, '')
    .replace(/\b(\d{1,2})(?::(\d\d))? *(am|pm)\b/gi, (_, h, m, suffix) =>
      (Number(h) % 12 + (/pm/i.test(suffix) ? 12 : 0)) + ':' + (m ?? '00'))
    .replace(/[*_\x60]/g, '').replace(/\r/g, '').replace(/[\u00a0\u202f]/g, ' ')
    .replace(/(?<=\d) (?=\d{3}(?!\d))/g, '')
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, /[а-яё]/iu.test(input) ? '.' : '')
    .replace(/(?<=\d),(?=\d)/g, '.')
    .replace(/\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)+%/gu, list => list.replaceAll('/', '%/'))
    .replace(/(\d+(?:\.\d+)?) *(–|—|-|→|до|to) *(\d+(?:\.\d+)?) *%/giu, '$1% $2 $3%')
}

// Reproduce only the formatter's derived suffix, keeping both operands for
// source comparison. Never strip arbitrary parenthesized percentages.
function checkedDeltas(visible, issues) {
  const pair = /(?<![\d.])((\d{1,8}(?:\.\d{1,4})?)(%?) → (\d{1,8}(?:\.\d{1,4})?)(%?)(?: [а-яё. ]{1,32})?) \(([+−-])(\d+(?:\.\d+)?)(%| п\. п\.)\)/gu
  return visible.replace(pair, (match, base, old, a, next, b, sign, n, unit, index) => {
    const discount = isDiscount(visible.slice(Math.max(index - 180, 0), index).split('\n').at(-1))
    if (unit === '%' && !(a && discount)) {
      if (recipeAmounts(old, next).endsWith('(' + sign + n.replace('.', ',') + '%)')) return base
    } else if (unit !== '%' && a && b) {
      const points = Number(next) - Number(old)
      if (Math.abs(points - Number(n) * (sign === '+' ? 1 : -1)) < 1e-7) return base
    }
    issues.add('Проверь изменение в процентах или процентных пунктах')
    return match
  })
}

export function validDeltas(text) {
  const issues = new Set()
  checkedDeltas(prose(text), issues)
  return issues.size === 0
}

function amounts(text) {
  const found = new Set()
  for (const [raw, number, pct] of text.matchAll(/\b\d{1,2}:\d\d\b|(\d+(?:\.\d+)?)( *%)?/g)) {
    found.add(number ? String(Number(number)) + (pct ? '%' : '') : raw.replace(/^0(?=\d)/, ''))
  }
  return found
}

function transitions(text) {
  const result = []
  for (const [, a, b] of text.matchAll(/(?:с |from )?(\d+(?:\.\d+)?)%? *(?:→|до|to) *(\d+(?:\.\d+)?)%?/giu)) {
    result.push([a, b])
  }
  for (const [, b, a] of text.matchAll(/(\d+(?:\.\d+)?)%? *(?:\(was |вместо |\(было )(\d+(?:\.\d+)?)%?/giu)) {
    result.push([a, b])
  }
  return result
}

// Bind unambiguous rank rows and named spells to their own evidence, not
// numbers from another line in the same section. Leave mixed rows to review.
function anchoredRows(text) {
  const rows = new Map()
  for (const line of text.split('\n')) {
    const rank = /^(?:[-•] *)?(?:Rank|Ранг) +(\d+)(?!\d) *(?:[—:]|$)/iu.exec(line)
    const names = [...line.matchAll(/«([^»]+)»/gu)]
    const key = rank ? 'ранг ' + rank[1] : names.length === 1 && names[0][1].toLowerCase()
    if (key) rows.set(key, rows.has(key) ? null : line)
  }
  return rows
}

function checkRows(source, text, issues) {
  const before = anchoredRows(source)
  for (const [key, line] of anchoredRows(text)) {
    const evidence = before.get(key)
    if (!line || !evidence) continue
    const expected = amounts(evidence)
    if (expected.size && [...amounts(line)].some(v => !expected.has(v))) issues.add('Значения не совпадают для ' + key)
    const pairs = transitions(evidence)
    if (pairs.length === 1 && transitions(line).some(([a, b]) => a === pairs[0][1] && b === pairs[0][0] && a !== b)) {
      issues.add('Перепутаны старое и новое значения для ' + key)
    }
  }
}

function checkSpells(source, text, abilities, issues) {
  if (!abilities?.length) return
  let heading
  for (const line of text.split('\n')) {
    if (!line.trim()) heading = undefined
    const [, name] = /^(?:[-•] *)?(\p{L}+)(?:[.:]|$)/u.exec(line) ?? []
    const explicit = name && [...classLabels].find(([, label]) => name === label)?.[0]
    if (explicit && line === name) heading = explicit
    const owner = explicit ?? heading
    const quotes = [...line.matchAll(/«([^»]+)»/gu)]
    for (const [, spell] of quotes) {
      const candidates = abilities.filter(a => (a.name ?? a.ru) === spell && a.classSlug)
      if (owner && candidates.length && !candidates.some(a => a.classSlug === owner)) issues.add('Проверь класс для ' + spell)
      if (quotes.length !== 1 || candidates.length !== 1 || !candidates[0].en) continue
      const en = candidates[0].en
      const lines = source.split('\n').filter(row => row.includes(en))
      // Only a standalone, fully numeric cooldown. Multiline tooltips and
      // multiple mentions can contain a valid exception or a second rank.
      if (lines.length !== 1 || !lines[0].startsWith(en + ' cooldown ')) continue
      const cd = /^cooldown (?:reduced|increased) to (\d+) seconds \(was (\d+)\)\.?$/i.exec(lines[0].slice(en.length + 1))
      if (cd && transitions(line).some(([a, b]) => a !== cd[2] || b !== cd[1])) {
        issues.add('Проверь время восстановления для ' + spell)
      }
    }
  }
}

function checkMechanics(source, text, issues, official) {
  const clauses = text.split(/(?<=[.!?;])\s+|\n/u)
  const evidence = /Stalagmite Upheaval/i.test(official) ? official : source
  const rates = new Set(Array.from(evidence.matchAll(/Stalagmite Upheaval(?:['’]s (?:single target|AOE target))? damage reduced by ([\d.]+)%/gi), m => m[1] + '%'))
  const discount = source.match(/Mana discount to Power Word: Shield[^.\n]*?increased to (\d+)% \(was (\d+)%\)/i)
  const trash = source.match(/All non-encounter enemies[’']? health reduced by (\d+(?:\.\d+)?)%/i)
  for (const clause of clauses) {
    if (trash && /тр[еэ]ш|обычн|вне бо|небосс/iu.test(clause) && /здоров|хп/iu.test(clause) &&
        /вырос|больше|увелич|повыс/iu.test(clause) && amounts(clause).has(trash[1] + '%')) {
      issues.add('Здоровье обычных противников уменьшилось')
    }
    if (rates.size && /стал[ао]гмитов|Stalagmite Upheaval/iu.test(clause)) {
      const pct = [...amounts(clause)].filter(n => n.endsWith('%'))
      const range = /\d% [–-] \d+(?:\.\d+)?%/u.test(clause)
      if ((pct.length === 1 || range) && (pct.some(n => !rates.has(n)) || /повыс|увелич|вырос|сильнее/iu.test(clause))) {
        issues.add('Сверь снижение урона «Сталагмитового сдвига»')
      }
    }
    if (discount && /скидк|экономи|оберег\p{L}* души/iu.test(clause) &&
        transitions(clause).some(([a, b]) => a === discount[1] && b === discount[2])) {
      issues.add('Перепутаны значения скидки на «Слово силы: Щит»')
    }
  }
}

// For patches use one source section at a time, before the formatter computes
// relative deltas. News may summarize a subset of the original evidence.
export function issuesFor({ source, text, kind, abilities, official }) {
  if (!source?.trim() || !text?.trim()) return ['Нет исходника или текста']
  const original = prose(source)
  const issues = new Set()
  const visible = checkedDeltas(prose(text), issues)
  const reference = prose(official ?? '')
  const expected = amounts(original)
  const actual = amounts(visible)
  const corrections = amounts(reference)
  const unsupported = [...actual].filter(v => !expected.has(v) && !corrections.has(v))
  if (unsupported.length) issues.add('Нет в источнике: ' + unsupported.slice(0, 8).join(', '))
  if (kind === 'patch') {
    const missing = [...expected].filter(v => !actual.has(v))
    if (missing.length) issues.add('Пропущены значения: ' + missing.slice(0, 8).join(', '))
  }
  if (!coversHotfix(original, visible)) issues.add('Проверь классы и здоровье обычных противников вне боя с боссами')
  checkRows(original, visible, issues)
  checkMechanics(original, visible, issues, reference)
  checkSpells(original, visible, abilities, issues)
  return [...issues].slice(0, 8)
}
