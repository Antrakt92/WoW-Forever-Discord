import { recipeAmounts } from './comparisons.mjs'

const profession = /^(Алхимия|Наложение чар|Инженерное дело|Кожевничество|Портняжное дело|Кузнечное дело|Травничество|Горное дело|Снятие шкур|Кулинария|Рыбная ловля|Рыбалка|Первая помощь): (.+)$/u

// Keep unlabelled lines in their source section, never under the preceding trade.
export function splitProfessions(section) {
  if (section.key !== 'professions') return [section]
  const groups = []
  for (const line of section.lines) {
    const match = profession.exec(line)
    const title = match?.[1] ?? section.title
    if (groups.at(-1)?.title !== title) {
      groups.push({ ...section, title, icon: match ? undefined : section.icon, lines: [] })
    }
    groups.at(-1).lines.push(match ? match[2].replace(/^[а-яё]/u, c => c.toUpperCase()) : line)
  }
  return groups
}

// Parse every reagent, or leave the whole source line intact, including qualifiers.
export function recipeBlock(line, render, escape) {
  const recipe = /^«([^«»\n]+)» теперь требует (.+)\.$/u.exec(line)
  if (!recipe) return
  const rows = []
  for (const part of recipe[2].split(/ и (?=\d+ шт\. «|«)/u)) {
    const count = /^(\d{1,5}) шт\. «([^«»\n]+)» \(было (\d{1,5})\)$/u.exec(part)
    if (count) {
      rows.push('• ' + escape(count[2]) + ' — ' + recipeAmounts(count[3], count[1]))
      continue
    }
    const swap = /^«([^«»\n]+)» \(было: «([^«»\n]+)»\)$/u.exec(part)
    if (!swap) return
    const replacement = swap[1] === 'Хрустальную колбу' ? 'Хрустальная колба' : swap[1]
    rows.push('• ' + escape(swap[2]) + ' → **' + escape(replacement) + '**')
  }
  return '**' + render(recipe[1]) + '**\n' + rows.join('\n')
}

export function developerComment(line, render) {
  const comment = /^Blizzard: (.+)$/u.exec(line)
  if (comment) return '**Комментарий Blizzard**\n> ' + render(comment[1])
}
