import assert from 'node:assert/strict'
import test from 'node:test'
import { FEED, SITE, NOTES } from './format.mjs'
import { sync } from './worker.mjs'

const start = '2026-12-01T12:00:00Z'
const anchor = 'hotfix-2026-12-01'
const hook = 'https://discord.com/api/v10/webhooks/123456789/local-test'

function fixture() {
  const rows = new Map()
  const store = {
    get: key => structuredClone(rows.get(key)),
    put(key, value) {
      for (const [k, v] of Object.entries(typeof key === 'string' ? { [key]: value } : key)) {
        rows.set(k, structuredClone(v))
      }
    },
    delete: key => rows.delete(key),
    list: ({ prefix, startAfter, limit }) => structuredClone(new Map([...rows]
      .filter(([k]) => k.startsWith(prefix) && (!startAfter || k > startAfter)).sort().slice(0, limit))),
  }
  const events = []
  const data = { amount: 25, verdict: 'OK' }
  const env = {
    DISCORD_WEBHOOK: hook, DISCORD_CHANNEL_ID: '101', PUBLISH_SINCE: start,
    EDITORIAL_V2_SINCE: start, FINAL_REVIEW_SINCE: start,
    NEWS_EDITOR: { fetch(url, options) {
      const request = JSON.parse(options.body)
      if (url === 'https://editor.internal/patch') {
        events.push('draft')
        return Response.json({ sections: request.sections })
      }
      assert.equal(url, 'https://editor.internal/final')
      events.push('review')
      if (!data.official) assert.ok(options.body.includes(data.amount + '%'))
      return Response.json({ verdict: data.verdict, edits: [] })
    } },
  }
  function fetcher(url, options) {
    if (url === FEED) return new Response(`<rss><channel><item><title>Хотфикс, 1 декабря 2026 г.</title>
      <guid isPermaLink="false">foreverchanges-${anchor}</guid><link>${SITE}${NOTES}#${anchor}</link>
      <pubDate>Tue, 01 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>`)
    if (url === SITE + NOTES) return new Response(`<ol><li id="${anchor}"><div class="bt-build-id"></div>
      <div class="bt-build-body"><section data-class="mage"><h3>Маг</h3>
      <ul class="pn-live-lines"><li>Эффект действует на ${data.amount}% дольше.</li></ul></section></div></li></ol>`)
    if (url === 'https://us.forums.blizzard.com/en/wow/t/2403040/last.json') {
      return Response.json({ id: 2403040, post_stream: { stream: [31279005], posts: [{
        id: 31279005, topic_id: 2403040, post_number: 23, staff: true, post_type: 1,
        primary_group_name: 'community-manager', created_at: '2026-12-11T02:13:30.019Z',
        updated_at: '2026-12-11T02:13:30.019Z', cooked: '<p><strong>December 10, 2026</strong></p>',
      }] } })
    }
    assert.ok(url.startsWith(hook))
    if (options.method === 'GET') return Response.json({ id: '123456789', channel_id: '101' })
    events.push(options.method)
    if (options.method === 'PATCH') return new Response(null, { status: 204 })
    return Response.json({ id: '12345678901', webhook_id: '123456789', channel_id: '101',
      embeds: JSON.parse(options.body).embeds })
  }
  return { data, events, rows, run: (config = {}, now = Date.parse(start) + 60000) =>
    sync({ ...env, ...config }, store, fetcher, now) }
}

test('new patches and edits must pass final review, unchanged polls skip both steps', async () => {
  const { run, data, events } = fixture()
  assert.equal(await run(), 1)
  assert.equal(await run(), 0)
  data.amount = 30
  assert.equal(await run(), 1)
  assert.deepEqual(events, ['draft', 'review', 'POST', 'draft', 'review', 'PATCH'])
})

test('final rejection occurs before writing a pending receipt or sending a patch', async () => {
  const { run, data, events, rows } = fixture()
  data.verdict = 'HOLD'
  await assert.rejects(run())
  assert.deepEqual(events, ['draft', 'review'])
  assert.equal(rows.has('patch:foreverchanges-' + anchor), false)
})

test('pre-cutover revisions keep their route, invalid cutovers stop before delivery', async () => {
  const { run, events } = fixture()
  await assert.rejects(run({ FINAL_REVIEW_SINCE: 'invalid' }), /FINAL_REVIEW_SINCE/)
  assert.equal(await run({ FINAL_REVIEW_SINCE: '2026-12-02T00:00:00Z' }), 1)
  assert.deepEqual(events, ['draft', 'POST'])
})

test('a separate official hotfix cannot bypass the final review', async () => {
  const { run, data, events } = fixture()
  data.official = true
  data.verdict = 'HOLD'
  const since = '2026-12-11T00:00:00Z'
  await assert.rejects(run({ PUBLISH_SINCE: since, BLIZZARD_PUBLISH_SINCE: since, FINAL_REVIEW_SINCE: since },
    Date.parse('2026-12-11T03:00:00Z')))
  assert.deepEqual(events, ['review'])
})
