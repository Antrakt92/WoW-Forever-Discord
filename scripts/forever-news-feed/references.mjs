import { officialPostKey } from '../forever-patch-feed/official.mjs'

// Both channels resolve the same exact Blizzard reply; never use the latest
// reply in a thread or substitute a search result for a missing reference.
export async function reference(url, transport = fetch) {
  const key = officialPostKey(url)
  if (!key) return
  const [topic, post] = key.split(':').map(Number)
  const response = await transport('https://us.forums.blizzard.com/en/wow/t/' + topic + '/' + post + '.json',
    { signal: AbortSignal.timeout(9000), redirect: 'manual' })
  if (!response.ok || Number(response.headers.get('content-length')) > 2_000_000) throw Error('Blizzard unavailable')
  const data = await response.json()
  const row = data?.post_stream?.posts?.find(p => p.topic_id === topic && p.post_number === post)
  if (!row?.staff || row.post_type !== 1 || typeof row.cooked !== 'string') return
  const text = row.cooked.replace(/<blockquote\b[^>]*>[\s\S]*?<\/blockquote>/gi, '')
    .replace(/<\/(?:p|li|h\d)>|<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
  if (text && text.length <= 11000) return text
}
