import assert from 'node:assert/strict'
import test from 'node:test'
import { isOfficialGuid, mechanicsCovered, officialPostKey, readOfficialHotfixes } from './official.mjs'

const topicId = 2403040
const topicUrl = `https://us.forums.blizzard.com/en/wow/t/${topicId}`
const since = Date.parse('2026-12-11T00:00:00Z')

function officialPost(postNumber, createdAt, options = {}) {
  return {
    id: 31278982 + postNumber,
    topic_id: topicId,
    post_number: postNumber,
    created_at: createdAt,
    updated_at: createdAt,
    staff: true,
    primary_group_name: 'community-manager',
    post_type: 1,
    cooked: '<p><strong>December 10, 2026</strong></p>\n<p><strong>Classes</strong></p>\n' +
      '<ul><li>Some changes.</li></ul>\n<p><strong>Dungeons and Raids</strong></p>',
    ...options,
  }
}

function source(posts, lastPageSize = posts.length) {
  const calls = []
  const loadJson = async href => {
    const url = new URL(href)
    calls.push(url)
    if (href === `${topicUrl}/last.json`) {
      return {
        id: topicId,
        title: 'The current title is mutable',
        post_stream: { stream: posts.map(post => post.id), posts: posts.slice(-lastPageSize) },
      }
    }
    assert.equal(url.origin + url.pathname, `${topicUrl}/posts.json`)
    const requestedIds = url.searchParams.getAll('post_ids[]').map(Number)
    return { post_stream: { posts: posts.filter(post => requestedIds.includes(post.id)) } }
  }
  return { calls, loadJson }
}

test('uses the post ID, editorial day and release timestamp independently', async () => {
  const old = officialPost(22, '2026-12-09T21:48:47.013Z')
  const latest = officialPost(23, '2026-12-11T02:13:30.019Z')
  const fixture = source([old, latest])
  const [entry, ...rest] = await readOfficialHotfixes(fixture.loadJson, { since })
  assert.deepEqual(rest, [])
  assert.deepEqual(entry, {
    guid: 'blizzard-hotfix-2403040-31279005',
    topicId,
    postId: 31279005,
    postNumber: 23,
    date: Date.parse(latest.created_at),
    title: 'Хотфикс Blizzard · 10 декабря 2026',
    link: `${topicUrl}/23`,
    updatedAt: Date.parse(latest.updated_at),
    summary: 'Разделы в оригинале: классы, подземелья и рейды.',
  })
  assert.equal(isOfficialGuid(entry.guid), true)
})

test('recognizes canonical forum post links without equating topics, pages or other audiences', () => {
  for (const href of [
    `${topicUrl}/23`,
    'https://us.forums.blizzard.com/en/wow/t/wow-forever-hotfixes-december-10-2026/2403040/23/',
  ]) assert.equal(officialPostKey(href), '2403040:23')
  for (const href of [
    topicUrl, `${topicUrl}?page=2`, `${topicUrl}/023`, `${topicUrl}/23?post=22`,
    `${topicUrl}/23#other-post`, `${topicUrl}/23.json`, `${topicUrl}/23/further`,
    'https://us.forums.blizzard.com.invalid/en/wow/t/2403040/23',
    'https://userinfo@us.forums.blizzard.com/en/wow/t/2403040/23',
    'http://us.forums.blizzard.com/en/wow/t/2403040/23',
  ]) assert.equal(officialPostKey(href), undefined, href)
  assert.equal(isOfficialGuid('blizzard-hotfix-2403040-031279005'), false)
  assert.equal(isOfficialGuid('blizzard-hotfix-2403040-9007199254740992'), false)
  assert.equal(isOfficialGuid('blizzard-hotfix-2446356-31279005'), true)
  assert.equal(isOfficialGuid('blizzard-hotfix-02446356-31279005'), false)
  assert.equal(isOfficialGuid('blizzard-hotfix-9007199254740992-31279005'), false)
  assert.equal(officialPostKey('https://us.forums.blizzard.com/en/wow/t/2446356/1'), '2446356:1')
  assert.equal(isOfficialGuid('blizzard-hotfix-2403040-31279005\n'), false)
})

