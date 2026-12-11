const ORIGIN = 'https://us.forums.blizzard.com'
const TOPIC_ID = 2403040
const HOTFIX_CATEGORY = 352
const RAID_CATEGORY = 347
const ROLLING_DISCOVERY = `${ORIGIN}/en/wow/c/wow-forever/wow-forever-bug-report/${HOTFIX_CATEGORY}/l/latest.json`
const RAID_DISCOVERY = `${ORIGIN}/en/wow/search.json?q=${encodeURIComponent('in:title "WoW Forever Raid Adjustments" category:347 order:latest')}`
const MAX_DISCOVERED_ROLLING = 2
const MAX_KNOWN_ROLLING = 3
const MAX_DISCOVERED_RAID = 3
const MAX_STREAM_IDS = 10000
const MAX_BACKFILL_REQUESTS = 4
const BACKFILL_BATCH_SIZE = 10
const MAX_MECHANICS = 96
const DAY = 86400_000

const months = new Map([
  ['January', 'января'], ['February', 'февраля'], ['March', 'марта'],
  ['April', 'апреля'], ['May', 'мая'], ['June', 'июня'],
  ['July', 'июля'], ['August', 'августа'], ['September', 'сентября'],
  ['October', 'октября'], ['November', 'ноября'], ['December', 'декабря'],
])
const monthNames = [...months.keys()]
const sectionLabels = new Map([
  ['Classes', 'классы'], ['Dungeons', 'подземелья'], ['Raids', 'рейды'],
  ['Dungeons and Raids', 'подземелья и рейды'], ['Items', 'предметы'],
  ['Items and Spells', 'предметы и заклинания'], ['Professions', 'профессии'],
  ['Player versus Player', 'PvP'], ['PvP', 'PvP'], ['Quests', 'задания'],
])

const positiveInt = value => Number.isSafeInteger(value) && value > 0
const topicUrl = id => `${ORIGIN}/en/wow/t/${id}`
const trustedPost = post => post.staff === true && post.primary_group_name === 'community-manager' && post.post_type === 1

export function isOfficialGuid(value) {
  const match = typeof value === 'string' && /^blizzard-hotfix-([1-9]\d{0,15})-([1-9]\d{0,15})$/.exec(value)
  return Boolean(match && match[0] === value && match.slice(1).every(part => positiveInt(Number(part))))
}

export function officialPostKey(value) {
  if (typeof value !== 'string' || value.length > 2000) return undefined
  let url
  try { url = new URL(value) } catch { return undefined }
  if (url.origin !== ORIGIN || url.username || url.password || url.search || url.hash) return undefined
  const path = /^\/en\/wow\/t\/(?:[\w-]+\/)?([1-9]\d{0,15})\/([1-9]\d{0,15})\/?$/.exec(url.pathname)
  return path && path.slice(1).every(part => positiveInt(Number(part))) ? `${path[1]}:${path[2]}` : undefined
}

function publishedAt(value) {
  const parts = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/.exec(value)
  if (!parts || parts[0] !== value) return NaN
  const iso = `${parts[1]}.${(parts[2] ?? '').padEnd(3, '0')}Z`
  const time = Date.parse(iso)
  return Number.isFinite(time) && new Date(time).toISOString() === iso ? time : NaN
}

function calendar(monthName, dayText, year) {
  const day = Number(dayText)
  const month = monthNames.indexOf(monthName)
  if (month < 0) return undefined
  const date = new Date(Date.UTC(year, month, day))
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return undefined
  return { display: `${day} ${months.get(monthName)} ${year}`, day: date.toISOString().slice(0, 10), date: date.getTime() }
}

const headingDate = '<p>\\s*<strong>([A-Z][a-z]+) ([1-9]\\d?), (\\d{4})<\\/strong>\\s*<\\/p>'
const rollingTitle = /^WoW: Forever Hotfixes(?:\s*[-–—]\s*([A-Z][a-z]+) ([1-9]\d?), (\d{4}))?$/u
const raidTitle = /^WoW:? Forever Raid Adjustments\s*[-–—]\s*([A-Z][a-z]+) ([1-9]\d?)(?:, (\d{4}))?$/u
const calendarMatch = match => match && calendar(match[1], match[2], Number(match[3]))

function publishedRaidDay(title, date) {
  const match = typeof title === 'string' && raidTitle.exec(title)
  if (!match) return undefined
  const utcYear = new Date(date).getUTCFullYear()
  for (const year of match[3] ? [Number(match[3])] : [utcYear, utcYear - 1, utcYear + 1]) {
    const calendarDay = calendar(match[1], match[2], year)
    if (calendarDay && Math.abs(calendarDay.date - date) < 2 * DAY) return calendarDay
  }
}

