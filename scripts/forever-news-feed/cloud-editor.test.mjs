import test from 'node:test'
import assert from 'node:assert/strict'
import { translateWithReview } from './worker.mjs'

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
