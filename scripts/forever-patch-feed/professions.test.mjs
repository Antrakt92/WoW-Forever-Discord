import assert from 'node:assert/strict'
import test from 'node:test'
import { formatPatch, NOTES, SITE } from './format.mjs'
import { recipeBlock, splitProfessions } from './professions.mjs'
import { itemIcons } from '../forever-spell-icons/item-icons.mjs'

const profession = { key: 'professions', title: 'Профессии' }
const recipe = '«Настой титанов» теперь требует 20 шт. «Кровь Грома» (было 30) и 6 шт. «Масло каменного угря» (было 10).'
const plain = text => text

test('only consecutive labels share a heading, unknown context and original source remain intact', () => {
  const section = { ...profession, lines: ['Алхимия: А.', 'Алхимия: Б.', 'Общее правило.', 'Алхимия: В.', 'Выкройка: Г.'] }
  const groups = splitProfessions(section)
  assert.deepEqual(groups.map(s => [s.title, s.lines]), [
    ['Алхимия', ['А.', 'Б.']], ['Профессии', ['Общее правило.']], ['Алхимия', ['В.']], ['Профессии', ['Выкройка: Г.']],
  ])
  assert.equal(section.lines[0], 'Алхимия: А.')
  assert.equal(splitProfessions({ ...section, key: 'quests' })[0].lines[0], 'Алхимия: А.')
})

test('recipe counts retain direction and percentages, replacements carry no invented amount or reagent icons', () => {
  assert.equal(recipeBlock(recipe, text => 'icon ' + text, plain),
    '**icon Настой титанов**\n• Кровь Грома — 30 → **20** (−33,33%)\n• Масло каменного угря — 10 → **6** (−40%)')
  assert.equal(recipeBlock('«Зелье» теперь требует 2 шт. «Трава» (было 0) и «Хрустальную колбу» (было: «Укрепленная колба»).', plain, plain),
    '**Зелье**\n• Трава — 0 → **2**\n• Укрепленная колба → **Хрустальная колба**')
  assert.equal(recipeBlock(recipe + ' Только на этой неделе.', plain, plain), undefined)
  assert.equal(recipeBlock(recipe.replace('6 шт.', 'до 6 шт.'), plain, plain), undefined)
})

test('long recipe lists split between products and leave the developer note separate from enchanting', () => {
  const entry = { title: 'Хотфикс, 11 декабря 2026 г.', link: SITE + NOTES + '#hotfix-2026-12-11' }
  const lines = [...Array(26).fill('Алхимия: ' + recipe), 'Наложение чар: распыление изменилось.', 'Blizzard: «Комментарий».']
  const embeds = formatPatch(entry, { official: [], sections: [{ ...profession, lines }] }, 6000, true, new Map()).flatMap(m => m.embeds)
  const chunks = embeds.filter(e => e.author?.name === 'Алхимия')
  assert.ok(chunks.length > 1)
  assert.equal(chunks.reduce((count, part) => count + part.description.split('**Настой титанов**').length - 1, 0), 26)
  for (const { description } of chunks) {
    assert.ok(description.startsWith('**Настой титанов**'))
    assert.ok(description.endsWith('(−40%)'))
    assert.ok(!description.includes('Алхимия:'))
  }
  assert.equal(embeds.at(-2).author?.name, 'Наложение чар')
  assert.equal(embeds.at(-1).description, '**Комментарий Blizzard**\n> «Комментарий».')
})

test('profession art is independent of the product emoji and remains when provisioning is unavailable', () => {
  const entry = { title: 'Хотфикс, 11 декабря 2026 г.', link: SITE + NOTES + '#hotfix-2026-12-11' }
  const article = { official: [], sections: [{ ...profession, lines: ['Алхимия: ' + recipe] }] }
  const code = '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:123456789012345678>'
  const icons = new Map([[itemIcons['Настой титанов'], code]])
  for (const emojis of [undefined, new Map(), icons]) {
    const [message] = formatPatch(entry, article, Infinity, true, emojis)
    const product = message.embeds[1]
    assert.equal(product.author.name, 'Алхимия')
    assert.match(product.author.icon_url, /\/trade_alchemy\.jpg$/)
    assert.equal(product.description.split('\n')[0], '**' + (emojis === icons ? code + '\u00a0' : '') + 'Настой титанов**')
  }
})