test('backfills missing slices without crossing the window and verifies all requested IDs', async () => {
  const old = officialPost(2, '2026-12-10T23:59:59Z')
  const middle = Array.from({ length: 16 }, (_, index) => officialPost(index + 3,
    `2026-12-11T00:${String(index).padStart(2, '0')}:00Z`))
  const latest = officialPost(19, '2026-12-11T06:00:00Z')
  const { calls, loadJson } = source([old, ...middle, latest], 4)
  const entries = await readOfficialHotfixes(loadJson, { since, before: Date.parse(latest.created_at) })
  assert.deepEqual(entries.map(entry => entry.postNumber), middle.map(post => post.post_number))
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.slice(1).map(url => url.searchParams.getAll('post_ids[]').length), [10, 4])
  const missingId = async href => {
    const data = await loadJson(href)
    if (href.includes('posts.json')) data.post_stream.posts.pop()
    return data
  }
  await assert.rejects(() => readOfficialHotfixes(missingId, { since }), /omitted requested posts/)
})

test('excludes the mutable first post and untrusted or nonregular posts', async () => {
  const time = '2026-12-11T01:00:00Z'
  const posts = [
    officialPost(1, time),
    officialPost(2, time, { staff: false }),
    officialPost(3, time, { primary_group_name: 'regular' }),
    officialPost(4, time, { post_type: 2 }),
    officialPost(5, time),
  ]
  const results = await readOfficialHotfixes(source(posts).loadJson, { since })
  assert.deepEqual(results.map(entry => entry.postNumber), [5])
})

test('reports invalid official text without swallowing another valid post', async () => {
  const time = '2026-12-11T01:00:00Z'
  const posts = [
    officialPost(2, time, { cooked: '<p><strong>February 30, 2026</strong></p>' }),
    officialPost(3, time, { cooked: '<p><strong>December 11, 2026</strong></p>' }),
  ]
  const issues = []
  const [entry] = await readOfficialHotfixes(source(posts).loadJson, { since, onIssue: issue => issues.push(issue) })
  assert.deepEqual(issues, [{ postId: posts[0].id, postNumber: 2, reason: 'invalid-official-hotfix' }])
  assert.equal(entry.title, 'Хотфикс Blizzard · 11 декабря 2026')
  assert.equal(entry.summary, undefined)
  await assert.rejects(() => readOfficialHotfixes(source(posts).loadJson, { since }), /no verified hotfix heading/)
})

test('rejects altered identity, unstable ordering and excessive lookback', async () => {
  const earlier = officialPost(3, '2026-12-11T01:00:00Z')
  const later = officialPost(4, '2026-12-11T02:00:00Z')
  await assert.rejects(() => readOfficialHotfixes(source([later, earlier]).loadJson, { since }), /out of publication order/)
  const wrongTopic = { ...earlier, topic_id: 1 }
  await assert.rejects(() => readOfficialHotfixes(source([wrongTopic]).loadJson, { since }), /unexpected identities/)
  await assert.rejects(() => readOfficialHotfixes(source([later, later]).loadJson, { since }), /repeats a post ID/)
  await assert.rejects(() => readOfficialHotfixes(source([later]).loadJson), /valid Blizzard publication window/)
  const posts = Array.from({ length: 42 }, (_, index) => officialPost(index + 2, earlier.created_at))
  const { calls, loadJson } = source(posts, 1)
  await assert.rejects(() => readOfficialHotfixes(loadJson, { since }), /exceeded the post fetch budget/)
  assert.equal(calls.length, 5)
})

const archiveUrl = 'https://us.forums.blizzard.com/en/wow'
const rollingList = `${archiveUrl}/c/wow-forever/wow-forever-bug-report/352/l/latest.json`
const standaloneList = `${archiveUrl}/search.json?q=${encodeURIComponent('in:title "WoW Forever Raid Adjustments" category:347 order:latest')}`
const stamp = '2026-12-11T02:00:00Z'
const primary = officialPost(23, stamp)
const rotationId = 2500001
const impostorId = 2500002
const overlapId = 2500003
const raidId = 2446356

