import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abilityLine, classTextures, findNamedAbilities, withClassIcons } from './ability-line.mjs'
import { identifiedNewsAbilities } from './news-match.mjs'

const icon = '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:223456789012345678>'
const emojis = new Map([['fire', icon]])
const short = { name: 'Огонь', texture: 'fire' }
const long = { name: 'Священный Огонь', texture: 'holy' }

test('all nine Forever classes get the correct icon only on a class label', () => {
  const classes = { Друид: 'druid', Охотник: 'hunter', Маг: 'mage', Паладин: 'paladin',
    Жрец: 'priest', Разбойник: 'rogue', Шаман: 'shaman', Чернокнижник: 'warlock', Воин: 'warrior' }
  for (const [name, slug] of Object.entries(classes)) {
    const texture = 'classicon_' + slug
    const available = new Map([[texture, icon]])
    const heading = '**' + name + '**'
    assert.deepEqual(classTextures([heading, '• ' + name + '. Правка.', name + ': Другое.'].join('\n')), [texture])
    assert.equal(withClassIcons(heading, available), icon + '\u00a0' + heading)
    assert.equal(withClassIcons('• ' + name + ': Текст.', available), '• ' + icon + '\u00a0' + name + ': Текст.')
    assert.equal(withClassIcons(heading, new Map()), heading)
    assert.equal(withClassIcons(heading, new Map([[texture, '@everyone']])), heading)
    assert.equal(withClassIcons(withClassIcons(heading, available), available), icon + '\u00a0' + heading)
  }
  assert.deepEqual(classTextures(), [])
  assert.deepEqual(classTextures(null), [])
  assert.deepEqual(classTextures('Магистр: текст\nЛорд Маг.\nМаг победил босса.\nМаг:ия\nВоин Скверны\n**Лёд**'), [])
})

test('a class label and a quoted ability can receive different icons without breaking bold markup', () => {
  const badge = '<:wow_bbbbbbbbbbbbbbbbbbbbbbbb:223456789012345679>'
  const available = new Map([['classicon_mage', badge], ['spell_ice_lament', icon]])
  const spell = { name: 'Ледяная преграда', texture: 'spell_ice_lament' }
  const text = '• Маг. «Ледяная преграда» — **+10–20%**'
  assert.equal(withClassIcons(abilityLine(text, [spell], available, s => s), available),
    '• ' + badge + '\u00a0Маг. ' + icon + '\u00a0«Ледяная преграда» — **+10–20%**')
})

test('a missing emoji cannot disambiguate a name or expose a shorter spell inside it', () => {
  const ambiguous = [short, { ...short, texture: 'other' }]
  assert.equal(abilityLine('Огонь', ambiguous, emojis, text => text), 'Огонь')
  assert.equal(abilityLine('Священный Огонь', [short, long], emojis, text => text), 'Священный Огонь')
  assert.deepEqual(findNamedAbilities('Священный Огонь', [short, long]), [long])
  assert.equal(abilityLine('Огонь и Огонь', [short], emojis, text => text), icon + '\u00a0Огонь и Огонь')
})

test('the source selects only full ability names and excludes matching NPC text after class sections', () => {
  const shot = { en: 'Shot', classSlug: 'hunter' }
  const aimed = { en: 'Aimed Shot', classSlug: 'hunter' }
  assert.deepEqual(identifiedNewsAbilities('Hunter\nChanged Aimed Shot.', [shot, aimed]), [aimed])
  assert.deepEqual(identifiedNewsAbilities('Hunter\nBuffed Aimed Shot.\nNPCs & Bosses\nNerfed Shot.', [shot, aimed]), [aimed])
})

test('only an exact quoted inflection of a known canonical spell resolves, keeping grammar intact', () => {
  const death = { name: 'Слово Тьмы: Смерть', texture: 'fire' }
  const text = 'Сокращено время восстановления «Слова Тьмы: Смерть».'
  assert.deepEqual(findNamedAbilities(text, [death]), [death])
  assert.equal(abilityLine(text, [death], emojis, s => s), text.replace('«', icon + '\u00a0«'))
  assert.equal(abilityLine(text + ' «Слово Тьмы: Смерть»', [death], emojis, s => s).split(icon).length, 2)
  assert.deepEqual(findNamedAbilities(text, [death, { ...death, texture: 'conflict' }]), [])
  assert.deepEqual(findNamedAbilities(text.replace(/[«»]/g, ''), [death]), [])
  assert.deepEqual(findNamedAbilities(text.replace('Смерть', 'Боль'), [death]), [])
})

test('a linked shorter name cannot borrow a longer quoted ability with a different identity', () => {
  const judgement = { name: 'Правосудие', texture: 'fire' }
  const text = '«Правосудие повиновения» больше не сбрасывается.'
  assert.equal(abilityLine(text, [judgement], emojis, s => s), text)
  assert.deepEqual(findNamedAbilities(text, [judgement]), [])
  assert.deepEqual(findNamedAbilities('«Правосудие» и «Правосудие повиновения»', [judgement]), [judgement])
})

test('a different ability, talent or effect sharing the same Russian label does not get the spell icon', () => {
  for (const [name, text] of [
    ['Правосудие', 'Правосудие повиновения снова считается атакой ближнего боя.'],
    ['Правосудие', 'Правосудие ярости наносит меньше урона.'],
    ['Воскрешение', 'Воскрешение камнем души теперь должно быть доступно.'],
    ['Гнев', 'Данные игры · Сила зверя: Гнев: Сохраняет энергию.'],
    ['Гнев', 'Данные игры · Сила зверя: «Гнев»: Сохраняет энергию.'],
    ['Растерзать', 'Растерзать противника теперь в третьем ряду.'],
  ]) {
    const spell = { name, texture: 'fire' }
    assert.deepEqual(findNamedAbilities(text, [spell]), [])
    assert.equal(abilityLine(text, [spell], emojis, s => s), text)
    assert.deepEqual(findNamedAbilities('Данные игры · Баланс: ' + name + ': Урон.', [spell]), [spell])
  }
})
