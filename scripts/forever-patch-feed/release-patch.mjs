import { reconcile } from '../forever-news-feed/reconcile.mjs'
import { proof, refuse, size, sweep } from '../forever-news-feed/proof.mjs'

// Large articles are already checked section by section against the original.
// Prefer complete evidence. If it won't fit, rank intact lines by visible terms.
function evidence(rows, view) {
  const capacity = 50500 - size(view)
  if (capacity < 1000) refuse()
  if (size(rows) <= capacity) return { rows }
  const terms = s => new Set(s.toLowerCase().match(/[\p{L}]{5,}|\d+(?:[.,]\d+)?%?/gu))
  const visible = terms(JSON.stringify(view))
  const ranked = rows.map((line, i) => ({ line, i,
    score: [...terms(line)].filter(t => visible.has(t)).length }))
  let left = capacity
  const kept = []
  for (const row of ranked.sort((a,b) => b.score - a.score)) {
    if (size(row.line) + 1 > left) continue
    left -= size(row.line) + 1
    kept.push(row)
  }
  if (!kept.length) refuse()
  return { excerpt: true, rows: kept.sort((a,b) => a.i - b.i).map(r => r.line) }
}

export async function reviewPatchDelivery({ env, store, entry, article, source, payloads, emojis }) {
  if (!payloads.length || !env.NEWS_EDITOR?.fetch) refuse()
  await sweep(store)
  const rows = source && reconcile(source.sections, article.reviewAuthority).flatMap(s => [s.title, ...s.lines])
  const revision = article.editorHash ?? [entry.title, entry.guid, rows]
  const deferred = new Error('Review continues next cycle')
  let calls = 0
  async function request(input, reserve) {
    if (calls >= 2) throw deferred
    await reserve()
    calls++
    const response = await env.NEWS_EDITOR.fetch('https://editor.internal/final', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    })
    if (!response.ok) refuse()
    return response.json()
  }
  const options = { storage: store, revision, emojis, request }
  const approved = []
  try {
    for (const [i, card] of payloads.entries()) {
      const [result] = await proof({ ...options, kind: 'patch', cards: [card],
        material: view => rows && { view, title: entry.title, part: i+1, parts: payloads.length, ...evidence(rows, view) } })
      approved.push(result)
    }
    if (approved.length > 1) {
      await proof({ ...options, kind: 'overview', cards: approved, readonly: true,
        material: view => {
          if (!rows) return
          if (size(view) > 40000) {
            const limit = Math.floor(30000 / view.flat().length)
            view = view.map(part => part.map(e => ({ section: e.section, title: e.title,
              excerpt: e.description?.slice(0, Math.floor(limit / 2)) })))
          }
          return { view, title: entry.title, ...evidence(rows, view) }
        } })
    }
    return approved
  } catch (error) {
    if (error === deferred) return null
    throw error
  }
}
