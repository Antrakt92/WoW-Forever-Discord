import { reviewedBrief } from './brief.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { translateArticle } from './worker.mjs'
import { newsCard, newsTextures, withNewsEmojis } from './discord.mjs'
import { abilityLine } from '../forever-spell-icons/ability-line.mjs'

const card = { id: '765432', title: 'Усиления на младших рангах', date: 1797011804000 }
const description = (highlights, options = {}) => newsCard({ ...card, highlights, ...options }).embeds[0].description

test('news groups consecutive recipes with real icon keys and preserves text when art is unavailable', () => {
  const base = newsCard({ ...card, highlights: [
    'Алхимия: «Настой титанов». Кровь Грома — 30 → 20.',
    'Алхимия: «Эликсир фаланги» теперь требует 2 шт. «Солнечник» (было 4).',
    'Blizzard: «Меняем стоимость».',
  ] })
  const textures = newsTextures(base)
  assert.deepEqual(textures, ['trade_alchemy', 'inv_potion_62', 'trade_alchemy_dpotion_a25'])
  const codes = new Map(textures.map((texture,i) => [texture, '<:wow_' + String(i).repeat(24) + ':123456789012345678>']))
  const result = withNewsEmojis(base, [], codes).embeds[0].description
  for (const code of codes.values()) assert.equal(result.split(code).length, 2)
  assert.ok(result.includes('Солнечник — 4 → **2** (−50%)'))
  assert.ok(result.includes('**Комментарий Blizzard**'))
  assert.equal(result.replace(/<:wow_\d+:\d+>\u00a0/g, ''), base.embeds[0].description)
  assert.equal(withNewsEmojis(base, [], new Map()), base)
})

test('class sections keep contiguous abilities together, preserve order and leave exact names available to icons', () => {
  const highlights = [
    'Маг. «Ледяная преграда» — +10–20%.',
    'Маг: «Щит маны» — +8–20%.',
    'Жрец. «Слово силы: Щит» — +6,9–30%.',
    'Максимальные ранги не меняли.',
    'Маг. «Защита от огня» — +15–30%.',
  ]
  const output = description(highlights)
  assert.equal(output, '**Маг**\n• «Ледяная преграда» — **+10–20%**.\n• «Щит маны» — **+8–20%**.\n\n' +
    '**Жрец**\n• «Слово силы: Щит» — **+6,9–30%**.\n\n• Максимальные ранги не меняли.\n\n' +
    '**Маг**\n• «Защита от огня» — **+15–30%**.')
  const emoji = '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:223456789012345678>'
  const decorated = abilityLine(output, [{name: 'Слово силы: Щит', texture: 'shield'}], new Map([['shield', emoji]]), t => t)
  assert.ok(decorated.includes(emoji + '\u00a0«Слово силы: Щит»'))
})

test('recipe rows require explicit quantities and keep items with their recipe', () => {
  const recipe = '«Настой титанов». Кровь Грома — 30 → 20. Масло каменного угря — 10 → 6.'
  const output = description([recipe, '«Сильнейшее зелье маны». Снолист — 3 → 2. Ледяной зев — 2 → 1.'])
  assert.equal(output, '**Настой титанов**\n• Кровь Грома — 30 → **20** (−33,33%)\n• Масло каменного угря — 10 → **6** (−40%)\n\n' +
    '**Сильнейшее зелье маны**\n• Снолист — 3 → **2** (−33,33%)\n• Ледяной зев — 2 → **1** (−50%)')
  const qualified = recipe + ' Только в столице.'
  assert.equal(description([qualified]), '• ' + qualified)
})

test('unsupported structures stay literal, markdown stays escaped, existing comparisons are not formatted twice', () => {
  assert.equal(description(['Маг увеличил урон *только* на PTR.']), '• Маг увеличил урон \\*только\\* на PTR.')
  assert.equal(description(['«Эликсир_А». Трава~ — 4 → 2.']), '**Эликсир\\_А**\n• Трава\\~ — 4 → **2** (−50%)')
  const s = description(['Паладин. Урон увеличен с 10% до 20%.'], { status: '🟢 Уже в игре' })
  assert.ok(s.includes('10% → **20%** (+100%)'))
  assert.ok(!s.includes('****'))
})

test('only complete changes and headings fit, including at a UTF-16 boundary', () => {
  const content = description(['Маг. «Щит маны» — +8–20%.', 'Жрец. ' + '🪄'.repeat(30)], { description: 'Я'.repeat(4020) })
  assert.ok(content.length <= 4096)
  assert.ok(content.includes('**Маг**'))
  assert.ok(!content.includes('Жрец'))
  assert.ok(content.endsWith('Подробности на Wowhead.'))
})

test('historical bot and webhook originals can still be checked byte for byte', () => {
  const old = { ...card, status: '🟢 Уже в игре', description: 'Первые изменения.', highlights: [
    'Маг. «Щит маны» поглощает на 8–20% больше урона.', 'Прочность _предметов_ не меняли.',
  ] }
  assert.equal(newsCard(old, { legacy: true }).embeds[0].description,
    '**🟢 Уже в игре**\n\nПервые изменения.\n\n• Маг. «Щит маны» поглощает на 8–20% больше урона.\n• Прочность \\_предметов\\_ не меняли.')
  assert.notDeepEqual(newsCard(old), newsCard(old, { legacy: true }))
})

