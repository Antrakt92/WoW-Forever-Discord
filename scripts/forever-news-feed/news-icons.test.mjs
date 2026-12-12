import test from 'node:test'
import assert from 'node:assert/strict'
import { newsCard, newsTextures, withNewsEmojis } from './discord.mjs'
import { identifiedNewsAbilities } from '../forever-spell-icons/news-match.mjs'

const now = Date.parse('2026-01-03T00:00:00Z')

test('class and ability badges survive spec labels, Russian cases and title case in a digest', () => {
  const aliases = [
    { name: 'Быстрина', en: 'Riptide', classSlug: 'shaman', texture: 'spell_nature_riptide' },
    { name: 'Пробивающий удар', en: 'Spearing Strike', classSlug: 'warrior', texture: 'inv_spear_01' },
    { name: 'Смертельный удар', en: 'Mortal Strike', classSlug: 'warrior', texture: 'ability_warrior_savageblow' },
  ]
  const draft = { id: '2', date: now, title: 'Баффы для хилов и воинов',
    description: 'Рестор-Шаман: время перезарядки Быстрины сократят до 8 секунд.',
    highlights: ['Воин. Удар Смертельный Удар теперь наносит 150% урона от оружия, а Пробивающий Удар даёт 15 ярости.',
      'Холи-паладин. Расход маны снижен.', 'Холи-жрец. Лечение увеличено.'],
    abilities: aliases }
  const card = newsCard(draft)
  const textures = newsTextures(card, aliases)
  assert.deepEqual(textures, ['classicon_shaman','classicon_warrior','classicon_paladin','classicon_priest',
    ...aliases.map(a => a.texture)])
  const emoji = tex => '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:12345678901234567' + textures.indexOf(tex) + '>'
  const result = withNewsEmojis(card, aliases, new Map(textures.map(t => [t, emoji(t)])))
  const text = result.embeds[0].description
  assert.ok(text.includes(emoji('spell_nature_riptide') + '\u00a0«Быстрины»'))
  assert.ok(text.includes(emoji('inv_spear_01') + '\u00a0«Пробивающий удар»'))
  assert.equal((text.match(/<:wow_/g) ?? []).length, 7)
  const unrelated = newsCard({ ...draft, description: 'Вождь Быстрины Холи-паладин: объект.', highlights: [] })
  assert.deepEqual(newsTextures(unrelated, aliases), [])
  assert.deepEqual(newsTextures(newsCard({ ...draft, abilities: [], highlights: [] })), ['classicon_shaman'])
})

test('passive talents require their own class and never replace a spellbook entry', () => {
  const section = 'Shaman\nTidal Focus mana reduction increased.\nPurification now also reduces cast time.'
  const passives = identifiedNewsAbilities(section, [])
  assert.deepEqual(passives.map(s => [s.ru, s.texture]).sort(), [
    ['Приливная концентрация', 'spell_frost_manarecharge'], ['Чистота', 'spell_frost_wizardmark'],
  ])
  assert.deepEqual(identifiedNewsAbilities(section.replace('Shaman', 'Hunter'), []), [])
  assert.deepEqual(identifiedNewsAbilities('Dungeons\nEnrage now deals more damage.', []), [])
  const active = { en: 'Tidal Focus', classSlug: 'shaman', ru: 'Другой эффект', texture: 'real' }
  assert.deepEqual(identifiedNewsAbilities('Shaman\nTidal Focus mana reduction increased.', [active]), [active])
})
