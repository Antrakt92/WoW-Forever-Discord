import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { russianArticle } from './forever-patch-feed/russian.mjs'
import { sourceItems } from './forever-news-feed/worker.mjs'
import { FEED, SITE, NOTES, readFeed, articleIndex, extractArticle, readArticle, formatPatch } from './forever-patch-feed/format.mjs'
import { sourceReader, MAX_RSS_BYTES, MAX_SOURCE_PAGE_BYTES } from './forever-patch-feed/worker.mjs'
import { collectSpellbook } from './forever-spell-icons/spellbook.mjs'

// Explicit live check only. No Cloudflare bindings, model calls, storage or Discord requests.
async function read(url, limit) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: 'manual' })
  assert.ok(response.ok, url + ' HTTP ' + response.status)
  // Each response has the Worker's byte and UTF-8 limits. An archive check
  // can span more pages than the budget for a single scheduled run.
  return sourceReader()(response, limit)
}

const stories = await sourceItems(fetch, Date.now())
console.log('Wowhead', { stories: stories.length, images: stories.filter(item => item.image).length })

const entries = readFeed(await read(FEED, MAX_RSS_BYTES), {
  onIssue: ({ ordinal, reason }) => assert.fail(`ForeverChanges item ${ordinal}: ${reason}`),
})
const remaining = new Set(entries)
let messages = 0
for (let page = 1; remaining.size && page <= 24; page++) {
  const html = await read(SITE + NOTES + (page === 1 ? '' : '/page/' + page), MAX_SOURCE_PAGE_BYTES)
  const index = articleIndex(html)
  for (const entry of remaining) {
    if (!index.has(entry.anchor)) continue
    const story = readArticle(extractArticle(html, index.get(entry.anchor)))
    const translated = await russianArticle(entry, story,
      lines => createHash('sha256').update(JSON.stringify(lines)).digest('hex'))
    assert.ok(translated, 'Waiting for Russian translation: ' + entry.guid)
    const cards = formatPatch(entry, translated, Infinity, true)
    assert.ok(cards.length, entry.guid)
    for (const { embeds, allowed_mentions, flags } of cards) {
      assert.deepEqual(allowed_mentions.parse, [])
      assert.ok(flags & 4096)
      assert.ok(embeds.length > 0 && embeds.length <= 10, entry.guid)
      let total = 0
      for (const embed of embeds) {
        const fields = [embed.title, embed.description, embed.author?.name, embed.footer?.text]
        for (const [i, text] of fields.entries()) {
          if (!text) continue
          assert.ok(text.length <= [256, 4096, 256, 2048][i], entry.guid)
          assert.doesNotMatch(text, /\uFFFD/u, entry.guid)
          total += text.length
        }
      }
      assert.ok(total <= 6000, entry.guid)
    }
    messages += cards.length
    remaining.delete(entry)
  }
}
assert.equal(remaining.size, 0, 'Unmatched patch anchors: ' + [...remaining].map(e => e.anchor).join(', '))
console.log('ForeverChanges', { patches: entries.length, messages })

for (const name of ['mage', 'priest', 'warlock', 'hunter', 'warrior', 'rogue', 'druid', 'paladin', 'shaman']) {
  const spells = await collectSpellbook(name)
  assert.ok(spells.length, 'Empty bilingual spellbook for ' + name)
  console.log(name, spells.length)
}
