import test from 'node:test'
import assert from 'node:assert/strict'
import { translateWithReview } from './worker.mjs'
import { inspectDraft } from './cloud-editor.mjs'

const source = {
  title: 'The ferry returns',
  body: 'The ferry to the island leaves every 15 minutes. A trip costs 3 silver. Its destination is Blackmaw Hold.',
}
const story = 'На остров снова ходит паром\nПаром отправляется раз в 15 минут.\n- Билет стоит 3 серебряные монеты.'
async function run(reviewer, draft = story) {
  let calls = 0
  const result = await translateWithReview({run: async (model,input) => {
    calls++
    if (calls === 1) return { response: draft }
    assert.equal(JSON.parse(input.messages[1].content).body,source.body)
    return typeof reviewer === 'string' ? { response: reviewer } : reviewer
  }},source,async()=>true,true)
  assert.equal(calls,2)
  return result
}
test('repairs pass the same checks as drafts and cannot publish unsupported numbers',async () => {
  const ok = await run('EDIT\nПаром снова ходит на остров\nКонечная остановка — Blackmaw Hold\n- Рейсы каждые 15 минут.')
  assert.equal(ok.translation.description,'Конечная остановка — Blackmaw Hold')
  assert.deepEqual(ok.translation.highlights,['Рейсы каждые 15 минут.'])
  for (const bad of ['EDIT\nПаром снова ходит на остров\nЖдать придётся 3 минуты.', 'HOLD',
    'EDIT\n' + story + '\n- В дайджесте не указана цена.', 'OK\nКомментарий редактора', 'EDIT\n' + story + '\nПодробнее на сайте', {response:'OK',finish_reason:'length'}]) {
    const out=await run(bad)
    assert.ok(out.error)
    assert.ok(!out.translation)
  }
})
test('instructions cannot appear in approved or repaired text',async () => {
  for (const marker of ['HOLD:', 'EDIT.', 'OK:']) {
    assert.ok((await run('OK',marker+' '+story)).error)
    assert.ok((await run('EDIT\n'+marker+' '+story)).error)
  }
})
test('a provider outage cannot be mistaken for a request to rewrite',async () => {
  let calls=0
  const out=await translateWithReview({run:async()=>{calls++;throw Error('offline')}},source,async()=>true,true)
  assert.ok(out.error)
  assert.equal(calls,1)
})

const tuning = {
  title: 'Class Tuning Coming Next Week',
  body: 'Classes\nPaladin\nHoly Shock base healing increased by 100%.\n' +
    'Priest\nPenance base healing increased by 100%.\nShaman\nRiptide cooldown reduced to 8 seconds (was 12).\n' +
    'Warrior\nArms\nMortal Strike now deals 150% Weapon damage (was 100%).',
  abilities: [
    { classSlug: 'paladin', en: 'Holy Shock', name: 'Шок небес' },
    { classSlug: 'priest', en: 'Penance', name: 'Исповедь' },
    { classSlug: 'shaman', en: 'Riptide', name: 'Быстрина' },
    { classSlug: 'warrior', en: 'Mortal Strike', name: 'Смертельный удар' },
  ],
}
const digest = {
  title: 'Паладин, жрец, шаман и воин получат усиления',
  description: 'Правки запланированы на следующую неделю.',
  highlights: ['Паладин. «Шок небес» лечит вдвое сильнее.', 'Жрец. Базовое исцеление «Исповеди» удвоят.',
    'Рестор-шаман: время восстановления «Быстрины» сократят с 12 до 8 секунд.',
    '«Смертельный удар» нанесёт 150% урона оружия.'],
}
const edit = text => ['EDIT', text.title, text.description, ...text.highlights.map(line => '- ' + line)].join('\n')
async function reviewTuning(item, translation, response) {
  let prompt
  const choice = await inspectDraft({ run: async (_model, input) => {
    prompt = JSON.parse(input.messages[1].content)
    return { response }
  } }, 'test', item, { translation })
  return { choice, prompt }
}

test('the editor must restore an affected class even if the headline lists it', async () => {
  const missing = { ...digest, highlights: digest.highlights.filter(line => !line.startsWith('Жрец.')) }
  const { choice, prompt } = await reviewTuning(tuning, missing, 'OK')
  assert.equal(prompt.canKeep, false)
  assert.deepEqual(prompt.affectedClasses, ['Паладин', 'Жрец', 'Шаман', 'Воин'])
  assert.equal(choice, undefined)
  assert.deepEqual((await reviewTuning(tuning, digest, 'OK')).choice, { keep: true })
  assert.equal((await reviewTuning(tuning, digest, edit(missing))).choice, undefined)
  const repaired = (await reviewTuning(tuning, missing, edit(digest))).choice
  assert.equal(repaired.response, edit(digest).slice(5))
  assert.equal(repaired.covers(digest), true)
  assert.equal(repaired.covers(missing), false)
  assert.equal(repaired.covers(undefined), false)
})

test('no class completeness gate for generic stories, incidental names or unreliable sections', async () => {
  for (const item of [
    { ...tuning, title: 'How to speed up your raid' },
    { ...tuning, title: 'Raid Changes - Hotfixes for Thursday' },
    { ...tuning, body: 'Paladin: Holy Shock healing increased by 100%.\nPriest: Penance healing increased by 100%.' },
    { ...tuning, body: 'Paladin\nHoly Shock healing increased by 100%.\nPriest\nWe tested Penance after the patch.' },
    { ...tuning, abilities: [] },
  ]) {
    const { choice, prompt } = await reviewTuning(item, { title: digest.title, description: digest.description }, 'OK')
    assert.equal(prompt.affectedClasses, undefined)
    assert.deepEqual(choice, { keep: true })
  }
})

test('a short multi-class bulletin can recover missing bullets in an edit', async () => {
  const { choice } = await reviewTuning({ ...tuning, title: 'Paladin and Warrior Buffs' },
    { title: digest.title, description: digest.description }, edit(digest))
  assert.equal(choice.response, edit(digest).slice(5))
})