function variedPost(id, number = 1, date = stamp, fields = {}) {
  return officialPost(number, date, { id: id + number * 100, topic_id: id, ...fields })
}

function topic(id, title, posts, category = 352) {
  return { id, title, category_id: category,
    post_stream: { stream: posts.map(post => post.id), posts } }
}

function fixture(routes) {
  const calls = []
  return { calls, load: async url => {
    calls.push(url)
    assert.ok(Object.hasOwn(routes, url), `unexpected fetch ${url}`)
    if (routes[url] instanceof Error) throw routes[url]
    return routes[url]
  } }
}

test('discovers pinned staff topics and keeps updates from a verified older topic during rotation', async () => {
  const title = 'WoW: Forever Hotfixes - December 11, 2026'
  const first = variedPost(rotationId, 1, stamp, { cooked: '<p><strong>December 11, 2026</strong></p><p><strong>Classes</strong></p>' })
  const candidate = id => ({ id, title, category_id: 352, pinned: true })
  const { calls, load } = fixture({
    [`${topicUrl}/last.json`]: topic(topicId, title, [primary]),
    [rollingList]: { topic_list: { topics: [
      candidate(topicId), { ...candidate(2500004), pinned: false }, { ...candidate(2500005), category_id: 347 },
      candidate(impostorId), candidate(rotationId),
    ] } },
    [`${archiveUrl}/t/${impostorId}/1.json`]: topic(impostorId, title, [variedPost(impostorId, 1, stamp, { staff: false })]),
    [`${archiveUrl}/t/${rotationId}/1.json`]: topic(rotationId, title, [first]),
    [`${archiveUrl}/t/${rotationId}/last.json`]: topic(rotationId, title, [first]),
    [`${archiveUrl}/t/${overlapId}/last.json`]: topic(overlapId, title, [variedPost(overlapId, 2)]),
  })
  const seen = []
  const entries = await readOfficialHotfixes(load, { since, discover: true, knownTopicIds: [overlapId],
    onTopics: ids => seen.push(...ids) })
  assert.deepEqual(seen, [rotationId])
  assert.deepEqual(entries.map(entry => [entry.topicId, entry.postNumber, entry.editorialDay]), [
    [topicId, 23, '2026-12-10'], [rotationId, 1, '2026-12-11'], [overlapId, 2, '2026-12-10'],
  ])
  assert.ok(calls.every(url => !url.includes(`${impostorId}/last`) && !url.includes(`${overlapId}/1`)))
})

test('skips a new rolling index with multiple dates and still picks verified replies', async () => {
  const title = 'WoW: Forever Hotfixes - December 11, 2026'
  const rolling = variedPost(rotationId, 1, stamp, { cooked: '<p><strong>December 11, 2026</strong></p>' +
    '<p><strong>December 10, 2026</strong></p>' })
  const { load } = fixture({
    [`${topicUrl}/last.json`]: topic(topicId, title, [primary]),
    [rollingList]: new Error('test discovery unavailable'),
    [`${archiveUrl}/t/${rotationId}/last.json`]: topic(rotationId, title, [rolling, variedPost(rotationId, 2)]),
  })
  const failures = []
  const entries = await readOfficialHotfixes(load, { since, discover: true, knownTopicIds: [rotationId],
    onDiscoveryIssue: issue => failures.push(issue) })
  assert.deepEqual(entries.map(entry => [entry.topicId, entry.postNumber]), [[topicId, 23], [rotationId, 2]])
  assert.deepEqual(failures, [{ source: 'rolling-discovery', reason: 'test discovery unavailable' }])
})

