import assert from 'node:assert/strict'
import test from 'node:test'
import { comparisonLine, comparisonTags, spellRanks } from './comparisons.mjs'

const render = (text, key = 'mage') => comparisonLine(text, value => value, key)
test('mana discounts compare percentage points, not relative discounts', () => {
  const line = render('Скидка «Оберега души» на ману для «Слова силы: Щит» увеличена до 60% (было 15%).')
  assert.ok(line.includes('15% → **60%** (+45 п. п.)'))
  assert.doesNotMatch(line, /300%/)
})
test('the rendered shaman cooldown and priest mana reduction use the right interpretation', () => {
  const discount = render('«Оберег души» снижает расход маны на «Слово силы: Щит» на 60% вместо 15%.', 'priest')
  assert.ok(discount.includes('15% → **60%** (+45 п. п.)'))
  const line = render('Исцеление. «Быстрина» восстанавливается за 8 сек. вместо 12.', 'shaman')
  assert.match(line, /🟢 12 →/)
})
const ranks = 'Данные игры · Лед: Ледяная преграда: Поглощает больше урона на рангах 1–3: ' +
  '591 ед. вместо 493 на 1-м ранге, 740 вместо 617 на 2-м и 838 вместо 762 на 3-м. ' +
  '4-й ранг по-прежнему поглощает 901 ед., а бонус к урону от магии льда по-прежнему 15%, плюс 5%, пока держится щит.'

test('rank cards show the relative gain from the original amount, retaining the unchanged rank and conditions', () => {
  const output = render(ranks)
  assert.ok(output.includes('🟢 Ранг 1 — 493 → **591** ед. (+19,88%)'))
  assert.ok(output.includes('🟢 Ранг 2 — 617 → **740** ед. (+19,94%)'))
  assert.ok(output.includes('🟢 Ранг 3 — 762 → **838** ед. (+9,97%)'))
  assert.ok(output.endsWith(ranks.slice(ranks.indexOf('4-й ранг'))))
  assert.deepEqual(comparisonTags([ranks]), ['buff'])
})

test('compact spell blocks keep conditions and distinguish game data from published notes', () => {
  const ability = { name: 'Ледяная преграда' }
  const card = (line, abilities = [ability]) => spellRanks(line, 'mage', abilities, x => x, false)
  assert.match(card(ranks), /Ледяная преграда\*\* · Лед · Данные игры\nПоглощение урона/u)
  assert.match(card(ranks), /Ранг 4 — 901 без изменений\nБонус к урону от магии льда по-прежнему 15%, плюс 5%, пока держится щит\./u)
  assert.equal(card(ranks, [ability, ability]), undefined)
  assert.equal(card(ranks, [{ name: 'преграда' }]), undefined)
  assert.equal(card(ranks.replace('740 вместо 617', '600 вместо 617')), undefined)
  assert.equal(card(ranks.replace('ед.', 'сек.')), undefined)
  assert.equal(card(ranks.replace('больше', 'меньше')), undefined)
  assert.match(card(ranks.replace('4-й', '3-й')), /3-й ранг по-прежнему/u)
})

test('sparse ranks use explicit ordinal numbers and rates without filling in the missing ranks', () => {
  const output = render('Похищает больше здоровья на рангах 1–5: 12 ед. в секунду вместо 10 на 1-м ранге и 43 вместо 39 на 5-м.')
  assert.ok(output.includes('Ранг 1 — 10 → **12** ед. в секунду (+20%)'))
  assert.ok(output.includes('Ранг 5 — 39 → **43** ед. в секунду (+10,26%)'))
  assert.doesNotMatch(output, /Ранг [234]/)
})

test('relative percentages preserve percentage units, comma decimals, and inverse cooldown semantics', () => {
  const up = 'Время восстановления «Заклинания» сокращено до 2 минут (было 3 минуты).'
  const down = 'Урон уменьшен с 10% до 7,5%.'
  assert.ok(render(up).includes('🟢'))
  assert.ok(render(up).includes('3 → **2** мин. (−33,33%)'))
  assert.ok(render(down).includes('🔴'))
  assert.ok(render(down).includes('10% → **7,5%** (−25%)'))
  assert.deepEqual(comparisonTags([up, down, up], 'mage'), ['buff', 'nerf'])
  assert.deepEqual(comparisonTags(['Время восстановления теперь 45 сек. (было 30 сек.).']), ['nerf'])
  assert.ok(render('Урон теперь 1,005 (было 0,8).').includes('(+25,63%)'))
  assert.ok(render('Урон теперь 5 (было 0).').includes('0 → **5**'))
  assert.doesNotMatch(render('Урон теперь 5 (было 0).'), /%|Infinity|NaN/)
})

