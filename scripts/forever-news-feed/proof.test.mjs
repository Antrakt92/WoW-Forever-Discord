import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reviewNewsDelivery, rememberSource } from './release-review.mjs'
import { reviewPatchDelivery } from '../forever-patch-feed/release-patch.mjs'
import { deskFormat } from './sol.mjs'
import worker from './worker.mjs'

const ok = { verdict: 'OK', edits: [] }
const edit = (before,after) => ({ verdict:'EDIT', edits:[{before,after}] })
function storage() {
  const rows = new Map()
  return { rows, get: k => structuredClone(rows.get(k)), put: (k,v) => rows.set(k,structuredClone(v)) }
}
const emoji = '<:wow_test:900000000000000001>'
const emojis = new Map([['spell_nature_riptide',emoji]])
const card = { embeds: [{title:'Изменения лечения',description:emoji+' Быстрина лечит на 10% больше.',color:255}] }
async function setup(...answers) {
  const db = storage()
  const calls = []
  const ai = { run(_,request) {
    calls.push(JSON.parse(request.messages[1].content))
    return answers.shift()
  } }
  await rememberSource(db,'v1',{title:'Healing buff',body:'Riptide healing increased by 10%.'})
  const args = { env:{finalDesk:{ai,reserve:async()=>true}},storage:db,card,emojis,article:{sourceHash:'v1'} }
  return {args,calls}
}

test('proof uses rendered icons, hides Discord identifiers, rechecks revisions, reuses only exact approvals', async () => {
  const {args,calls} = await setup(edit('Быстрина лечит','Быстрина исцеляет'),ok,ok)
  const approved = await reviewNewsDelivery(args)
  assert.match(approved.embeds[0].description,/исцеляет/)
  assert.match(card.embeds[0].description,/лечит/)
  assert.deepEqual(await reviewNewsDelivery(args),approved)
  assert.equal(calls.length,2)
  assert.ok(calls[1].readonly)
  assert.match(calls[1].view[0][0].description,/исцеляет/)
  assert.match(JSON.stringify(calls),/spell_nature_riptide/)
  assert.doesNotMatch(JSON.stringify(calls),/900000000/)
  await reviewNewsDelivery({...args,card:approved})
  assert.equal(calls.length,3)
})
test('simple posts skip the third call, missing evidence cannot pass',async()=>{
  const {args,calls} = await setup()
  await rememberSource(args.storage,'plain',{title:'Guild stories',body:'A new podcast.'})
  const simple = {...args,article:{sourceHash:'plain'},card:{embeds:[{title:'Подкаст гильдии'}]}}
  assert.equal(await reviewNewsDelivery(simple),simple.card)
  await assert.rejects(reviewNewsDelivery({...args,article:{}}))
  assert.equal(calls.length,0)
})
test('dangerous edits, unverifiable results and numeric boundary changes never pass',async()=>{
  for (const bad of [edit('Быстрина','@everyone'),edit('лечит','https://invalid'),edit('10%','20% больше'),
    edit('на ','на −'),edit('0% больше','больше 0%'),edit('Быстрина','Восстановление'),{verdict:'HOLD',edits:[]},{}]) {
    const {args,calls}=await setup(bad,{verdict:'HOLD',edits:[]})
    await assert.rejects(reviewNewsDelivery(args))
    const count=calls.length
    await assert.rejects(reviewNewsDelivery(args))
    assert.equal(calls.length,count)
  }
})
test('multipart patch waits for combined approval, resumes without repeated calls, fails closed if overview rejects',async()=>{
  for(const verdict of ['OK','HOLD']){
    const calls=[]
    const env={NEWS_EDITOR:{fetch:async(url,{body})=>{
      const data=JSON.parse(body)
      calls.push(data.kind)
      return Response.json(data.kind==='overview'?{verdict,edits:[]}:ok)
    }}}
    const args={env,store:storage(),emojis,article:{editorHash:'v1'},entry:{title:'Патч'},
      source:{sections:[{title:'Шаман',lines:['Быстрина лечит на 10% больше.']}]},
      payloads:[card,{embeds:[{title:'Вторая часть',description:'Новые задания.'}]}]}
    assert.equal(await reviewPatchDelivery(args),null)
    if(verdict==='HOLD')await assert.rejects(reviewPatchDelivery(args))
    else assert.deepEqual(await reviewPatchDelivery(args),args.payloads)
    assert.deepEqual(calls,['patch','patch','overview'])
  }
})
test('final editor is private and uses a closed output schema',async()=>{
  assert.equal((await worker.fetch(new Request('https://example.test/final',{method:'POST'}),{})).status,404)
  assert.equal(deskFormat('final').schema.properties.edits.items.additionalProperties,false)
})

