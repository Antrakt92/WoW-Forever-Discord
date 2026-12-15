import { newsCard } from './discord.mjs'
import { newsLines } from './layout.mjs'
import { coversHotfix } from './brief.mjs'
import { newsStatus } from '../forever-spell-icons/status.mjs'

export function safeHeadline(title, limit = 240) {
  return typeof title === 'string' && title.length <= limit &&
    (title.match(/[А-Яа-яЁё]/g)?.length ?? 0) >= 6 &&
    !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\uFFFE\uFFFF<>]|https?:|@everyone|@here|\]\(|\x60/iu.test(title)
}

export const repeatedWord = /(?<!\p{L})(\p{Script=Cyrillic}{4,})\s+\1(?!\p{L})/iu

export function safeTranslation(title, limit = 240) {
  return safeHeadline(title, limit) && !repeatedWord.test(title) && !/[\p{Co}\uFFFD]/u.test(title) &&
    !title.match(/\p{L}+/gu)?.some(word => /\p{Script=Cyrillic}/u.test(word) && /\p{Script=Latin}/u.test(word))
}

// Use the same layout as delivery. Do not review a prefix that silently lost bullets.
export function renderStory(item, digest) {
  const { title, description, highlights = [] } = digest ?? {}
  const hold = () => { throw Object.assign(new Error('Invalid rendered news'), { code: 'HOLD' }) }
  if (!safeTranslation(title) || !safeTranslation(description, 300) ||
      !Array.isArray(highlights) || highlights.some(line => !safeTranslation(line, 900))) hold()
  const article = { id: item.id, date: item.date, abilities: item.abilities, status: newsStatus(item),
    title, description, highlights }
  const embed = newsCard(article).embeds[0]
  if (embed.description !== newsLines(article, false).join('\n')) hold()
  const visible = [title, embed.description.replaceAll('**', '').replace(/\\([\\*_~|])/g, '$1')].join('\n')
  if (!coversHotfix(item.body ?? '', visible)) hold()
  return visible
}
