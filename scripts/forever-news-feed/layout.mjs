import { classLabels } from '../forever-interactions/commands.mjs'
import { isClassName, isClassHeading } from '../forever-spell-icons/ability-line.mjs'
import { comparisonLine, recipeAmounts } from '../forever-patch-feed/comparisons.mjs'
import { splitProfessions, recipeBlock, developerComment } from '../forever-patch-feed/professions.mjs'

const classPoint = /^(\p{L}+(?:-\p{L}+)?)[.:] (.+)$/u
const quantity = /(?<![\p{L}\d.,+−–—/-])[+−-]?\d+(?:[.,]\d+)?(?:[–-]\d+(?:[.,]\d+)?)?(?:%| (?:минут(?:а|ы)?|час(?:а|ов)?|игрок(?:а|ов)?))(?![\p{L}\d])/gu
const literal = text => text.replace(/[\\*_~|]/g, '\\$&')

// Collapse only explicit before → after pairs. An exception, condition or missing unit
// must stay with the original sentence rather than disappearing from a compact table.
function recipe(point) {
  const match = /^«([^«»\n]{1,70})»\. (.+)\.$/u.exec(point)
  if (!match) return
  const lines = ['**' + literal(match[1]) + '**']
  for (const entry of match[2].split('. ')) {
    const pair = /^(\p{L}.{0,64}?) — (\d{1,5}) → (\d{1,5})$/u.exec(entry)
    if (!pair || /[→\d]/u.test(pair[1])) return
    lines.push('• ' + literal(pair[1]) + ' — ' + recipeAmounts(pair[2], pair[3]))
  }
  return lines.join('\n')
}

// A broken heading must not assign the following unlabelled bullet to a class.
function readablePoints(description, highlights) {
  const key = text => text.replace(/[.!]+$/u, '').replace(/ё/g, 'е').toLowerCase()
  const seen = new Set(description ? [key(description)] : [])
  const points = []
  for (const raw of highlights) {
    const bare = raw.replace(/[.:]$/u, '')
    if (isClassName(bare) || classLabels.has(bare.toLowerCase()) || /^(Подземелья|Задания|Квесты|Классы|Предметы|Профессии)$/u.test(bare)) continue
    const label = classPoint.exec(raw)
    const role = classLabels.get(label?.[1].toLowerCase()) ?? label?.[1]
    const point = role && isClassHeading(role) ? role + '. ' + label[2] : raw
    const id = key(point)
    if (!id || seen.has(id)) continue
    seen.add(id)
    points.push(point)
  }
  return points
}

// Correct only known variants of spells already identified in the English class section.
// Leave unrelated nouns and longer quoted names alone.
function spellLabels(text, abilities) {
  if (!abilities?.length) return text
  const known = (slug, name) => abilities.some(a => a.classSlug === slug && a.name === name)
  return text.replace(/«[^«»\n]*»|(?<![\p{L}\p{N}_])(?:(?:[Уу]дар )?(?:Смертельный|Пробивающий) Удар|(?:перезарядки|восстановления) Быстрины)(?![\p{L}\p{N}_])/gu, raw => {
    if (raw.startsWith('«')) return raw
    if (raw.endsWith('Быстрины')) return known('shaman', 'Быстрина') ? raw.replace('Быстрины', '«Быстрины»') : raw
    const name = raw.replace(/^[Уу]дар /u, '').replace(/ Удар$/u, ' удар')
    return known('warrior', name) ? '«' + name + '»' : raw
  })
}

export function newsLines({ status, description, highlights, abilities }, legacy) {
  const format = text => {
    if (!legacy) text = spellLabels(text, abilities)
    const rendered = status ? comparisonLine(text, literal, 'news') : literal(text)
    // The comparison renderer already owns its Markdown and percent deltas.
    if (legacy || rendered.includes('**')) return rendered
    return rendered.replace(quantity, '**$&**')
  }
  const lines = []
  if (status && (legacy || status !== '⚪ Срок не указан')) lines.push('**' + status + '**', '')
  const points = legacy ? (highlights ?? []).filter(point => point !== description) : readablePoints(description, highlights ?? [])
  if (description) lines.push(format(description), ...(points.length ? [''] : []))
  let previous
  const groups = legacy ? [{ lines: points }] : splitProfessions({ key: 'professions', title: 'Профессии', lines: points })
  for (const group of groups) {
    const profession = group.title && group.title !== 'Профессии' ? group.title : undefined
    for (const [index, point] of group.lines.entries()) {
      const label = !legacy && classPoint.exec(point)
      const role = label && isClassHeading(label[1]) && label
      const ingredients = !legacy && !role && (recipe(point) || recipeBlock(point, literal, literal))
      const comment = !legacy && developerComment(point, literal)
      const current = profession || role?.[1] || (ingredients ? 'recipe' : undefined)
      if ((current !== previous || ingredients || comment) && lines.at(-1)) lines.push('')
      // Group headings with the first line to avoid orphaning them at the embed limit.
      const heading = (profession ? index === 0 : role && previous !== current) ? '**' + current + '**\n' : ''
      lines.push(heading + (ingredients || comment || '• ' + format(role ? role[2] : point)))
      previous = current
    }
  }
  return lines
}
