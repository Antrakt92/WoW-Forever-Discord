import assert from 'node:assert/strict'
import test from 'node:test'
import { refresh } from './worker.mjs'

const start = '2026-12-11T00:00:00Z'
const now = Date.parse('2026-12-11T18:00:00Z')
const source = 'A ferry now connects the eastern shore to the island.'
const title = 'На остров запустили паром'
const description = 'Отправиться на остров теперь можно с восточного берега.'

function fixture({ verdict = 'OK', count = 1, attempts = 0 } = {}) {
  const saved = new Map([['news', { day: start.slice(0, 10), attempts, queue: [], published: [] }]])
  const storage = {
    async get(key) { return structuredClone(saved.get(key)) },
    async put(key, value) { saved.set(key, structuredClone(value)) },
  }
  const items = Array.from({ length: count }, (_, i) =>
    '<item><title>New ferry route</title><link>https://www.wowhead.com/news=' + (i + 1) + '/story</link>' +
    '<pubDate>' + new Date(now - 60000 + i * 1000).toUTCString() + '</pubDate>' +
    '<content:encoded><![CDATA[<p>' + source + '</p>]]></content:encoded></item>')
  const feed = async () => new Response('<rss><channel>' + items.join('') + '</channel></rss>')
  const calls = []
  const ai = { async run(_model, input) {
    calls.push(JSON.parse(input.messages[1].content))
    if (calls.length % 2) return { response: title + '\n' + description }
    if (verdict instanceof Error) throw verdict
    return { response: verdict }
  } }
  return { calls, state: () => storage.get('news'),
    run: (time = now) => refresh(storage, ai, start, feed, time, () => time, { cloudEditor: true }) }
}

test('editor checks the draft against the article before release, with no repeat calls for unchanged news', async () => {
  const { calls, state, run } = fixture()
  assert.deepEqual(await run(), { found: 1, translated: 1, pending: 0 })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].article, source)
  assert.equal(calls[1].body, source)
  assert.equal(calls[1].draft.title, title)
  assert.equal(calls[1].draft.description, description)
  const saved = await state()
  assert.equal(saved.attempts, 2)
  assert.deepEqual(saved.published.map(item => item.title), [title])
  assert.deepEqual(await run(now + 300000), { found: 0, translated: 0, pending: 0 })
  assert.equal(calls.length, 2)
})

for (const verdict of ['HOLD', new Error('Editor unavailable')]) {
  test('editor ' + verdict + ' keeps the unapproved draft out of the feed during backoff', async () => {
    const { calls, state, run } = fixture({ verdict })
    assert.deepEqual(await run(), { found: 1, translated: 0, pending: 1 })
    const saved = await state()
    assert.equal(saved.attempts, 2)
    assert.deepEqual(saved.published, [])
    assert.deepEqual(saved.receipts, [])
    const [queued] = saved.queue
    assert.equal(queued.id, '1')
    assert.ok(queued.retryAt > now)
    assert.deepEqual(await run(queued.retryAt - 1), { found: 0, translated: 0, pending: 1 })
    assert.equal(calls.length, 2)
  })
}

test('editor pairs fit the five-call check limit without starting an orphan draft', async () => {
  const { calls, run } = fixture({ count: 3 })
  assert.deepEqual(await run(), { found: 3, translated: 2, pending: 1 })
  assert.equal(calls.length, 4)
  assert.deepEqual(await run(now + 300000), { found: 0, translated: 1, pending: 0 })
  assert.equal(calls.length, 6)
})

test('the last two daily slots admit one pair, a lone slot waits until the next UTC day', async () => {
  for (const attempts of [38, 39]) {
    const { calls, run, state } = fixture({ attempts, count: 2 })
    const allowed = attempts === 38 ? 1 : 0
    assert.deepEqual(await run(), { found: 2, translated: allowed, pending: 2 - allowed })
    assert.equal(calls.length, allowed * 2)
    assert.equal((await state()).attempts, attempts + allowed * 2)
    assert.deepEqual(await run(Date.parse('2026-12-12T00:00:00Z')), { found: 0, translated: 2 - allowed, pending: 0 })
    assert.equal(calls.length, 4)
    assert.equal((await state()).attempts, (2 - allowed) * 2)
  }
})
