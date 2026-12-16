import { reconcile } from '../forever-news-feed/reconcile.mjs'

const prefix = 'Данные игры · '
const russian = /[а-яё]/iu
const unsafe = /[\p{Cc}\p{Cf}�]|@|[<>`*_]|\]\(|https?:\/\//iu
const names = /^(?:[A-Z][A-Za-z'’–-]*|of|the|and|to|→)(?: (?:[A-Z][A-Za-z'’–-]*|of|the|and|to|→))*$/u
const foreign = /\b(?:increased|reduced|decreased|was|were|instead|deals|grants|causes|now|your|fixed)\b/iu

export class EditorialHold extends Error {
  code = 'HOLD'
  constructor() { super('Patch editor rejected output') }
}

function numbers(line) {
  // Compare ordered values. Normalize explicit NEW (was OLD) pairs before
  // comparing them to OLD → NEW, never sort away a reversal of a rank or rate.
  // Tier names are labels, not quantities. Compare them separately so moving
  // a subject within its own sentence cannot turn T1 into an extra value.
  const tiers = []
  const prose = line.replace(/(?<![\p{L}\d])[ТT](\d+)(?![\p{L}\d])/gu, (_, tier) => {
    tiers.push(tier)
    return 'Tier'
  })
  const ranked = prose.replace(/ед\.(?: (?:здоровья|маны|урона|чести|брони(?: за уровень)?|ярости|энергии))?(?: в секунду)?|силы (?:твоих )?заклинаний/giu, 'ед.')
    .replace(/(от \d+ до \d+) ед\. на (\d+)-м ранге (?=\(было от \d+ до \d+\))/giu, 'на $2-м ранге $1 ед. ')
    .replace(/сверх (\d+) \(было /giu, 'сверх $1. Раньше ')
    .replace(/(?<![\d.,])(\d+)(?: ед\.)? на (\d+)-м ранге (?=\(было \d+(?: ед\.)?\))/giu, 'на $2-м ранге $1 ед. ')
  const ordered = ranked.replace(/(\d+(?:[.,]\d+)?\s*%?)(?:-(?:го|й))?(?:\s+(?:уров(?:ня|ень)(?: предмета)?|по рангам|меньше|больше|сильнее|слабее|сек(?:унд[уы]?|\.)?|за такт|штук(?:а|и)?|шт\.|ед\.))?\s*\(?(?:было|вместо|was)\s+(\d+(?:[.,]\d+)?\s*%?)/giu, '$2 → $1')
  return tiers.join(',') + ':' + (ordered.match(/\d+(?:[.,]\d+)?(?:\s*%)?/gu) ?? [])
    .map(value => value.replace(',', '.').replace(/\s/gu, '')).join('|')
}

export function checkText(old, value) {
  if (typeof value !== 'string' || !value.trim()) throw new EditorialHold()
  const original = old.startsWith(prefix) ? old.slice(prefix.length) : old
  const text = value.trim().replace(/^Данные игры · /u, '')
  if (original === text && (names.test(text) && !foreign.test(text) || /^https?:\/\/[^\s<>]+$/u.test(text))) return old
  if (unsafe.test(text) || !russian.test(text) || foreign.test(text) || numbers(original) !== numbers(text) ||
      /[^\p{Script=Cyrillic}\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(text)) throw new EditorialHold()
  return old.startsWith(prefix) ? prefix + text : text
}

// Collapse only long build inventories with no mechanical changes listed.
// Preserve actual effects, recipes and numeric rows. The card links to the list.
export function inventory(sections) {
  return sections.map(section => {
    if (section.key !== 'items') return section
    const synced = section.lines.some(line => line.startsWith(prefix + 'Ни один предмет не изменился. Клиент теперь содержит'))
    if (section.lines.length < (synced ? 15 : 25)) return section
    const groups = new Map()
    const lines = []
    for (const line of section.lines) {
      const m = /^Данные игры · (Измененное оружие и доспехи|Измененные расходуемые и прочие предметы|Новые предметы): ((?:[^:;.!?\d%→]{2,55}: )?[^:;.!?\d%→]{2,100})$/u.exec(line)
      if (!m) lines.push(line)
      else groups.set(m[1], (groups.get(m[1]) ?? 0) + 1)
    }
    if (section.lines.length - lines.length < (synced ? 12 : 20)) return section
    const details = lines.filter(line => line !== prefix + 'Ни один предмет не изменился.')
    return { ...section, lines: [...groups].map(([label, count]) =>
      prefix + (synced ? 'Перенесено в клиент · ' : '') + label + ': ' + count + ' поз. в списке без подробностей.').concat(details) }
  })
}

// Only prose crosses the trust boundary. Spell IDs, icons, provenance and links stay local.
export async function editPatch(editor, entry, article, rejects = 0) {
  article = { ...article, sections: inventory(article.sections) }
  const request = {
    title: entry.title,
    ...(rejects > 0 && { retry: true }),
    ...(rejects >= 2 && { split: true }),
    sections: article.sections.map(({ key, title, lines }) => ({ key, title, lines })),
    official: article.official?.[0],
  }
  if (!editor?.fetch) throw new Error('Patch editor unavailable')
  const response = await editor.fetch('https://editor.internal/patch', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
  })
  if (response.status === 202) return null
  if (response.status === 422) throw new EditorialHold()
  if (!response.ok) throw new Error('Patch editor unavailable')
  const result = await response.json().catch(() => null)
  article = { ...article, sections: reconcile(article.sections, result?.authority) }
  if (!Array.isArray(result?.sections) || result.sections.length !== article.sections.length) throw new EditorialHold()
  const sections = article.sections.map((source, i) => {
    const target = result.sections[i]
    if (target?.key !== source.key || !Array.isArray(target.lines) ||
        target.lines.length !== source.lines.length) throw new EditorialHold()
    const title = checkText(source.title, target.title)
    if (russian.test(source.title) && title !== source.title) throw new EditorialHold()
    return { ...source, title, lines: source.lines.map((line, n) => checkText(line, target.lines[n])) }
  })
  return { ...article, sections, ...(result.authority && { reviewAuthority: result.authority }) }
}

export function checkedCards(cards) {
  if (!cards.length) throw new EditorialHold()
  for (const { embeds } of cards) {
    const text = embeds.map(e => [e.title, e.author?.name, e.description].filter(Boolean).join(' ')).join('\n')
    const visible = text.replace(/https?:\/\/\S+|<:\w+:\d+>/gu, '')
    const length = embeds.reduce((sum, e) => sum + (e.title?.length ?? 0) +
      (e.author?.name.length ?? 0) + (e.description?.length ?? 0), 0)
    if (!russian.test(visible) || /�|@(?:everyone|here)|\b(?:undefined|null|NaN)\b/u.test(visible) ||
        length > 6000 || embeds.length > 10 ||
        embeds.some(e => e.description?.length > 4096 || e.title?.length > 256 || e.author?.name.length > 256)) throw new EditorialHold()
  }
  return cards
}