test('new articles pass the translation checks and render as structured points in one model call', async () => {
  for (const [title, body, response, wanted] of [
    ['Alchemy adjustments', 'A blue potion now requires 2 Dreamfoil (was 3) and 1 Icecap (was 2).',
      'На зелье нужно меньше трав\nИзменили рецепт синего зелья.\n- «Синее зелье». Снолист — 3 → 2. Ледяной зев — 2 → 1.',
      '**Синее зелье**\n• Снолист — 3 → **2** (−33,33%)\n• Ледяной зев — 2 → **1** (−50%)'],
    ['Class buffs', 'Mage\nFrostbolt now slows the target.\nIce Barrier can be cast while moving.',
      'Магам изменили два заклинания\nЩит можно накладывать на ходу.\n- Маг. «Ледяная стрела» теперь замедляет цель.\n- Маг. «Ледяная преграда» теперь работает на ходу.',
      '**Маг**\n• «Ледяная стрела» теперь замедляет цель.\n• «Ледяная преграда» теперь работает на ходу.'],
  ]) {
    let calls = 0
    const article = await translateArticle({ run: () => { calls++; return { response } } }, { title, body })
    assert.equal(calls, 1)
    assert.ok(description(article.highlights, article).endsWith(wanted))
  }
})
test('uncertain release line is hidden without disabling comparisons, legacy embeds stay unchanged', () => {
  const values = ['Паладин. Урон увеличен с 10% до 20%.']
  const status = '⚪ Срок не указан'
  const output = description(values, { status })
  assert.ok(!output.includes(status))
  assert.ok(output.includes('10% → **20%**'))
  assert.ok(newsCard({ ...card, highlights: values, status }, { legacy: true }).embeds[0].description.includes(status))
})

test('layout removes dangling section labels and exact repeats without merging different classes or conditions', () => {
  const output = description([
    'Маг.', 'Mage. Урон вырос на 10%.', 'Маг: Урон вырос на 10%!', 'Маг. Урон вырос на 10% в бою.',
    'Жрец. Урон вырос на 10%.', 'Подземелья.', 'Боссы стали слабее.', 'Разбойник.',
  ], { description: 'Боссы стали слабее.' })
  assert.equal(output, 'Боссы стали слабее.\n\n**Маг**\n• Урон вырос на **10%**.\n• Урон вырос на **10%** в бою.\n\n**Жрец**\n• Урон вырос на **10%**.')
})

test('source-only compaction never assigns a recipe or a spell to an unnamed change', async () => {
  const article = await translateArticle({ run: () => { throw Error('unnecessary model call') } }, {
    title: 'Crafting costs', body: 'In the latest hotfixes to live servers, over 165 crafting recipes have had their crafting cost reduced.\n' +
    'Reagent Thorium Bar amount decreased from 24 to 16.\nReagent Mithril Bar amount decreased from 10 to 6.\nReagent Thorium Bar amount decreased from 15 to 12.',
  })
  assert.match(article.title, /165/)
  assert.match(article.description + article.highlights.join(' '), /ториевы/iu)
  assert.doesNotMatch(JSON.stringify(article), /Посох|Реагент [А-ЯЁ]|→/)
})

test('missing coin icons do not turn into empty prices or guessed amounts', async () => {
  const title = 'Vendor prices'
  const body = 'WoW: Forever added 2 new crafting materials in the end-game dungeons. After a hotfix, the vendor price has been nerfed by 75%!\n' +
    'Bone from Boss One vendor price reduced to (was )\nClaw from Boss Two vendor price reduced to (was )'
  const result = await reviewedBrief({ title, body })
  assert.match(result.title, /75%/)
  assert.match(result.description, /Bone, Claw/)
  assert.equal(await reviewedBrief({ title, body: body.replace('added 2', 'added 3') }), undefined)
  assert.equal(await reviewedBrief({ title, body: body.replace('75%', '130%') }), undefined)
})

test('cross-edition stats only use the Forever section and reject unsafe item names', async () => {
  const title = 'Game statistics'
  const body = 'Midnight\nThe most purchased item is Sword with over 6 billion purchases.\nWoW: Forever\n' +
    'Blizzard has released some stats for WoW: Forever:\nThe most purchased item is Axe with over 1.3 billion purchases.\n' +
    'The most used Flight Path is Here to There at over 4 million flights.\nMoP Classic\nAnother story'
  const result = await reviewedBrief({ title, body })
  assert.match(result.title, /Axe/)
  assert.match(result.description, /1,3 млрд/)
  assert.doesNotMatch(JSON.stringify(result), /Midnight|MoP|Sword/)
  assert.equal(await reviewedBrief({ title, body: body.replace('Axe', '@everyone') }), undefined)
})

test('dungeon guides omit conflicting level ranges and keep the armor type', async () => {
  const title = 'New dungeon'
  const body = 'Cave is a new dungeon that challenges players in the Level 48-53 bracket.\nNew Dungeon: Cave\n' +
    'Cave is a level 48-53 Dungeon located in Azshara.\n5 Bosses with powerful gear\nPowerful Leather DPS Gear Set'
  const result = await reviewedBrief({ title, body })
  assert.match(result.title, /48–53/)
  assert.match(result.description, /Азшаре/)
  assert.match(result.highlights.join(' '), /кожаной брони/)
  const conflict = await reviewedBrief({ title, body: body.replace('level 48', 'level 49') })
  assert.doesNotMatch(conflict.title, /48|49|53/)
  assert.equal(await reviewedBrief({ title, body: body.replace('New Dungeon: Cave', 'New Dungeon: Keep') }), undefined)
})
