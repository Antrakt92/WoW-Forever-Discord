import assert from 'node:assert/strict'
import test from 'node:test'
import { FEED, SITE, NOTES } from '../forever-patch-feed/format.mjs'

const date = 'Tue, 01 Dec 2026 12:00:00 GMT'
const anchor = 'hotfix-2026-12-01'
const news = `<rss><channel><item><title>News</title><link>https://www.wowhead.com/news=3101/story</link>
  <pubDate>${date}</pubDate></item></channel></rss>`
const feed = `<rss><channel><item><guid>foreverchanges-${anchor}</guid><title>Хотфикс</title>
  <link>${SITE}${NOTES}#${anchor}</link><pubDate>${date}</pubDate></item></channel></rss>`
const article = `<li id="${anchor}"><div class="bt-build-id"></div><div class="bt-build-body">
  <section data-topic="items"><h3>Предметы</h3><ul><li>Обновили сияние.</li></ul></section></div></li>`

function book(classSlug, ru) {
  const spell = { id: classSlug + '-ability', icon: 'spell_ice_lament', name: ru ? 'Навык' : 'Ability',
    ranks: [{ forever: { spell_id: 11426 } }] }
  const props = { classSlug, book: { tabs: [{ spells: [spell] }] } }
  const model = '50:' + JSON.stringify(['$', '$L78', null, props]) + '\n'
  return '<script>self.__next_f.push(' + JSON.stringify([1, model]) + ')</script>'
}

// Stub every request before loading the command. No URL falls through to the network.
async function run(t, { stories = news, patches = feed, page = () => article } = {}) {
  const requests = []
  t.mock.method(console, 'log', () => {})
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(url)
    assert.equal(options.redirect, 'manual')
    assert.equal(options.method ?? 'GET', 'GET')
    if (url === 'https://www.wowhead.com/news/rss/forever') return new Response(stories)
    if (url === FEED) return new Response(patches)
    if (url === SITE + NOTES) return new Response(page(1))
    if (url.startsWith(SITE + NOTES + '/page/')) return new Response(page(Number(url.split('/').at(-1))))
    const match = /^https:\/\/foreverchanges\.pro\/(ru\/)?spellbook\/([a-z]+)$/.exec(url)
    if (match) return new Response(book(match[2], match[1]))
    assert.fail('Unexpected source request')
  })
  await import('../check-sources.mjs?case=' + encodeURIComponent(t.name))
  return requests
}

test('rejects a Wowhead feed containing only future news', async t => {
  const future = new Date(Date.now() + 2 * 3600000).toUTCString()
  await assert.rejects(run(t, { stories: news.replace(date, future) }), /Invalid Wowhead RSS item/)
})

test('rejects an untranslated paragraph even when both headings are Russian', async t => {
  const page = () => article.replace('Обновили сияние.', 'Damage has been doubled.')
  await assert.rejects(run(t, { page }), /Russian translation/)
})

test('rejects oversized Wowhead RSS before parsing', async t => {
  await assert.rejects(run(t, { stories: news + ' '.repeat(512 * 1024) }), /Wowhead RSS exceeds size limit/)
})

test('rejects oversized ForeverChanges RSS before parsing', async t => {
  await assert.rejects(run(t, { patches: feed + ' '.repeat(512 * 1024) }), /source size limit/)
})

test('rejects oversized ForeverChanges pages before rendering', async t => {
  await assert.rejects(run(t, { page: () => article + ' '.repeat(3 * 1024 * 1024) }), /source size limit/)
})

test('rejects invalid UTF-8 even in unused ForeverChanges feed fields', async t => {
  const patches = Buffer.from(feed.replace('<channel>', '<channel><description>!</description>'))
  patches[patches.indexOf('!')] = 255
  await assert.rejects(run(t, { patches }), { code: 'ERR_ENCODING_INVALID_ENCODED_DATA' })
})

test('identifies the bad patch entry and reason', async t => {
  await assert.rejects(run(t, { patches: feed.replace(date, 'not a date') }), /item 1: invalid-item/)
})

test('can inspect all 24 archive pages even when their sum exceeds one scheduled run budget', async t => {
  const padding = ' '.repeat(530000)
  const requests = await run(t, { page: n => (n === 24 ? article : article.replace(anchor, 'other')) + padding })
  assert.ok(requests.includes(SITE + NOTES + '/page/24'))
  assert.equal(requests.filter(url => url.includes('/spellbook/')).length, 18)
})

test('stops at the archive limit if an article cannot be found', async t => {
  const page = n => {
    assert.ok(n <= 24)
    return article.replace(anchor, 'other')
  }
  await assert.rejects(run(t, { page }), /Unmatched patch anchors/)
})
