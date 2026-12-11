import assert from 'node:assert/strict'
import test from 'node:test'
import { balanceEvidence } from './balance.mjs'
import { translateArticle } from './worker.mjs'

const raidTuning = [
  'Barrow Deeps',
  'All enemies’ melee damage reduced by 25%.',
  'Power Overwhelming damage reduced by 20% per stack.',
  'Hyjal Summit',
  'All enemies’ melee damage reduced by 25%.',
  'Snow Giant Frostbolt Volley now impacts 10 targets (was 15) and damage increased by 20%.',
  'Snow Giant Frostbolt Volley casts less frequently.',
  'Boiling Scream initial damage reduced by 10% and periodic damage reduced by 20%.',
].join('\n')

test('real raid tuning clauses override reversed directions and swapped target counts or metrics', async () => {
  const result = await translateArticle({ run: async () => ({ response: [
    'Изменения рейдов в WoW Forever',
    'В двух рейдах изменили атаки противников.',
    '- Атаки ближнего боя в обоих рейдах усилены на 25%.',
    '- Урон Frostbolt Volley снижен на 20% и теперь поражает 15 целей вместо 10.',
    '- Power Overwhelming: урон снижен на 20%.',
    '- Boiling Scream: периодический урон снижен на 10%, начальный на 20%.',
  ].join('\n') }) }, { title: 'Massive WoW: Forever Raid Nerfs', body: raidTuning })

  assert.deepEqual(result.highlights, [
    'В Barrow Deeps и Hyjal Summit урон всех противников в ближнем бою снижен на 25%.',
    'Frostbolt Volley снежных великанов: целей теперь 10 (было 15), урон повышен на 20%. Способность применяется реже.',
    'Power Overwhelming: урон снижен на 20% за стак.',
    'Boiling Scream: начальный урон снижен на 10%, периодический — снижен на 20%.',
  ])
})

test('checks direction, magnitude, entity and condition against the same source clause', () => {
  const evidence = balanceEvidence(
    'Frost Breath damage reduced by 10%.\nPoison Spray damage increased by 10%.\nDeep Wounds periodic damage reduced by 25% per stack.',
  )
  assert.equal(evidence.supports('Урон Frost Breath снижен на 10%.'), true)
  assert.equal(evidence.supports('Урон Poison Spray повышен на 10%.'), true)
  assert.equal(evidence.supports('Периодический урон Deep Wounds снижен на 25% за стак.'), true)
  for (const bad of [
    'Урон Frost Breath повышен на 10%.', 'Урон Poison Spray снижен на 10%.',
    'Урон Frost Breath +10%.', 'Урон Poison Spray теперь составляет 10%.',
    'Урон Frost Breath снижен до 10%.', 'Урон Frost Breath не снижен на 10%.',
    'Урон Frost Breath снижен на 25%.', 'Периодический урон Deep Wounds снижен на 25%.',
    'Урон Deep Wounds снижен на 25% за стак.',
  ]) assert.equal(evidence.supports(bad), false, bad)
})

test('a spell alone identifies a unique source owner but cannot resolve a shared spell', () => {
  const firstOwner = 'Deepfrost Webspinner’s Poison Spray damage reduced by 12%.'
  const translated = 'Урон Poison Spray снижен на 12%.'
  assert.equal(balanceEvidence(firstOwner).supports(translated), true)
  const shared = balanceEvidence(firstOwner + '\nAnother Caster’s Poison Spray damage increased by 12%.')
  assert.equal(shared.supports(translated), false)
  assert.equal(shared.supports('Урон Deepfrost Webspinner Poison Spray снижен на 12%.'), true)
  assert.equal(shared.supports('Урон Another Caster Poison Spray снижен на 12%.'), false)
})

test('raid-wide summary needs matching evidence under both raid headings', () => {
  const unequal = raidTuning.replace('Hyjal Summit\nAll enemies’ melee damage reduced by 25%.',
    'Hyjal Summit\nAll enemies’ melee damage reduced by 15%.')
  const evidence = balanceEvidence(unequal)
  assert.ok(!evidence.facts.some(({ text }) => text.includes('В Barrow Deeps и Hyjal Summit')))
  assert.equal(evidence.supports('Урон в ближнем бою в обоих рейдах снижен на 25%.'), false)
  assert.equal(evidence.supports('Урон в ближнем бою в Hyjal Summit снижен на 25%.'), false)
  assert.equal(evidence.supports('Урон в ближнем бою в Hyjal Summit снижен на 15%.'), true)
  assert.equal(evidence.supports('Урон Frost Breath в ближнем бою в Hyjal Summit снижен на 15%.'), false)
  assert.equal(evidence.supports('Урон «Рассечения» в ближнем бою снижен на 15%.'), false)
})

