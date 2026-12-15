import assert from 'node:assert/strict'
import test from 'node:test'
import { issuesFor } from './evidence.mjs'

const check = (source, text, kind = 'news', abilities) => issuesFor({ source, text, kind, abilities })
test('ordinary dates, decimal separators, times and discord metadata survive localization', () => {
  const source = 'On December 15, 2026 at 3:15 PM, gain 1,000 or 1.5% for 12 seconds.'
  const text = '<:wow_mage:123456789012345678> 15 декабря 2026 в 15:15 — **1 000** или 1,5% на 12 сек. [Источник](https://wowhead.com/news/384248)'
  assert.deepEqual(check(source, text), [])
  assert.ok(check(source, text.replace('1,5%', '12%')).length)
  assert.ok(check(source, text.replace('1,5%', '2,5%')).length)
  assert.deepEqual(check('Increase by 0.125%', 'Бонус к урону — 0,125%.'), [])
  assert.ok(check('Increase by 125%', 'Бонус к урону — 0,125%.').length)
})

test('a range in a summary can cite endpoints of a per-rank percentage list', () => {
  const source = 'Tidal Focus mana reduction to healing spells is now 2/4/6/8/10% (was 1/2/3/4/5%).'
  assert.deepEqual(check(source, '«Приливная концентрация» экономит 2–10% маны.'), [])
  assert.ok(check(source, '«Приливная концентрация» экономит 2–9% маны.').length)
})

test('only mathematically correct Discord comparison labels are exempt', () => {
  const discount = 'Soul Warding: The Mana discount to Power Word: Shield from this talent has been increased to 60% (was 15%).'
  const claim = 'Скидка на ману выросла 15% → **60%** (+45 п. п.).'
  assert.deepEqual(check(discount, claim), [])
  assert.ok(check(discount, claim.replace('45 п. п.', '300%')).length)
  assert.ok(check(discount, claim.replace('+45', '−45')).length)
  assert.deepEqual(check('Поглощение выросло с 493 до 591.', '493 → 591 ед. (+19,88%)'), [])
  assert.ok(check('Поглощение выросло с 493 до 591.', '493 → 591 ед. (+20%)').length)
  assert.deepEqual(check('Время восстановления сократили с 12 до 8 сек.', '12 → 8 сек. (−33,33%)'), [])
})

test('official corrections override preliminary damage estimates without importing unrelated class requirements', () => {
  const source = 'Stalagmite Upheaval damage reduced by 20%'
  const official = 'Classes\nPriest\nDungeons and Raids\nStalagmite Upheaval’s single target damage reduced by 10%.'
  const text = 'Урон «Сталагмитового сдвига» снизили на 10% по одной цели.'
  assert.deepEqual(issuesFor({ source, text, official, kind: 'news' }), [])
  assert.ok(issuesFor({ source, text: text.replace('10%', '20%'), official, kind: 'news' }).length)
  const estimate = 'Хладовой: урон от «Сталагмитового сдвига» снижен на 17–20%.'
  assert.ok(issuesFor({ source: estimate, text: estimate, official, kind: 'patch' }).length)
})

test('patch rewrite must retain numeric facts and bind changes to the right rank and name', () => {
  const s = '«Щит маны» — с 120 до 144.\n«Ледяная преграда» — с 493 до 591.'
  assert.deepEqual(check(s, '«Щит маны» 120 → 144\n«Ледяная преграда» 493 → 591', 'patch'), [])
  assert.ok(check(s, '«Щит маны» 493 → 591\n«Ледяная преграда» 120 → 144', 'patch').length)
  assert.ok(check(s, '«Щит маны» 120 → 144', 'patch').length)
  assert.ok(check('Ранг 1 — 493 → 591\nРанг 2 — 617 → 740', 'Ранг 1 — 617 → 740\nРанг 2 — 493 → 591', 'patch').length)
  assert.ok(check(s, '«Щит маны» 144 → 120\n«Ледяная преграда» 493 → 591', 'patch').length)
})

test('checks official hotfix scope and percentages beyond global number matching', () => {
  const source = 'Classes\nPriest\nSoul Warding: The Mana discount to Power Word: Shield from this talent has been increased to 60% (was 15%).\nShaman\nDungeons and Raids\nAll non-encounter enemies’ health reduced by 15%.\nStalagmite Upheaval’s single target damage reduced by 10%.\nStalagmite Upheaval’s AOE target damage reduced by 10%.'
  const ok = 'У обычных противников на 15% меньше здоровья.\nЖрец. Скидка на ману для «Слова силы: Щит» выросла с 15% до 60%.\nШаман. Изменили лечение.\nУрон «Сталагмитового сдвига» снизили на 10% по одной цели и по площади.'
  assert.deepEqual(check(source, ok), [])
  for (const bad of [ok.replace('Шаман', 'Охотник'), ok.replace('обычных противников', 'боссов'),
    ok.replace('15% до 60%', '60% до 15%'), ok.replace('на 10%', 'на 15%'), ok.replace('снизили', 'повысили'),
    ok.replace('меньше', 'больше')]) {
    assert.ok(check(source, bad).length, bad)
  }
})

test('the spellbook anchors a Russian spell to its owner', () => {
  const abilities = [{ en: 'Riptide', name: 'Быстрина', classSlug: 'shaman' }]
  const source = 'Shaman\nRiptide cooldown reduced to 8 seconds (was 12).'
  assert.deepEqual(check(source, 'Шаман. «Быстрина» 12 → 8 сек.', 'news', abilities), [])
  assert.ok(check(source, 'Жрец. «Быстрина» 12 → 8 сек.', 'news', abilities).length)
  assert.ok(check(source, '**Жрец**\n• «Быстрина» 12 → 8 сек.', 'news', abilities).length)
  assert.ok(check(source, '**Шаман**\n• «Быстрина» 8 → 12 сек.', 'news', abilities).length)
})
