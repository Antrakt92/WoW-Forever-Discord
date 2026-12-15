import test from 'node:test'
import assert from 'node:assert/strict'
import { editStory, editPatch } from './desk.mjs'
import { renderStory } from './story.mjs'
import { reference } from './references.mjs'
import { authorityFor, reconcile } from './reconcile.mjs'
import { newsAI } from './sol.mjs'
import { replayBatch } from './replay.mjs'
import { inventory } from '../forever-patch-feed/patch-editor.mjs'
import { refreshPublishedNews } from './discord.mjs'

test('a rejected correction backs off after three reviews without replacing the published story', async () => {
  const hour = 3600000
  const article = { id: '1', date: hour, sourceHash: 'first', title: 'Верный заголовок' }
  const receipt = { cardHash: 'card', sourceHash: 'first', senderId: '900000000000000001' }
  const delivery = { channel: 'here', receipts: { 1: receipt } }
  const storage = { get: async () => delivery, put: async () => {} }
  const env = { DISCORD_PUBLISH_SINCE: new Date(0).toISOString(), DISCORD_CHANNEL_ID: 'here',
    DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/' + receipt.senderId + '/test' }
  const sources = new Map([['1', { ...article, body: 'Changed source' }]])
  let calls = 0
  for (let i = 1; i <= 5; i++) {
    await refreshPublishedNews(storage, env, { published: [article] }, sources, {
      now: i * hour, sourceHash: async () => 'second',
      translate: async () => { calls++; return { error: true } },
    })
  }
  assert.equal(calls, 3)
  assert.equal(receipt.reviewFailure.count, 3)
  assert.equal(receipt.sourceHash, 'first')
  assert.equal(article.title, 'Верный заголовок')
})

const item = { id: '1', title: 'Changes to frost damage', body: 'Frost damage reduced by 15%.', date: 1 }
const copy = { title: 'Урон от магии льда снизили', description: 'Заклинания наносят на 15% меньше урона.', highlights: [] }
const render = d => renderStory(item, d)
function model(...replies) {
  const calls = []
  return { calls, async run(_, request) {
    calls.push(request)
    return replies.shift()
  } }
}
const ok = { verdict: 'OK' }

test('editor receives rendered prose and a rejected digit cannot be approved by OK or EDIT', async () => {
  const fake = { ...copy, description: 'Урон снизился на 81%.' }
  for (const response of [ok, { ...fake, verdict: 'EDIT' }, { verdict: 'HOLD' }]) {
    const ai = model(fake, response)
    await assert.rejects(editStory({ ai, item, render }), { code: 'HOLD' })
    assert.match(JSON.parse(ai.calls[1].messages[1].content).visible, /81%/)
  }
  const ai = model(fake, { ...copy, verdict: 'EDIT' })
  assert.deepEqual(await editStory({ ai, item, render }), copy)
  assert.deepEqual(ai.calls.map(c => c.review), [false, true])
})

test('the writer and reviewer receive the same raid names for ordinary news', async () => {
  const ai = model(copy, ok)
  await editStory({ ai, item: { ...item, title: 'Barrow Deeps' }, render })
  for (const call of ai.calls) assert.match(JSON.parse(call.messages[1].content).focus, /Обитель/)
})

test('proper names containing the are valid, untranslated sentences and repeated leads are not', async () => {
  const named = { ...copy, highlights: ['У Khalith the Dreadspinner изменилась сила заклинаний.'] }
  assert.deepEqual(await editStory({ ai: model(named, ok), item, render }), named)
  for (const bad of ['Урон increased by 15%.', copy.title, '@everyone Внимание, ледяная магия.']) {
    await assert.rejects(editStory({ item, render, ai: model({ ...copy, highlights: [bad] }, ok) }), { code: 'HOLD' })
  }
})

test('patch editor sees the actual formatted text, rejects row loss or reversed values', async () => {
  const input = { title: 'Хотфикс', sections: [{ key: 'mage', title: 'Маг', lines: ['Урон вырос с 20 до 30 ед.'] }] }
  const ai = model({ lines: ['Маг', 'Урон вырос с 20 до 30 ед.'] }, ok)
  assert.deepEqual((await editPatch({ ai, input })).sections, input.sections)
  assert.match(JSON.parse(ai.calls[1].messages[1].content).visible, /Урон вырос/)
  for (const lines of [['Маг'], ['Маг', 'Урон вырос с 30 до 20 ед.'], ['Маг', 'Mana increased from 20 to 30.']]) {
    await assert.rejects(editPatch({ ai: model({ lines }, ok), input }), { code: 'HOLD' })
  }
})

test('budget and schema are shared by both roles without an outbound Discord operation', async () => {
  const values = new Map()
  const storage = { get: k => values.get(k), put: (k, v) => values.set(k, v), transaction: fn => fn(storage) }
  const names = []
  const ai = newsAI({ NEWS_AI_PROVIDER: 'sol', AI_EDITOR: 'true', OPENAI_API_KEY: 'test-only' }, storage, async (url, opts) => {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    const body = JSON.parse(opts.body)
    names.push(body.text.format.name)
    const data = names.length === 1 ? copy : { ...ok, title: '', description: '', highlights: [] }
    return Response.json({ status: 'completed', usage: { input_tokens: 200, output_tokens: 100 },
      output: [{ type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(data) }] }] })
  })
  const result = await replayBatch({ ai, storage, input: { kind: 'news', item } })
  assert.deepEqual(result.digest, copy)
  assert.deepEqual(names, ['news_author', 'news_editor'])
  assert.equal(result.available, 4996000)
  assert.deepEqual([...values.keys()], ['sol-cost-v1'])
})

