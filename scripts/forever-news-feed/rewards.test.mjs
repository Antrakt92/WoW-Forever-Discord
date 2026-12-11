import test from 'node:test'
import assert from 'node:assert/strict'
import { supportedProse } from './editorial.mjs'
import { directBrief, translateWithReview } from './worker.mjs'

const title = 'Undermine Supply Crates Updated'
const body = [
  'Damaged Undermine Supply Crate',
  'Now provides significantly increased yields across the crate’s material pool, with stronger weighting toward high-demand raiding herbs.',
  'Now has a substantially increased chance to contain a rare bonus material in each crate.',
  'Now contains Dark Rune and Death Lotus and an increased yield of existing rare drops.',
  'Undermine Crates can be bought for 7 Tarnished Undermine Real. I opened up 32 crates.',
].join('\n')
test('reward descriptions distinguish a unit price from sample size, with no invented drops', async () => {
  const x = await directBrief({title,body})
  assert.match(x.description, /7 Tarnished Undermine Real/)
  assert.equal(x.highlights.length,1)
  assert.match(x.highlights[0],/могут выпасть Dark Rune и Death Lotus/)
  assert.doesNotMatch(JSON.stringify(x), /32|убрали|гарантирован|подземель/)
  for (const altered of [body.replace('Death Lotus','Black Lotus'),body.replace('can be bought','cannot be bought'),
      body + '\nNo longer rewards Dark Rune.',body + '\nUndermine Crates can be bought for 9 Tarnished Undermine Real.'])
    assert.equal(await directBrief({title,body:altered}),undefined)
})
test('rejects literal translation errors and unsupported armor but permits valid currency and dungeon references', () => {
  for (const bad of ['Ящики снабжения Подземелья', 'Из ящиков за Реалы выпадают руны', 'Ящики теперь выпускают более ценные награды',
    'Найдены тканевые доспехи', 'Открылся 10-игровой рейд'])
    assert.equal(supportedProse(bad, title + ' Plate players, 10-player raid'),false,bad)
  assert.equal(supportedProse('В подземелье можно получить валюту для покупки ящиков за Undermine Real.',title),true)
  assert.equal(supportedProse('Тканевые доспехи', 'Cloth armor'),true)
})
test('a removed toy keeps its exact name and only confirmed conditions',async () => {
  const toy = await directBrief({title:'Purple Campfire Toy Removed',body:'Pouch of Violet Dust has been removed from the toy box of WoW: Forever characters and is no longer available.'})
  assert.match(toy.title,/Pouch of Violet Dust/)
  assert.deepEqual(toy.highlights,[])
  assert.doesNotMatch(toy.description,/панели/)
})
test('a whole group of rejected raid sizes triggers one review', async () => {
  let runs=0
  const story={title:'Raid preview',body:'A 10-player raid and a 20-player raid are coming.'}
  const out=await translateWithReview({run:async()=>({response:'Новые рейды\nСкоро откроются рейды.\n'+
    (++runs===1?'- 10-игровой рейд\n- 20-игровой рейд':'- Первый рейд на 10 игроков.\n- Второй рейд на 20 игроков.')})},story,async()=>true)
  assert.equal(runs,2)
  assert.match(out.translation.highlights.join(' '),/10 игроков.+20 игроков/)
})
