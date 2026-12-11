import test from 'node:test'
import assert from 'node:assert/strict'
import { guildRequest, indexPatch, afterSync, subscriptionSweep } from './guild.mjs'
import { newsCard, appendRelatedPatch, syncNewsIndex } from '../forever-news-feed/discord.mjs'

const channel = '900000000000000003'
const patch = '900000000000000005'
const guild = '900000000000000001'
const message = '900000000000000011'
const url = 'https://us.forums.blizzard.com/en/wow/t/changes/300/2'
const entry = { guid: 'foo', date: 100, title: 'Правки' }
const article = { sections: [{ key: 'mage', lines: ['Урон увеличен с 10 до 15.'] }] }
function setup() {
  const values = new Map()
  const store = {
    get: key => Array.isArray(key) ? new Map(key.map(k => [k,values.get(k)])) : values.get(key),
    put: (key,v) => values.set(key,v),
  }
  const env = { GUILD_CATALOG: 'true', DISCORD_GUILD_ID: guild, DISCORD_CHANNEL_ID: patch, DISCORD_NEWS_CHANNEL_ID: channel }
  const news = { GUILD_CATALOG: 'true', DISCORD_CHANNEL_ID: channel,
    NEWS_PUBLISHER: { fetch: (url, init) => guildRequest(new Request(url, init), env, store) } }
  const cmd = async (command, classes = []) => (await news.NEWS_PUBLISHER.fetch('https://guild.internal/commands', {
    method: 'POST', body: JSON.stringify({ channelId: channel, guildId: guild, userId: message, interactionId: message, command, classes }),
  })).json()
  return { store, env, news, cmd }
}

test('linking needs exact post and a confirmed receipt, revoked coverage is not reusable', async () => {
  const { store, news } = setup()
  const state = { ids: [message], hash: 'ok', officialCoverage: ['300:2'] }
  store.put('patch:foo',state)
  store.put('blizzardCoverage:300:2','foo')
  const card = newsCard({ id: '21', date: 100, status: '🟢 Уже в игре', description: 'Урон увеличен с 10 до 15.' })
  assert.match(card.embeds[0].description, /🟢 Уже в игре.*10 → \*\*15\*\* \(\+50%\)/s)
  for (const links of [[url.slice(0,-2)], [url + '1'], [url, url + '1']]) {
    await appendRelatedPatch(news,links,card)
    assert.doesNotMatch(card.embeds[0].description,/discord.com/)
  }
  const linked = structuredClone(card)
  await appendRelatedPatch(news,[url],linked)
  assert.ok(linked.embeds[0].description.includes([guild,patch,message].join('/')))
  for (const override of [{officialCoverage:[]},{pending:1},{retired:true},{tombstone:true},{hash:null}]) {
    store.put('patch:foo',{...state,...override})
    await appendRelatedPatch(news,[url],card)
    assert.doesNotMatch(card.embeds[0].description,/discord.com/)
  }
})

test('news heartbeat accepts an empty feed and only a boolean blocked flag from the configured channel', async () => {
  const { news, store } = setup()
  const beat = (blocked, channelId = channel) => news.NEWS_PUBLISHER.fetch('https://guild.internal/news', {
    method: 'POST', body: JSON.stringify({ channelId, blocked, items: [] }),
  })
  assert.equal((await beat(true)).status, 200)
  assert.ok(store.get('guild:news').at > 0)
  assert.equal(store.get('guild:news').blocked, true)
  assert.equal((await beat(false, patch)).status, 403)
  assert.equal((await beat('false')).status, 403)
  assert.equal(store.get('guild:news').blocked, true)
  assert.equal((await beat(false)).status, 200)
  assert.equal(store.get('guild:news').blocked, false)
})