test('only a verified matching official post can supply a split damage correction', async () => {
  const url = 'https://us.forums.blizzard.com/en/wow/t/123/12'
  const text = '<p>Stalagmite Upheaval’s single target damage reduced by 10%.</p><p>Stalagmite Upheaval’s AOE target damage reduced by 10%.</p>'
  const get = staff => async () => Response.json({ post_stream: { posts: [{ topic_id: 123, post_number: 12, staff, post_type: 1, cooked: text }] } })
  assert.equal(await reference(url.replace('us.', 'evil.'), assert.fail), undefined)
  assert.equal(await reference(url, get(false)), undefined)
  const official = await reference(url, get(true))
  assert.equal(authorityFor(official.replace('10%', '11%')), undefined)
  const sections = [{ key: 'raids', lines: ['Chillhowl: урон от «Сталагмитового сдвига» снижен на 17–20%.', 'Другой босс наносит на 20% меньше урона.'] }]
  const [fixed] = reconcile(sections, authorityFor(official))
  assert.match(fixed.lines[0], /10%/)
  assert.equal(fixed.lines[1], sections[0].lines[1])
})

test('an inventory becomes counts while a numeric effect and an unrelated section survive', () => {
  const line = 'Данные игры · Измененное оружие и доспехи: Клинок'
  const rows = [...Array(30).fill(line), line + ' +25%']
  const [items, raids] = inventory([{ key: 'items', lines: rows }, { key: 'raids', lines: rows }])
  assert.equal(items.lines.length, 2)
  assert.match(items.lines[0], /30/)
  assert.equal(items.lines[1], rows.at(-1))
  assert.deepEqual(raids.lines, rows)
})

test('retry guidance changes the assignment without relaxing the numeric checks', async () => {
  const author = model(copy, ok)
  await editStory({ ai: author, item: { ...item, failures: 1 }, render })
  assert.match(JSON.parse(author.calls[0].messages[1].content).retry, /спорное имя/)
  const input = { retry: true, title: 'Хотфикс', sections: [
    { key: 'mage', title: 'Маг', lines: ['Урон вырос с 20 до 30 ед.'] },
  ] }
  const ai = model({ lines: ['Маг', 'Урон вырос с 20 до 40 ед.'] }, ok)
  await assert.rejects(editPatch({ ai, input }), { code: 'HOLD' })
  assert.match(JSON.parse(ai.calls[0].messages[1].content).guidance, /порядок чисел/)
})

test('client sync keeps the prior server change distinct from a new item change', () => {
  const note = 'Данные игры · Ни один предмет не изменился. Клиент теперь содержит исправления сервера.'
  const line = 'Данные игры · Измененное оружие и доспехи: Перчатки'
  const [section] = inventory([{ key: 'items', lines: [note, ...Array(18).fill(line)] }])
  assert.match(section.lines[0], /Перенесено в клиент.*18/)
  assert.equal(section.lines[1], note)
})

test('a long patch can be reviewed in smaller groups and resumed without losing or repeating lines', async () => {
  const lines = Array.from({ length: 42 }, (_, i) => 'Награда за задание выросла до ' + (i + 1) + ' монет.')
  const input = { retry: true, split: true, title: 'Хотфикс', sections: [{ key: 'general', title: 'Задания', lines }] }
  const storage = new Map()
  storage.put = storage.set
  let drafts = 0
  const ai = { async run(_, request) {
    if (request.review) return ok
    const { rows } = JSON.parse(request.messages[1].content)
    assert.ok(rows.length <= 18)
    drafts++
    return { lines: rows }
  } }
  await assert.rejects(editPatch({ ai, input, storage }), { code: 'PROGRESS' })
  assert.equal(drafts, 2)
  assert.deepEqual((await editPatch({ ai, input, storage })).sections, input.sections)
  assert.equal(drafts, 3)
  assert.equal(storage.size, 0)
})