test('a matching ability and amount cannot justify a qualifier or an unparsed change', () => {
  const parsed = balanceEvidence('Arcane Shot damage reduced by 30%.')
  assert.equal(parsed.supports('Урон «Чародейского выстрела» снижен на 30%.'), true)
  assert.equal(parsed.supports('Урон «Чародейского выстрела» снижен на 30% только против нежити.'), false)
  assert.equal(parsed.supports('Урон «Чародейского выстрела» снижен на 30% против нежити.'), false)
  assert.equal(parsed.supports('Урон «Чародейского выстрела» снижен на 30% в PvP.'), false)
  const unparsed = balanceEvidence('The team lowered the damage from Arcane Shot by 30%.')
  assert.equal(unparsed.known, true)
  assert.equal(unparsed.supports('Урон «Чародейского выстрела» повысили на 30%.'), false)
  assert.equal(unparsed.supports('Настроили урон «Чародейского выстрела».'), true)
  const conditional = balanceEvidence('Arcane Shot damage reduced by 30% while a pet is active.')
  assert.equal(conditional.supports('Урон «Чародейского выстрела» упал на 30%.'), false)
  assert.equal(conditional.supports('Урон «Чародейского выстрела» стал на 30% ниже.'), false)
})

test('preserves a supported before and after independently of English endpoint order', () => {
  for (const body of [
    'Righteous Fury bonus threat increases to 80% from 33%.',
    'Righteous Fury bonus threat increases from 33% to 80%.',
  ]) {
    const evidence = balanceEvidence(body)
    assert.equal(evidence.supports('Бонус к угрозе от «Праведного гнева» вырастет с 33% до 80%.'), true)
    assert.equal(evidence.supports('Бонус к угрозе от «Праведного гнева» с 33% до 80%.'), true)
    assert.equal(evidence.supports('Бонус к угрозе от «Праведного гнева» упадёт с 33% до 80%.'), false)
    assert.equal(evidence.supports('Бонус к угрозе от «Праведного гнева» упал с 80% до 33%.'), false)
    assert.equal(evidence.supports('Бонус к угрозе от «Праведного гнева» вырастет на 80%.'), false)
  }
})

test('a discarded tuning number still leaves verified qualitative and ordinary percentage details', async () => {
  const body = 'Frost Breath damage reduced by 10%.\nVisitors earn 20% more reputation during the event.'
  const ai = output => ({ run: async () => ({ response: output }) })
  const title = 'Raid Adjustments'
  const result = await translateArticle(ai([
    'Правки подземелий и события',
    'Урон Frost Breath повышен на 10%.',
    '- Урон Frost Breath повышен на 10%; за событие дают на 20% больше репутации.',
  ].join('\n')), { title, body })
  assert.equal(result.description, 'за событие дают на 20% больше репутации.')
  const fallback = await translateArticle(ai([
    'Урон Frost Breath повышен на 10%.',
    'Урон Frost Breath повышен на 10%.',
  ].join('\n')), { title, body })
  assert.equal(fallback.title, 'Изменения баланса WoW Forever')
  assert.match(fallback.description, /условия изменений приведены в оригинале/)
})

test('rejects reversed colloquial damage, compound targets, mixed metrics and negative qualifiers', () => {
  const evidence = balanceEvidence('Frost Breath damage reduced by 10%.\nPoison Spray damage increased by 10%.')
  for (const bad of [
    'Урон Frost Breath поднялся на 10%.', 'Урон Frost Breath вырос на 10 процентов.',
    'Урон Frost Breath и Poison Spray снижен на 10%.', 'Урон и здоровье Frost Breath снижены на 10%.',
    'Урон Frost Breath не был снижен на 10%.', 'Урон Frost Breath снижен на 10% в ПвП.',
    'Урон Frost Breath увеличился на 10 %.', 'Урон Frost Breath стал на 10% мощнее.',
    'Урон Frost Breath и Poison Spray не изменился на 10%.',
  ]) assert.equal(evidence.supports(bad), false, bad)
  assert.equal(evidence.supports('Урон Frost Breath снижен на 10 процентов.'), true)
})