function releaseDay(post, date, kind, title) {
  if (kind === 'standalone') return publishedRaidDay(title, date)
  if (post.post_number !== 1) return calendarMatch(new RegExp(`^\\s*${headingDate}`, 'u').exec(post.cooked))
  const headings = [...post.cooked.matchAll(new RegExp(headingDate, 'gu'))]
  const declared = headings.length === 1 && calendarMatch(headings[0])
  const topicDay = typeof title === 'string' && calendarMatch(rollingTitle.exec(title))
  // A dated new topic can start with one release instead of a mutable index.
  return declared && topicDay?.day === declared.day && Math.abs(declared.date - date) < 2 * DAY ? declared : undefined
}

function normalizeMechanic(html) {
  return html.replace(/<[^>]+>/gu, ' ').replace(/&(?:nbsp|#160);/gu, ' ')
    .replace(/&amp;/gu, '&').replace(/&(?:quot|#34);/gu, '"').replace(/&(?:apos|#39);/gu, "'")
    .replace(/[’‘]/gu, "'").replace(/[—–]/gu, '-').replace(/\s+/gu, ' ').trim().toLowerCase().replace(/\.$/u, '')
}

async function extractMechanics(html) {
  if (/<(?:aside|blockquote|script|style|table|details)(?=[\s>])/iu.test(html)) return []
  const tokens = /<strong>([^<>]+)<\/strong>\s*<\/p>|<(\/?)(ol|ul|li)\b[^>]*>/giu
  const items = []
  const values = new Set()
  let heading = ''
  let depth = 0
  for (const token of html.matchAll(tokens)) {
    if (token[1]) {
      if (items.length) return []
      const value = normalizeMechanic(token[1])
      heading = /^(?:dungeons(?: and raids)?|raids|[a-z]+ \d+, \d{4})$/u.test(value) ? '' : value
      continue
    }
    const closing = Boolean(token[2])
    const tag = token[3].toLowerCase()
    const parent = items.at(-1)
    if (tag !== 'li') {
      if (!closing) {
        if (parent) {
          const label = /^\s*<strong>([^<>]+)<\/strong>\s*$/iu.exec(html.slice(parent.start, token.index))
          if (!label || parent.label) return []
          parent.label = normalizeMechanic(label[1])
        }
        depth++
      } else if (--depth < 0) return []
      continue
    }
    if (!closing) {
      if (depth < 1 || (parent && !parent.label)) return []
      items.push({ start: token.index + token[0].length })
      continue
    }
    if (!parent) return []
    items.pop()
    if (parent.label) continue
    const value = normalizeMechanic(html.slice(parent.start, token.index))
    if (!value || /^developers?' notes?:\s/u.test(value)) continue
    const scope = [heading, ...items.map(item => item.label)].filter(Boolean)
    if (!scope.length || value.length > 2000) return []
    values.add(JSON.stringify([...scope, value]))
    if (values.size > MAX_MECHANICS) return []
  }
  if (depth || items.length) return []
  // Official notes can contain gameplay changes in plain paragraphs as well as lists.
  for (const paragraph of html.matchAll(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/giu)) {
    const raw = paragraph[1]
    const heading = /^(.*?)(?:<strong>([^<>]+)<\/strong>)\s*$/isu.exec(raw)
    const prefix = heading?.[1].trim()
    const label = heading && normalizeMechanic(heading[2])
    const section = heading && [...sectionLabels.keys()].some(name => name.toLowerCase() === label)
    const headingBeforeList = /^\s*<(?:ul|ol)\b/iu.test(html.slice(paragraph.index + paragraph[0].length))
    const structural = heading && (!prefix || /<br\s*\/?>$/iu.test(prefix)) &&
      (headingBeforeList || !prefix && (section || /^[a-z]+ \d+, \d{4}$/u.test(label)))
    const value = normalizeMechanic(structural ? prefix : raw)
    if (!value || value === 'these are live') continue
    if (value.length > 2000) return []
    values.add(JSON.stringify(['paragraph', value]))
    if (values.size > MAX_MECHANICS) return []
  }
  const encoder = new TextEncoder()
  const digests = await Promise.all([...values].map(async value => {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
    return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
  }))
  return digests.sort()
}

export function mechanicsCovered(candidate, delivered) {
  if (!Array.isArray(candidate) || !Array.isArray(delivered) ||
      candidate.length < 2 || candidate.length > MAX_MECHANICS || delivered.length > MAX_MECHANICS) return false
  const hash = value => typeof value === 'string' && value.length === 64 && /^[\da-f]+$/u.test(value)
  if (!candidate.every(hash) || !delivered.every(hash)) return false
  const known = new Set(delivered)
  return new Set(candidate).size === candidate.length && candidate.every(value => known.has(value))
}

async function toEntry(post, date, topicId, kind, title, extended) {
  if (typeof post.cooked !== 'string') return undefined
  const editorial = releaseDay(post, date, kind, title)
  if (!editorial) return undefined

  const updatedAt = publishedAt(post.updated_at)
  if (!Number.isFinite(updatedAt) || updatedAt < date) return undefined
  const labels = new Set()
  for (const match of post.cooked.matchAll(/<strong>([^<>]+)<\/strong>\s*<\/p>/gu)) {
    const label = sectionLabels.get(match[1]) ?? (kind === 'standalone' &&
      /^[A-Z][A-Za-z'’ -]{2,45}$/u.test(match[1]) ? match[1] : undefined)
    if (label) labels.add(label)
  }
  const { id: postId, post_number: postNumber } = post
  const label = kind === 'standalone' ? 'Изменения рейдов Blizzard' : 'Хотфикс Blizzard'
  return {
    guid: `blizzard-hotfix-${topicId}-${postId}`,
    topicId,
    postId,
    postNumber,
    date,
    title: `${label} · ${editorial.display}`,
    link: `${topicUrl(topicId)}/${postNumber}`,
    updatedAt,
    summary: labels.size ? `Разделы в оригинале: ${[...labels].join(', ')}.` : undefined,
    ...(extended && { kind, editorialDay: editorial.day, mechanics: await extractMechanics(post.cooked) }),
  }
}

function addPosts(posts, allowed, byId, topicId) {
  if (!Array.isArray(posts)) throw new Error('Blizzard post list is missing')
  for (const post of posts) {
    if (!post || post.topic_id !== topicId || !allowed.has(post.id) ||
        !positiveInt(post.post_number) || byId.has(post.id)) {
      throw new Error('Blizzard post list has unexpected identities')
    }
    byId.set(post.id, post)
  }
}

async function readRolling(loadJson, topicId, { since, before, onIssue, extended }) {
  const url = topicUrl(topicId)
  const topic = await loadJson(`${url}/last.json`)
  const stream = topic?.post_stream?.stream
  if (topic?.id !== topicId || (extended && topic.category_id !== HOTFIX_CATEGORY) ||
      !Array.isArray(stream) || !stream.length ||
      stream.length > MAX_STREAM_IDS || !stream.every(positiveInt)) {
    throw new Error('Blizzard hotfix topic has an invalid post stream')
  }
  const streamIds = new Set(stream)
  if (streamIds.size !== stream.length) throw new Error('Blizzard hotfix stream repeats a post ID')
  const byId = new Map()
  addPosts(topic.post_stream.posts, streamIds, byId, topicId)

  const entries = []
  let requests = 0
  let previousDate = Infinity
  let previousNumber = Infinity
  // Discourse's last page omits older rows even though its stream lists their IDs.
  for (let index = stream.length - 1; index >= 0; index--) {
    const id = stream[index]
    if (!byId.has(id)) {
      if (requests >= MAX_BACKFILL_REQUESTS) throw new Error('Blizzard lookback exceeded the post fetch budget')
      requests++
      const missing = []
      for (let next = index; next >= 0 && missing.length < BACKFILL_BATCH_SIZE && !byId.has(stream[next]); next--) {
        missing.push(stream[next])
      }
      const params = new URLSearchParams(missing.map(postId => ['post_ids[]', String(postId)]))
      const page = await loadJson(`${url}/posts.json?${params}`)
      addPosts(page?.post_stream?.posts, new Set(missing), byId, topicId)
      if (missing.some(postId => !byId.has(postId))) throw new Error('Blizzard omitted requested posts')
    }

    const post = byId.get(id)
    const date = publishedAt(post.created_at)
    if (!Number.isFinite(date) || date > previousDate || post.post_number >= previousNumber) {
      throw new Error('Blizzard hotfix posts are out of publication order')
    }
    if (date < since) break
    previousDate = date
    previousNumber = post.post_number
    if (date >= before || (topicId === TOPIC_ID && post.post_number === 1) || !trustedPost(post)) continue
    const entry = await toEntry(post, date, topicId, 'rolling', topic.title, extended)
    if (entry) entries.push(entry)
    else if (post.post_number === 1) continue
    else if (onIssue) onIssue({ postId: id, postNumber: post.post_number, reason: 'invalid-official-hotfix',
      ...(extended && { topicId }) })
    else throw new Error(`Blizzard post ${post.post_number} has no verified hotfix heading`)
  }

  return entries.reverse()
}

function candidateTopics(topics, { category, title, max, pinned = false }) {
  if (!Array.isArray(topics)) throw new Error('Blizzard discovery list is missing')
  const ids = new Set()
  for (const item of topics) {
    if (!item || item.category_id !== category || !positiveInt(item.id) || ids.has(item.id) ||
        (pinned && item.pinned !== true) || typeof item.title !== 'string' || !title.test(item.title)) continue
    ids.add(item.id)
    if (ids.size >= max) break
  }
  return [...ids]
}

async function verifiedTopicStart(loadJson, id, category, title) {
  const topic = await loadJson(`${topicUrl(id)}/1.json`)
  if (topic?.id !== id || topic.category_id !== category || typeof topic.title !== 'string' || !title.test(topic.title) ||
      !Array.isArray(topic.post_stream?.posts)) throw new Error('Unexpected Blizzard discovery topic metadata')
  const posts = topic.post_stream.posts.filter(post => post?.post_number === 1)
  if (posts.length !== 1 || posts[0].topic_id !== id || !positiveInt(posts[0].id)) {
    throw new Error('Blizzard discovery did not return a valid first post')
  }
  if (trustedPost(posts[0])) return { title: topic.title, post: posts[0] }
}

export async function readOfficialHotfixes(loadJson, {
  since, before = Infinity, onIssue, discover = false, standaloneSince, knownTopicIds = [], onTopics, onDiscoveryIssue,
} = {}) {
  if (!Number.isFinite(since) || since < 0 || typeof before !== 'number' || !(before > since) ||
      (standaloneSince !== undefined && (!Number.isFinite(standaloneSince) || standaloneSince < 0))) {
    throw new Error('Set a valid Blizzard publication window')
  }
  const extended = discover || standaloneSince !== undefined
  const options = { since, before, onIssue, extended }
  if (!extended) return readRolling(loadJson, TOPIC_ID, options)

  const attempt = async (source, load, topicId) => {
    try { return await load() } catch (error) {
      if (!onDiscoveryIssue) throw error
      onDiscoveryIssue({ source, ...(topicId && { topicId }), reason: error.message })
    }
  }
  const entries = await attempt('rolling-topic', () => readRolling(loadJson, TOPIC_ID, options), TOPIC_ID) ?? []
  const replacementIds = new Set(knownTopicIds.filter(positiveInt).filter(id => id !== TOPIC_ID).slice(0, MAX_KNOWN_ROLLING))
  if (discover) {
    const listed = await attempt('rolling-discovery', async () => candidateTopics(
      (await loadJson(ROLLING_DISCOVERY))?.topic_list?.topics,
      { category: HOTFIX_CATEGORY, title: rollingTitle, pinned: true, max: MAX_DISCOVERED_ROLLING + 1 },
    ))
    if (listed) {
      const verified = []
      for (const id of listed.filter(id => id !== TOPIC_ID).slice(0, MAX_DISCOVERED_ROLLING)) {
        if (replacementIds.has(id) || await attempt('rolling-verification', () => verifiedTopicStart(loadJson, id, HOTFIX_CATEGORY, rollingTitle), id)) {
          replacementIds.add(id)
          verified.push(id)
        }
      }
      await onTopics?.(verified)
    }
  }
  if (standaloneSince !== undefined && standaloneSince < before) {
    const listed = await attempt('raid-discovery', async () => candidateTopics(
      (await loadJson(RAID_DISCOVERY))?.topics,
      { category: RAID_CATEGORY, title: raidTitle, max: MAX_DISCOVERED_RAID },
    ))
    for (const id of listed ?? []) {
      const start = await attempt('raid-verification', () => verifiedTopicStart(loadJson, id, RAID_CATEGORY, raidTitle), id)
      if (!start) continue
      const date = publishedAt(start.post.created_at)
      if (date < standaloneSince || date >= before) continue
      const entry = Number.isFinite(date) && await toEntry(start.post, date, id, 'standalone', start.title, true)
      if (entry) entries.push(entry)
      else if (onIssue) onIssue({ postId: start.post.id, postNumber: 1, topicId: id, reason: 'invalid-raid-announcement' })
      else throw new Error(`Blizzard raid announcement ${id} has no verified date or content`)
    }
  }
  if (discover) {
    for (const id of replacementIds) {
      const replacement = await attempt('rolling-topic', () => readRolling(loadJson, id, options), id)
      if (replacement) entries.push(...replacement)
    }
  }
  return entries.sort((a, b) => a.date - b.date || a.topicId - b.topicId || a.postNumber - b.postNumber)
}