test('unrelated units, ambiguous lists, and narrative claims remain intact', () => {
  for (const text of [
    'Урон снижен на 17% вместо 20%.', 'Время восстановления теперь 1 час вместо 5 мин.',
    'Время восстановления теперь 1 ч. (было 30 мин.).', 'Золото: 5 серебра (было 2 золота 50 серебра).',
    'Стоимость теперь 90% (было 50 ед.).', 'Урон 1/2/3 (было 5/10).', 'Урон 10–20 (было 15).',
    'Урон от яда снижен на 10%.', 'Версия 1.60.1.777 (было 4).', 'Урон теперь −15 (было 5).',
    'Урон 1 200 (было 900).', 'Стоимость −5 вместо 10.', ranks.replace('на 2-м', 'на 1-м'),
    ranks.replace('на 2-м', 'на 6-м'), ranks.replace('740 вместо 617', '740 вместо неизвестного значения'),
  ]) {
    assert.equal(render(text), text, text)
    assert.deepEqual(comparisonTags([text]), [])
  }
  assert.deepEqual(comparisonTags(['Урон Ониксии теперь 180 (было 3500).'], 'raids'), [])
  assert.deepEqual(comparisonTags(['Угроза теперь имеет множитель 1,2 (было 1,75).']), [])
})

test('rank lists are compared pairwise, never the last new amount with the first old one', () => {
  const slash = render('Урон увеличен до 2/4/6% (было 1/2/3%).')
  assert.ok(slash.includes('1% → **2%** (+100%)'))
  assert.ok(slash.includes('3% → **6%** (+100%)'))
  const sequence = render('Урон по рангам на 5, 10 и 15% вместо 3, 7 и 10%, как в Classic.')
  assert.ok(sequence.includes('Ранг 1 — 3% → **5%** (+66,67%)'))
  assert.ok(sequence.includes('Ранг 3 — 10% → **15%** (+50%)'))
  assert.ok(sequence.includes('как в Classic.'))
  for (const ambiguous of [
    'Урон по рангам на 5, 10 и 15% вместо 3 и 7%.',
    'Наносит по рангам 15, 35 и 70 ед. урона в течение 15 сек. вместо 10, 30 и 60.',
    'Урон 10, 15 и 30 вместо 5, 10 и 15.',
    'Урон 10, 15 и 30 вместо 5.',
    'Вероятность 50% вместо 10, 20 и 30%.',
  ]) assert.equal(render(ambiguous), ambiguous)
})

test('independent damage and cooldown clauses retain their own units and direction', () => {
  const change = 'Удар бури наносит 100% урона оружия (было 150%), а время восстановления 8 сек. (было 6 сек.).'
  const output = render(change)
  assert.ok(output.includes('🔴 150% → **100%** (−33,33%) урона оружия'))
  assert.ok(output.includes('🔴 6 → **8** сек. (+33,33%)'))
  assert.deepEqual(comparisonTags([change], 'shaman'), ['nerf'])
  assert.deepEqual(comparisonTags([change.replace('8 сек.', '3 сек.')], 'shaman'), ['nerf', 'buff'])
  assert.deepEqual(comparisonTags(['Снижает урон на 50% (было 75%).'], 'mage'), [])
  assert.ok(render('Урон теперь 99999 (было 100000).').includes('снижение менее 0,01%'))
})

test('a rising penalty or incoming damage is not a class buff', () => {
  for (const line of [
    'Штраф к урону с 10% до 20%.', 'Урон от огня, который вы получаете, с 5 до 10.',
    'Полученный урон увеличен с 10 до 15.', 'Снижение урона увеличено с 10% до 20%.',
    'Урон, который получает маг, увеличен с 10 до 20.',
  ]) {
    assert.deepEqual(comparisonTags([line], 'mage'), [], line)
    assert.match(render(line), /→/)
    assert.doesNotMatch(render(line), /🟢|🔴/)
  }
})

test('sparse ranked changes distinguish unavailable data from an unchanged value', () => {
  const line = ranks.replace('1–3', '1–9').replace('на 2-м', 'на 4-м').replace('на 3-м', 'на 7-м').replace('4-й ранг', '10-й ранг')
  const compact = text => spellRanks(text, 'mage', [{ name: 'Ледяная преграда' }], x => x, true)
  for (const show of [render, compact]) {
    const text = show(line)
    assert.ok(text.includes('Нет сравнения для рангов 2, 3, 5, 6, 8 и 9.'))
    assert.equal(text.match(/Нет сравнения/gu).length, 1)
    assert.ok(show(ranks.replace('740 вместо 617 на 2-м и ', '')).includes('Нет сравнения для ранга 2.'))
    assert.doesNotMatch(show(ranks), /Нет сравнения/u)
    assert.doesNotMatch(text, /Ранг [235689]/u)
  }
})

test('alternatives and per-charge caps never collapse into a single ambiguous delta', () => {
  for (const text of [
    'Уровень предмета снижен до 38 или 42 (было 43).',
    'Урон теперь 20% либо 15% (было 17%).',
    'Урон 38 ед. или 42 ед. (было 43 ед.).',
    'Урон повышают на 4% за ранг вместо 2%, до 20% вместо 10%.',
    'Каждый заряд даёт +2% к скорости передвижения (было 1%), до 60% (было 30%).',
  ]) {
    assert.equal(render(text), text)
    assert.deepEqual(comparisonTags([text]), [])
  }
})
