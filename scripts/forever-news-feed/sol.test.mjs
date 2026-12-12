import test from 'node:test'
import assert from 'node:assert/strict'
import { newsAI } from './sol.mjs'
import { NewsStore, runNewsCycle } from './worker.mjs'

const now = Date.parse('2026-12-11T18:00:00Z')
const day = Math.floor(now / 86400000)
const env = { NEWS_AI_PROVIDER: 'sol', OPENAI_API_KEY: 'test-only', AI_EDITOR: 'true', PUBLISH_SINCE: '2026-12-11T00:00:00Z' }
const input = { messages: [{ role: 'system', content: 'check' }, { role: 'user', content: 'тест' }], max_tokens: 900 }
function store() {
  const values = new Map()
  return {
    async get(key) { return structuredClone(values.get(key)) },
    async put(key, value) { values.set(key, structuredClone(value)) },
    async transaction(fn) { return fn(this) },
  }
}
function reply(text) {
  return { status: 'completed', usage: { input_tokens: 300, output_tokens: 100 },
    output: [{ type: 'reasoning' }, { type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text }] }] }
}

test('Sol writes and verifies a story once through the news cycle', async () => {
  const storage = store()
  const title = 'На остров запустили паром'
  const source = 'A ferry now connects the eastern shore to the island.'
  let calls = 0
  const send = async (url, opts) => {
    if (url === 'https://www.wowhead.com/news/rss/forever') {
      assert.doesNotMatch(JSON.stringify(opts), /test-only/)
      return new Response('<rss><channel><item><title>New ferry route</title><link>https://www.wowhead.com/news=1/story</link>' +
        '<pubDate>' + new Date(now - 60000).toUTCString() + '</pubDate><content:encoded><![CDATA[<p>' + source +
        '</p>]]></content:encoded></item></channel></rss>')
    }
    assert.equal(url, 'https://api.openai.com/v1/responses')
    assert.equal(opts.headers.authorization, 'Bearer test-only')
    assert.equal(opts.redirect, 'manual')
    const body = JSON.parse(opts.body)
    assert.equal(body.model, 'gpt-6.2-sol')
    assert.equal(body.store, false)
    const data = JSON.parse(body.input[1].content)
    if (calls++) {
      assert.equal(data.body, source)
      assert.equal(data.draft.title, title)
      assert.equal(body.text.format.name, 'review_news')
      return Response.json(reply(JSON.stringify({ verdict: 'OK', headline: '', lead: '', bullets: [] })))
    }
    assert.equal(data.article, source)
    assert.equal(body.text.format.name, 'draft_news')
    return Response.json(reply(JSON.stringify({ headline: title, lead: 'Отправиться на остров теперь можно с восточного берега.', bullets: [] })))
  }
  const cycle = () => runNewsCycle(storage, env, send, now, () => now)
  assert.equal((await cycle()).translated, 1)
  assert.equal((await storage.get('news')).published[0].title, title)
  assert.equal((await cycle()).translated, 0)
  assert.equal(calls, 2)
  assert.deepEqual(await storage.get('sol-cost-v1'), { [day]: 5000 })
})

test('budget survives a restart and an ambiguous timeout without leaking error text', async () => {
  const storage = store()
  let calls = 0
  const run = () => newsAI(env, storage, async () => {
    calls++
    throw new Error('test-only')
  }, () => now).run('', input)
  await storage.put('sol-cost-v1', { [day - 31]: 4960000, [day - 32]: 2000000 })
  await assert.rejects(run, /^Error: Sol request failed$/)
  await assert.rejects(run, /budget reached/)
  assert.equal(calls, 1)
  const saved = await storage.get('sol-cost-v1')
  assert.ok(saved[day] > 25000)
  assert.equal(saved[day - 32], undefined)
})

test('unconfigured defaults to Workers AI, explicit Sol never silently switches providers', async () => {
  const ai = {}
  assert.equal(newsAI({ AI: ai }), ai)
  for (const change of [{ OPENAI_API_KEY: '' }, { AI_EDITOR: 'false' }, { NEWS_AI_PROVIDER: 'typo' }]) {
    const client = newsAI({ ...env, ...change }, store(), () => assert.fail())
    await assert.rejects(client.run('', input), /settings/)
  }
})

test('no partial response, refusal, invalid usage or error page is submitted as a draft', async () => {
  for (const change of [{ status: 'incomplete' }, { usage: null }, { output: [] },
    { output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'refusal' }] }] },
    { usage: { input_tokens: -1, output_tokens: 25 } }, null]) {
    const client = newsAI(env, store(), async () => change ? Response.json({ ...reply('OK'), ...change }) :
      new Response('test-only', { status: 429 }))
    await assert.rejects(client.run('', input), /Invalid Sol|Sol request failed/)
  }
})

test('unreadable budget and oversized input stop before contacting OpenAI', async () => {
  const storage = store()
  let calls = 0
  const client = newsAI(env, storage, () => { calls++ })
  await assert.rejects(client.run('', { ...input, messages: [{ content: 'я'.repeat(33000) }, {}] }), /input/)
  await storage.put('sol-cost-v1', { [day]: -1 })
  await assert.rejects(client.run('', input), /budget/)
  assert.equal(calls, 0)
})