test('filters and index rely on delivered messages only and ignore foreign channels', async () => {
  const { store, env, news, cmd } = setup()
  store.put('patch:foo',{hash:'ok',ids:[message]})
  await indexPatch(store,env,entry,article)
  await afterSync(store,env)
  for (const name of ['патч','баффы','баланс']) assert.match((await cmd(name,['mage'])).content,/Правки/)
  assert.doesNotMatch((await cmd('нерфы')).content,/Правки/)
  store.put('patch:foo',{hash:'ok',ids:[message],pending:2})
  assert.doesNotMatch((await cmd('патч')).content,/Правки/)
  store.put('discord-news',{receipts:{21:{messageId:message}}})
  await syncNewsIndex(news,store,[{id:'21',date:10,title:'Есть'},{id:'22',date:20,title:'Нет'}])
  const reply = (await cmd('новости')).content
  assert.match(reply,/Есть/)
  assert.doesNotMatch(reply,/Нет/)
  await assert.rejects(cmd('статус'))
  await assert.rejects(cmd('баланс',['bad']))
})

test('equal patch dates have stable Discord order and no repeated catalog writes', async () => {
  const { store, env, cmd } = setup()
  const other = { ...entry, guid: 'bar', title: 'Позже' }
  store.put('patch:foo', {hash:'ok',ids:[message]})
  store.put('patch:bar', {hash:'ok',ids:[String(BigInt(message) + 1n)]})
  for (const e of [entry,other]) await indexPatch(store,env,e,article)
  const snapshot = store.get('guild:patches')
  for (const e of [other,entry]) await indexPatch(store,env,e,article)
  assert.equal(store.get('guild:patches'),snapshot)
  assert.match((await cmd('патч')).content,/Позже/)
})

test('alarm batches only follow a clean bot sync, and continue for a long opt-in list', async () => {
  const { store, env } = setup()
  const now = Date.now()
  Object.assign(env,{DISCORD_BOT_FROM:new Date(now-1000).toISOString(), DISCORD_BOT_ID:message,
    DISCORD_BOT_TOKEN:'offline', DISCORD_DMS_ENABLED:'true'})
  let alarm
  store.getAlarm = () => alarm
  store.setAlarm = ms => { alarm = ms }
  store.delete = k => store.put(k,undefined)
  store.put('patch:foo',{hash:'ok',ids:[message]})
  await indexPatch(store,env,entry,article)
  store.list = ({prefix,startAfter}) => startAfter ? new Map() :
    new Map(Array.from({length:32},(_,i) => [prefix + String(BigInt(message)+BigInt(i)),{}]))
  await subscriptionSweep(store,env,now)
  assert.equal(alarm,undefined)
  await afterSync(store,env,now)
  assert.equal(alarm,now+1000)
  await subscriptionSweep(store,env,now+1000)
  assert.ok(alarm >= now+10000)
  alarm = undefined
  await subscriptionSweep(store,env,now+11000)
  assert.equal(alarm,undefined)
  await subscriptionSweep(store,env,now+3600000)
  assert.equal(alarm,undefined)
})

test('preflight is read-only, scoped, one-shot and fails closed on identity mismatch', async () => {
  const { store, env } = setup()
  const { probeBot } = await import('./guild.mjs')
  Object.assign(env,{DISCORD_BOT_ID:message, DISCORD_BOT_TOKEN:'offline', DISCORD_BOT_PROBE:'one'})
  const requests = []
  const fake = (url, opts) => {
    requests.push(opts.method)
    if (url.endsWith('@me')) return Response.json({bot:true,id:message})
    if (url.endsWith(channel)) return new Response(null,{status:403})
    return Response.json({id:patch,guild_id:guild,type:0})
  }
  await probeBot(store,env,fake)
  await probeBot(store,env,fake)
  assert.deepEqual(requests,['GET','GET','GET'])
  assert.deepEqual(store.get('guild:probe'),{label:'one',identity:200,patches:200,news:403})
  await probeBot(store,{...env,DISCORD_BOT_PROBE:'two',DISCORD_BOT_ID:patch},fake)
  assert.equal(requests.length,4)
  assert.equal(store.get('guild:probe').news,'skipped')
})