test('a pinned candidate with a missing first post reports incomplete verification without losing the known topic', async () => {
  const title = 'WoW: Forever Hotfixes - December 11, 2026'
  const { load } = fixture({
    [`${topicUrl}/last.json`]: topic(topicId, title, [primary]),
    [rollingList]: { topic_list: { topics: [{ id: rotationId, title, category_id: 352, pinned: true }] } },
    [`${archiveUrl}/t/${rotationId}/1.json`]: topic(rotationId, title, []),
  })
  const issues = []
  const entries = await readOfficialHotfixes(load, { since, discover: true, onDiscoveryIssue: issue => issues.push(issue) })
  assert.deepEqual(entries.map(entry => entry.topicId), [topicId])
  assert.deepEqual(issues, [{ source: 'rolling-verification', topicId: rotationId,
    reason: 'Blizzard discovery did not return a valid first post' }])
})

test('does not republish standalone raid history before its own explicit cutover', async () => {
  const raidTitle = 'WoW Forever Raid Adjustments – December 10'
  const { load } = fixture({
    [`${topicUrl}/last.json`]: topic(topicId, raidTitle, [primary]),
    [standaloneList]: { topics: [{ id: raidId, title: raidTitle, category_id: 347 }] },
    [`${archiveUrl}/t/${raidId}/1.json`]: topic(raidId, raidTitle, [variedPost(raidId, 1, '2026-12-10T23:20:04Z')], 347),
  })
  const entries = await readOfficialHotfixes(load, { since, standaloneSince: since })
  assert.deepEqual(entries.map(entry => [entry.topicId, entry.kind]), [[topicId, 'rolling']])
})

test('compares raid mechanics by scope and retains a standalone known issue absent from the consolidated note', async () => {
  const raidTitle = 'WoW Forever Raid Adjustments – December 10'
  const bullets = '<ul><li>All enemies’ melee damage reduced by 25%.</li>' +
    '<li><strong>Well of Sorrow</strong><ul><li>Health reduced by 20%.</li></ul></li></ul>'
  const rolling = officialPost(23, stamp, { cooked: '<p><strong>December 10, 2026</strong></p>' +
    '<p><strong>Dungeons and Raids</strong></p><ul><li><strong>Barrow Deeps</strong>' +
    bullets.replace('enemies’', "enemies'") + '</li></ul>' })
  const optionalIssue = '<p>We have a known issue affecting players. The quest is currently offering no rewards.</p>'
  const baseline = '<p>These are live.<br><br><strong>Barrow Deeps</strong></p>' + bullets
  const load = html => fixture({
    [`${topicUrl}/last.json`]: topic(topicId, raidTitle, [rolling]),
    [standaloneList]: { topics: [{ id: raidId, title: raidTitle, category_id: 347 }] },
    [`${archiveUrl}/t/${raidId}/1.json`]: topic(raidId, raidTitle, [variedPost(raidId, 1, stamp, { cooked: html })], 347),
  }).load
  const options = { since, standaloneSince: since }
  const [whole, standalone] = await readOfficialHotfixes(load(baseline), options)
  assert.equal(standalone.kind, 'standalone')
  assert.equal(standalone.editorialDay, '2026-12-10')
  assert.equal(standalone.summary, 'Разделы в оригинале: Barrow Deeps.')
  assert.equal(mechanicsCovered(standalone.mechanics, whole.mechanics), true)
  assert.deepEqual(standalone.mechanics, whole.mechanics)
  assert.match(standalone.mechanics[0], /^[\da-f]{64}$/u)
  const [, withIssue] = await readOfficialHotfixes(load(baseline + optionalIssue), options)
  assert.equal(withIssue.mechanics.length, standalone.mechanics.length + 1)
  assert.equal(mechanicsCovered(withIssue.mechanics, whole.mechanics), false)
  const [, otherBoss] = await readOfficialHotfixes(load(baseline.replace('Well of Sorrow', 'Chillhowl')), options)
  assert.equal(mechanicsCovered(otherBoss.mechanics, whole.mechanics), false)
  assert.equal(mechanicsCovered([standalone.mechanics[0], standalone.mechanics[0]], whole.mechanics), false)
})
