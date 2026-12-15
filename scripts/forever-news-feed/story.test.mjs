import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { editorialRequest, NewsStore, refresh } from './worker.mjs'
import { renderStory } from './story.mjs'

const since = '2026-12-15T00:00:00Z'
const now = Date.parse(since)
const item = { id: '36', date: now, title: 'Shaman changes', body: 'Classes\nShaman\nRiptide healing increased by 10%.' }
const copy = { title: 'Шаман сильнее лечит «Быстриной»', description: 'Исцеление увеличили на 10%.', highlights: [] }
const options = { editorialSince: since, cloudEditor: true, solFirst: true }
function cycle() {
  const values = new Map()
  const storage = {
    async get(key) { return structuredClone(values.get(key)) },
    async put(key, value) { values.set(key, structuredClone(value)) },
  }
  return {
    saved: () => values.get('news'),
    sync: (writer, minutes = 0, title = item.title) => refresh(storage, {}, since, async () => new Response(
      '<rss><channel><item><title>' + title + '</title><link>https://www.wowhead.com/news=36/story</link>' +
      '<pubDate>' + new Date(now).toUTCString() + '</pubDate><content:encoded><![CDATA[<p>Riptide healing increased by 10%.</p>]]>' +
      '</content:encoded></item></channel></rss>'), now + minutes * 60_000, () => now, { ...options, writer }),
  }
}

test('editor checks visible prose without formatting and holds incomplete, unsafe or truncated cards', () => {
  const visible = renderStory(item, copy)
  assert.ok(visible.includes(copy.description))
  assert.ok(!visible.includes('**'))
  for (const changes of [{ title: 'Усилено лечение' }, { description: 'Усилено усилено лечение' },
    { title: 'Важные изменения @everyone' },
    { highlights: Array.from({ length: 10 }, (_, n) => n + ' Урон усилен.'.repeat(45)) }]) {
    assert.throws(() => renderStory(item, { ...copy, ...changes }), { code: 'HOLD' })
  }
})

test('v2 uses the reviewed digest unchanged, limits output fields and skips a seen source', async () => {
  const c = cycle()
  let calls = 0
  const writer = async ({ reserve, render }) => {
    calls++
    assert.ok(await reserve())
    assert.ok(await reserve())
    assert.ok(render(copy).includes(copy.title))
    return { ...copy, id: '999', sourceHash: 'untrusted' }
  }
  assert.equal((await c.sync(writer)).translated, 1)
  assert.equal((await c.sync(writer, 5)).translated, 0)
  assert.equal(calls, 1)
  assert.equal(c.saved().attempts, 2)
  assert.equal(c.saved().published[0].id, item.id)
  assert.equal(c.saved().published[0].description, copy.description)
  assert.equal(c.saved().published[0].sourceHash, undefined)
})

test('three rejected drafts back off without posting and a source correction retries immediately', async () => {
  const c = cycle()
  for (const minute of [0, 5, 15]) {
    await c.sync(async () => ({ ...copy, title: '@everyone' }), minute)
  }
  assert.equal(c.saved().queue[0].failures, 3)
  await c.sync(async () => copy, 40)
  assert.equal(c.saved().published.length, 0)
  await c.sync(async () => copy, 41, 'Shaman healing changes')
  assert.equal(c.saved().published.length, 1)
})

test('a provider outage cannot fall back to source prose or legacy rules after cutover', async () => {
  const c = cycle()
  await c.sync(async ({ reserve }) => {
    await reserve()
    throw new Error('test outage')
  })
  const saved = c.saved()
  assert.equal(saved.published.length, 0)
  assert.equal(saved.queue[0].failures, 1)
  assert.equal(saved.attempts, 1)
  await c.sync(async () => copy, 6)
  assert.equal(c.saved().published.length, 1)
})

test('an invalid cutover or incompatible provider fails before reaching the network', async () => {
  for (const settings of [{ editorialSince: 'invalid' }, { cloudEditor: false }, { solFirst: false }]) {
    await assert.rejects(refresh({}, {}, since, assert.fail, now, Date.now, { ...options, ...settings }),
      /Invalid news editor settings/)
  }
})

test('editor services are private and bounded and cannot route to a scheduled refresh', async () => {
  const req = (path, body = '{}') => new Request('https://editor.internal/' + path, { method: 'POST', body })
  for (const path of ['patch', 'replay']) {
    assert.equal((await worker.fetch(req(path), {})).status, 404)
    assert.equal((await editorialRequest(req(path, 'я'.repeat(100001)), {})).status, 413)
    const env = { NEWS: { idFromName: name => name, get: () => ({
      async fetch(url, opts) {
        const input = new Request(url, opts)
        assert.equal(new URL(url).pathname, '/' + path)
        assert.equal(await input.clone().text(), '{}')
        return new NewsStore({ storage: {} }, {}).fetch(input)
      },
    }) } }
    assert.equal((await editorialRequest(req(path), env)).status, 503)
  }
  assert.equal((await editorialRequest(req('refresh'), {})).status, 404)
})
