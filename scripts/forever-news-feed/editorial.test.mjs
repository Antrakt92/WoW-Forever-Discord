import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanProse, supportedProse, distinctProse } from './editorial.mjs'

test('cleans mechanical labels without hiding control characters or turning headings into facts', () => {
  assert.equal(cleanProse('  Заголовок: **Эликсиры  действуют дольше**  '), 'Эликсиры действуют дольше')
  assert.equal(cleanProse('• **Для входа нужен амулет.**'), '• Для входа нужен амулет.')
  assert.equal(cleanProse('Маг: «Ледяная преграда» теперь сильнее.'), 'Маг: «Ледяная преграда» теперь сильнее.')
  assert.equal(cleanProse('Рейд\u2028открыт'), 'Рейд\u2028открыт')
})

test('filters broken, boilerplate and machine-translated fragments while preserving game names', () => {
  const source = 'WoW: Forever, Greater Healing Potion and a new dungeon. 新地域'
  for (const bad of [
    'Изменения в WoW: Forever', 'Хотфикс для WoW Forever', 'Почему цифры отличаются?',
    'В рамках очередного обновления разработчики внесли ряд существенных изменений, направленных на улучшение игрового опыта.',
    'Флакон требует траву и Х', 'Для входа в подземелье нужны руны и', 'Во время боя с боссом…',
    'Исправлено в «Подземелье', 'Подземелье (тест', 'Подземелье РџСЂРёРІРµС‚',
    'Открылось подземелье 新地域.', 'Открыт новый дaнж.', 'Новое подземелье �',
    'Могучая Potion Ярости теперь требует траву.', 'Истощение жизни войны усилили.',
    'Вы получите новые штаны из кложи.', 'Прочитайте полную статью на Wowhead.',
  ]) assert.equal(supportedProse(bad, source), false, bad)
  for (const ok of [
    'Для крафта Greater Healing Potion нужно меньше трав.',
    'На PTR тестируют изменения в WoW: Forever.', 'В Barrow Deeps ослабили боссов.',
    'За победу дают «Волю героя» (только в рейде).', 'Для входа в рейд нужен ключ',
    'Blizzard изменила стоимость рецептов.', 'Подробности рейда в Забытом Городе',
  ]) assert.equal(supportedProse(ok, source), true, ok)
})

test('does not invent rank, decimal, time, duration or player numbers', () => {
  const source = 'Rank 3 increased by 6.9%. Open at 04:00 GMT for 10 players. From 30 minutes to 1 hour. Levels 57–60.'
  for (const line of ['Зелье действует 12 минут.', 'Для входа нужно 100 игроков.', 'Откроется в 00:04 GMT.',
    'Урон выше на 9%.', 'Требуется 30 игроков.', 'Ранг 10 стал сильнее.', 'Действует 30 часов.',
    'Нужно 6 бинтов.', 'Нужно ٤ бинта.']) assert.equal(supportedProse(line, source), false, line)
  for (const line of ['Урон вырос на 6,9 процента.', 'Группа из 10 игроков.', 'Действует 1 час вместо 30 минут.',
    'Открытие в 04:00 GMT.', 'Для игроков 57–60-го уровня.', 'Ранг 3 стал сильнее.']) {
    assert.equal(supportedProse(line, source), true, line)
  }
  assert.ok(supportedProse('Время открытия — 21:30.', 'Opens at 9:30 PM.'))
  assert.ok(supportedProse('Рейд на 10 игроков.', 'New 10-player raid'))
  assert.ok(supportedProse('Щит на 1 200 ед.', 'Shield for 1,200 damage.'))
  assert.ok(!supportedProse('Требуется 200 ед.', 'Shield for 1,200 damage.'))
})

test('deduplicates formatting and spelling variants, retaining polarity, rank, time and amount differences', () => {
  assert.deepEqual(distinctProse(['Полёт открыт!', 'Ранг 2 — +10%', 'ранг 2 — +10%.', 'Ранг 2 — −10%',
    'Ранг 3 — +10%', 'Ранг 3 — +11%', 'Закрыто до 12:00.', 'Закрыто до 12:30.', 'Открыто?', 'Открыто.'],
  [undefined, 'Полет открыт.']), ['Ранг 2 — +10%', 'Ранг 2 — −10%', 'Ранг 3 — +10%', 'Ранг 3 — +11%',
    'Закрыто до 12:00.', 'Закрыто до 12:30.', 'Открыто?', 'Открыто.'])
})

test('matches clock conversions, implicit comparison units and common localized grouping without false positives', () => {
  for (const [source, prose] of [
    ['2am Eastern / 11pm Pacific', 'В 02:00 по восточному времени и 23:00 по тихоокеанскому.'],
    ['Lasts 30 minutes (was 20 minutes).', 'Действует 30 минут вместо 20.'],
    ['Lasts 30 minutes (was 20).', 'Действует 30 минут вместо 20.'],
    ['Lasts 30 minutes (was 20 minutes).', 'Длительность выросла с 20 до 30 минут.'],
    ['Duration increased from 20 to 30 minutes.', 'Длительность выросла с 20 до 30 минут.'],
    ['Changed from 30 minutes to an hour.', 'Вместо 30 минут действует 1 час.'],
    ['The secret is out.', 'Раскрыта тайна Dawn Waker'],
    ['Fixed reset.', 'Исправили ошибку со сбросом боя.'],
    ['The raid launches at 60+', 'Рейд для игроков 60+'],
  ]) assert.equal(supportedProse(prose, source), true, prose)
  assert.ok(!supportedProse('Действует 30 минут вместо 20.', 'Lasts 30 minutes for 20 players.'))
})

test('rejects unsupported conclusions and numbers that lost their ability name', () => {
  const text = 'Отставание рестор-шаманов в подкасте не обсуждали.'
  assert.equal(supportedProse(text, 'What about Restoration Shamans?'), false)
  assert.equal(supportedProse(text, 'They did not discuss Restoration Shamans.'), true)
  assert.equal(supportedProse('Одна из способностей наносит 25 урона.', 'Now deals 25 damage.'), false)
  assert.equal(cleanProse('Для игроков 48–53-го уровней.'), 'Для игроков 48–53 уровней.')
  assert.equal(cleanProse('Для игрока 53-го уровня.'), 'Для игрока 53-го уровня.')
})
