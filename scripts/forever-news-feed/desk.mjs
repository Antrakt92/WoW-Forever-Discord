import { issuesFor } from './evidence.mjs'
import { standard } from './standard.mjs'
import { reference } from './references.mjs'
import { authorityFor, reconcile } from './reconcile.mjs'
import { formatPatch } from '../forever-patch-feed/format.mjs'
import { checkText, checkedCards } from '../forever-patch-feed/patch-editor.mjs'

const hold = issues => { throw Object.assign(Error('Editorial hold'), { code: 'HOLD', issues }) }
const strings = lines => Array.isArray(lines) && lines.every(x => typeof x === 'string' && x.trim())
const bytes = x => new TextEncoder().encode(JSON.stringify(x))
async function keyFor(data) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes(data))),
    x => x.toString(16).padStart(2, '0')).join('')
}

// Review the actual presentation. A rewritten card has to pass the same gates
// again, even if the second model considers the correction sufficient.
async function pair({ ai, kind, material, validate, reserve }) {
  async function ask(review, draft) {
    const input = JSON.stringify({ ...material, ...draft })
    if (bytes(input).length > 57000) hold(['Слишком большой материал'])
    if (reserve && !await reserve(review ? 1 : 2)) throw Error('Editorial queue full')
    return ai.run('sol', {
      desk: kind, review, max_tokens: kind === 'news' ? 1800 : 4800,
      messages: [{ role: 'system', content: standard(kind, material.title, review) },
        { role: 'user', content: input }],
    })
  }
  function inspect(raw) {
    try { return validate(raw) } catch (error) {
      if (error.code !== 'HOLD') throw error
      return { issues: error.issues ?? ['Проверь язык, числа, порядок строк и полноту'], visible: raw }
    }
  }
  const draft = inspect(await ask(false))
  const reply = await ask(true, { visible: draft.visible, errors: draft.issues })
  const final = reply.verdict === 'EDIT' ? inspect(reply) : draft
  if (!['OK', 'EDIT'].includes(reply.verdict) || final.issues.length || !final.value) {
    hold(final.issues.length ? final.issues : ['Редактор не подтвердил текст'])
  }
  return final.value
}

export async function editStory({ ai, item, render, reserve, transport }) {
  const { title, body, context, abilities } = item
  if (!(body || context)) hold(['Нет текста новости'])
  const official = await reference(item.sourceBlizzardLinks?.[0], transport)
  const source = [title, body, context].filter(Boolean).join('\n')
  const terms = abilities?.map(({ en, name, classSlug }) => [en, name, classSlug])
  const focus = /hotfix|class tuning/i.test(title) && source.length > 3000
    ? 'Это краткая новость рядом с отдельными патчноутами. Сконцентрируйся на главном. Одно предложение на класс, по одному на рейд, исключения и награды. До 1600 знаков. Не переноси списки рангов. Non-encounter enemies — обычные противники вне боёв с боссами. The Barrow Deeps — Обитель, Hyjal Summit — Вершина Хиджала.'
    : /Barrow Deeps|Hyjal Summit/i.test(source)
      ? 'Названия рейдов как в патчноутах: The Barrow Deeps — Обитель, Hyjal Summit — Вершина Хиджала. Склоняй по смыслу. Не меняй эти слова внутри английского названия задания.'
      : undefined
  const retry = item.failures > 0
    ? 'Перепроверь с нуля. Если в источнике разное написание одного имени, опусти спорное имя, сохрани условие и действие. Не выбирай написание наугад. При конфликте ключевых фактов — HOLD.'
    : undefined
  return pair({ ai, reserve, kind: 'news', material: { title, source, terms, official, focus, retry },
    validate({ title, description, highlights }) {
      if (!strings([title, description]) || !strings(highlights) || title.length > 140 ||
          new Set([title, description, ...highlights].map(s => s.trim().toLowerCase())).size !== 2 + highlights.length) {
        hold(['Нужны разные заголовок, вступление и пункты'])
      }
      const value = { title, description, highlights }
      const visible = render(value)
      const issues = issuesFor({ source, text: visible, kind: 'news', abilities, official })
      if (/\b(?:were|increased|reduced|instead|decreased|fixed|damage to|has been|is now|can be|will be|now grants)\b/iu.test(visible)) {
        issues.push('Остались английские предложения')
      }
      return { visible, value, issues }
    } })
}