test('a misleading relative discount cannot reach the channel even when the editor would approve it',async()=>{
  const {args,calls}=await setup(ok)
  const offer = delta => ({...args,card:{embeds:[{description:
    '«Оберег души» снижает расход маны на «Слово силы: Щит» на 15% → **60%** (' + delta + ').'}]}})
  await assert.rejects(reviewNewsDelivery(offer('+300%')))
  assert.equal(calls.length,0)
  await reviewNewsDelivery(offer('+45 п. п.'))
  assert.equal(calls.length,1)
})

test('fresh news uses final Sol review only for balance and accounts for it across the queue handoff', async () => {
  for (const balance of [true,false]) {
    const db = storage()
    db.transaction = run => run(db)
    const now = Date.parse('2026-12-11T18:00:00Z')
    const since = '2026-12-11T00:00:00Z'
    const channel = '900000000000000001'
    const hook = '900000000000000002'
    const env = { FINAL_REVIEW_SINCE:since, EDITORIAL_V2_SINCE:since, PUBLISH_SINCE:since,
      DISCORD_PUBLISH_SINCE:since, DISCORD_CHANNEL_ID:channel,
      DISCORD_NEWS_WEBHOOK:'https://discord.com/api/v10/webhooks/'+hook+'/fixture',
      NEWS_AI_PROVIDER:'sol', AI_EDITOR:'true', OPENAI_API_KEY:'test-only' }
    const log=[]
    const send = async (url, opts) => {
      if(url.includes('www.wowhead.com/news/rss')) return new Response(
        '<rss><channel><item><title>'+(balance?'Frost damage reduced':'Island ferry')+
        '</title><link>https://www.wowhead.com/news=1/story</link><pubDate>'+new Date(now-60000).toUTCString()+
        '</pubDate><content:encoded><![CDATA[<p>'+(balance?'Frost damage reduced by 10%.':'A ferry now connects the eastern shore to the island.')+
        '</p>]]></content:encoded></item></channel></rss>')
      if(url.includes('api.openai.com')){
        const name = JSON.parse(opts.body).text.format.name
        log.push(name)
        const data = name==='news_author'?{title:balance?'Ослабили магию льда':'На остров запустили паром',
          description:balance?'Урон от магии льда снизили на 10%.':'От восточного берега до острова ходит паром.',highlights:[]}:
          name==='news_editor'?{verdict:'OK',title:'',description:'',highlights:[]}:ok
        return Response.json({status:'completed',usage:{input_tokens:300,output_tokens:100},
          output:[{type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify(data)}]}]})
      }
      assert.ok(url.startsWith(env.DISCORD_NEWS_WEBHOOK))
      if(opts.method==='POST'){
        log.push('posted')
        return Response.json({id:'900000000000000003',channel_id:channel,webhook_id:hook})
      }
      return Response.json({id:hook,channel_id:channel,type:1})
    }
    const { runNewsCycle } = await import('./worker.mjs')
    for(const t of [now,now+300000])await runNewsCycle(db,env,send,t,()=>t)
    assert.deepEqual(log,['news_author','news_editor',...(balance?['final_editor']:[]),'posted'])
    assert.equal(db.get('news').attempts,balance?3:2)
  }
})