test('a provider redirect cannot send the key to another endpoint', async () => {
  let calls = 0
  const client = newsAI(env, store(), async (url, opts) => {
    calls++
    assert.equal(opts.redirect, 'manual')
    return Response.redirect('https://example.org/', 307)
  })
  await assert.rejects(client.run('', input), /request failed/)
  assert.equal(calls, 1)
})

test('the structured review cannot smuggle text through OK or add an extra line', async () => {
  const valid = { headline: 'Заголовок', lead: 'Детали', bullets: ['- Один пункт'] }
  const ask = (data, review = true) => newsAI(env, store(), async () =>
    Response.json(reply(JSON.stringify(data)))).run('', { ...input, review })
  assert.equal((await ask({ ...valid, verdict: 'EDIT' })).response, 'EDIT\nЗаголовок\nДетали\n- Один пункт')
  await assert.rejects(ask({ ...valid, verdict: 'OK' }), /verdict/)
  await assert.rejects(ask({ ...valid, verdict: 'EDIT', lead: 'Раз\nДва' }), /fields/)
  await assert.rejects(ask({ ...valid, verdict: 'EDIT' }, false), /verdict/)
})

test('a blank structured draft gets one independent review without accepting empty news', async () => {
  const { translateWithReview } = await import('./worker.mjs')
  const item = { title: 'New ferry route', body: 'A ferry now connects the eastern shore to the island.' }
  for (const verdict of ['EDIT', 'OK', 'HOLD']) {
    const empty = { headline: '', lead: '', bullets: [] }
    let calls = 0
    const ai = newsAI(env, store(), async () => {
      const result = calls++ === 0 ? empty : verdict === 'EDIT'
        ? { verdict, headline: 'На остров запустили паром', lead: 'Отправиться на остров теперь можно с восточного берега.', bullets: [] }
        : { verdict, ...empty }
      return Response.json(reply(JSON.stringify(result)))
    })
    const reviewed = await translateWithReview(ai, item, async () => true, true)
    assert.equal(calls, 2)
    assert.equal(Boolean(reviewed.translation), verdict === 'EDIT')
  }
})

const ptrSource = 'PTR servers have not been updated yet. Blizzard is removing the Forever Beta and adding a new WoW: Forever PTR option.'
const ptrDraft = { headline: 'В лаунчере появилась вкладка PTR', lead: 'Обновление на тестовые серверы пока не установили.', bullets: [] }

async function ptrCycle({ verdict = 'OK', attempts = 0, body = ptrSource, outage = false } = {}) {
  const storage = store()
  await storage.put('news', { day: new Date(now).toISOString().slice(0, 10), attempts, queue: [], published: [] })
  const requests = []
  const send = async (url, opts) => {
    if (url === 'https://www.wowhead.com/news/rss/forever') return new Response(
      '<rss><channel><item><title>New PTR option</title><link>https://www.wowhead.com/news=9/story</link>' +
      '<pubDate>' + new Date(now - 60000).toUTCString() + '</pubDate><content:encoded><![CDATA[<p>' +
      body + '</p>]]></content:encoded></item></channel></rss>')
    assert.equal(url, 'https://api.openai.com/v1/responses')
    const name = JSON.parse(opts.body).text.format.name
    requests.push(name)
    if (outage) return new Response(null, { status: 503 })
    return Response.json(reply(JSON.stringify(name === 'draft_news' ? ptrDraft : { verdict, headline: '', lead: '', bullets: [] })))
  }
  for (const tick of [now, now + 1000]) await runNewsCycle(storage, env, send, tick, () => tick)
  return { requests, saved: await storage.get('news') }
}

test('Sol writes a recognized story before any source rule, once only', async () => {
  const { requests, saved } = await ptrCycle({ attempts: 38 })
  assert.deepEqual(requests, ['draft_news', 'review_news'])
  assert.equal(saved.published[0].title, ptrDraft.headline)
  assert.equal(saved.attempts, 40)
})

test('verified source fallback is used only after a hold or outage, and only on a matching source', async () => {
  for (const outage of [false, true]) {
    const { requests, saved } = await ptrCycle({ verdict: 'HOLD', outage })
    assert.equal(requests.length, outage ? 1 : 2)
    assert.equal(saved.published[0].title, 'В Battle.net вместо беты WoW Forever появился PTR')
    const changed = await ptrCycle({ verdict: 'HOLD', outage, body: 'PTR servers have now been updated.' })
    assert.deepEqual(changed.saved.published, [])
    assert.equal(changed.saved.queue[0].failures, 1)
  }
})

test('an unpaired quota slot defers even a recognized story', async () => {
  const { requests, saved } = await ptrCycle({ attempts: 39 })
  assert.deepEqual(requests, [])
  assert.equal(saved.published.length, 0)
  assert.equal(saved.queue.length, 1)
  assert.equal(saved.attempts, 39)
})

test('the RSS status indicates selection policy without invoking a writer', async () => {
  for (const [settings, policy] of [[env, 'sol-first'], [{}, 'source-first']]) {
    const storage = store()
    const result = await new NewsStore({ storage }, settings).fetch(new Request('https://news.internal/rss.xml'))
    assert.equal(result.headers.get('x-feed-ai-policy'), policy)
    assert.equal(await storage.get('sol-cost-v1'), undefined)
  }
})