function batches(sections, split) {
  const groups = []
  let size = 0
  for (const [index, section] of sections.entries()) {
    if (!strings([section.title, section.key]) || !strings(section.lines) || !section.lines.length) hold()
    for (const line of section.lines) {
      const length = bytes(line).length + 8
      if (length > 11000) hold()
      if (!groups.length || size + length > (split ? 4200 : 8500) ||
          split && groups.at(-1).reduce((sum, s) => sum + s.lines.length + 1, 0) >= 18) {
        groups.push([])
        size = 0
      }
      const group = groups.at(-1)
      if (group.at(-1)?.index !== index) {
        group.push({ index, title: section.title, key: section.key, lines: [] })
        size += bytes(section.title).length + 50
      }
      group.at(-1).lines.push(line)
      size += length
    }
  }
  return groups
}

async function patchGroup(ai, title, group, official, reserve, retry) {
  const rows = group.flatMap(s => [s.title, ...s.lines])
  const rules = 'В lines входят заголовки и строки подряд. Верни ровно ' + rows.length +
    ' строк в исходном порядке. Цифры, проценты и их порядок должны остаться в той же строке. Числа словами оставь словами («два противника», «четырёх тотемов»). Не переписывай русские заголовки. При проверке видимый текст уже содержит расчёты и оформление, их не добавляй в строки. В EDIT верни все строки как в rows. Исправляй стилистику, не меняя факты. Не дополняй данными из других разделов.'
  const guidance = retry ? 'Прошлая версия отклонена. Если строка уже написана ясным русским языком, оставь её как есть. Не меняй порядок чисел даже ради стилистики. Сохрани обороты «было» и «вместо» рядом с тем же числом. Отделяй перенос прежних серверных изменений в клиент от новых изменений.' : undefined
  return pair({ ai, kind: 'patch', material: { title, rules, rows, official, guidance }, reserve,
    validate({ lines }) {
      if (!strings(lines) || lines.length !== rows.length) hold(['Ожидается строк: ' + rows.length])
      const issues = []
      let pos = 0
      const value = group.map(s => {
        const label = lines[pos++]
        const heading = /[а-яё]/iu.test(s.title) ? s.title : checkText(s.title, label)
        const clean = s.lines.map(old => {
          const index = pos++
          try { return checkText(old, lines[index]) } catch {
            issues.push('Строка ' + (index + 1) + ': проверь перевод, исходный порядок чисел, единицы и проценты.')
            return lines[index]
          }
        })
        issues.push(...issuesFor({ source: [s.title, ...s.lines].join('\n'),
          text: [heading, ...clean].join('\n'), kind: 'patch', official }))
        return { ...s, title: heading, lines: clean }
      })
      const cards = checkedCards(formatPatch({ title, link: 'https://foreverchanges.pro/ru/patch-notes' },
        { sections: value, official: [] }, Infinity, false))
      const visible = cards.flatMap(card => card.embeds.map(e =>
        [e.title, e.author?.name, e.description].filter(Boolean).join('\n'))).join('\n\n')
      return { visible, value, issues }
    } })
}

// Keep partial work across timeouts only. A complete delivery uses the patch
// Worker's confirmed receipt and is never re-authored on an unchanged poll.
export async function editPatch({ ai, input, storage, transport, reserve }) {
  const { title, sections, official } = input
  if (!strings([title]) || !Array.isArray(sections) || !sections.length) hold()
  const facts = await reference(official, transport)
  const authority = authorityFor(facts)
  const split = input.split === true
  const groups = batches(reconcile(sections, authority), split)
  const key = 'desk-parts:' + await keyFor([title, sections, official, facts, split])
  const result = sections.map(({ key, title }) => ({ key, title, lines: [] }))
  const now = Date.now()
  if (storage?.list) {
    for (const [k, row] of await storage.list({ prefix: 'desk-parts:', limit: 50 })) {
      if (row.until < now) await storage.delete(k)
    }
  }
  const prior = await storage?.get(key)
  const cache = prior?.until > now ? prior : { parts: [], until: now + 86400000 }
  let calls = 0
  for (const [i, group] of groups.entries()) {
    if (!cache.parts[i]) {
      if (!reserve && calls >= 2) throw Object.assign(Error('Continuing next cycle'), { code: 'PROGRESS' })
      const part = await patchGroup(ai, title, group, facts, reserve, input.retry)
      cache.parts.push(part)
      calls++
      if (groups.length > 1 && bytes(cache).length < 120000) await storage?.put(key, cache)
    }
    for (const part of cache.parts[i]) {
      const out = result[part.index]
      if (out.lines.length && out.title !== part.title) hold()
      out.title = part.title
      out.lines.push(...part.lines)
    }
  }
  if (groups.length > 1) await storage?.delete(key)
  return { sections: result, authority }
}
