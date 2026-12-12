import assert from 'node:assert/strict'
import test from 'node:test'
import { NewsStore, parseSource, refresh, runNewsCycle, translateArticle } from './worker.mjs'

const cutoff = '2026-12-04T19:00:00Z'
const date = 'Fri, 04 Dec 2026 19:56:00 GMT'
const now = Date.parse('2026-12-04T20:00:00Z')
const item = (id, fields = '', publishedAt = date) => '<item><title>Raid guide</title>' +
  '<link>https://www.wowhead.com/news=' + id + '/story</link><pubDate>' + publishedAt + '</pubDate>' +
  fields + '</item>'
const rss = (...items) => '<rss><channel>' + items.join('') + '</channel></rss>'
const description = text => '<description><![CDATA[<p>' + text + '</p>]]></description>'
const body = text => '<content:encoded><![CDATA[<p>' + text + '</p>]]></content:encoded>'
const store = () => ({
  values: new Map(),
  async get(key) { return structuredClone(this.values.get(key)) },
  async put(key, value) { this.values.set(key, structuredClone(value)) },
})

test('known glossary names repair the recorded Hunter hotfix mistranslations only when backed by the source', async () => {
  const storage = store()
  const actual = 'Hunter: Strider Kick shares a cooldown with Aimed Shot and Multi-Shot. ' +
    'Arcane Shot damage is reduced by 30%. Trueshot Aura grants 90 Ranged Attack Power. ' +
    'Lone Wolf grants 15%. Volley now has a 30 second cooldown. ' +
    'In Blackmaw Hold, Elder Bloodmane’s Purge no longer removes player buffs.'
  const output = 'Нерфы охотников и изменение Черной Лапы\nУменьшено урон охотников.\n' +
    '- Рык стрелка делит КД с Выстрелом по цели и Мульти-выстрелом.\n' +
    '- Урон Выстрела Арканы снижен на 30%.\n- Аура Трюшота теперь даёт 90 силы атаки.\n' +
    '- Волк-одиночка даёт 15% без питомца.\n- Рафа имеет КД 30 секунд.\n' +
    '- Черная Лапа: заклинание Очищение Старшего Кровавого Когтя больше не снимает баффы.'
  let prompt
  const ai = { async run(_model, value) { prompt = value.messages[0].content; return { response: output } } }
  await refresh(storage, ai, cutoff, async () => new Response(rss(item(1, body(actual)))), now, () => 0)
  const [article] = (await storage.get('news')).published
  assert.match(prompt, /Volley = Град стрел/)
  assert.match(article.title, /Крепости Черночревов/)
  assert.match(article.description, /Уменьшен урон/)
  const digest = article.highlights.join('\n')
  for (const term of ['Удар долгонога', 'Прицельным выстрелом', 'Залпом', 'Чародейского выстрела',
    'Аура меткого выстрела', 'Одинокий волк', 'Град стрел', 'Крепость Черночревов', 'Развеяние магии', 'Elder Bloodmane']) {
    assert.ok(digest.includes(term), term)
  }
  assert.match(digest, /Град стрел имеет КД 30 секунд/)

  const unrelated = store()
  await refresh(unrelated, ai, cutoff,
    async () => new Response(rss(item(1, body('Mage news: Rafa now has a 30 second cooldown.')))), now, () => 0)
  assert.doesNotMatch(prompt, /Volley = Град стрел/)
  assert.ok((await unrelated.get('news')).published[0].highlights.some(line => line.includes('Рафа')))
})

async function editorialFixture(headline, text, response) {
  const storage = store()
  const input = rss(item(1, body(text)).replace('Raid guide', headline))
  const result = await refresh(storage, { run: async () => ({ response }) }, cutoff,
    async () => new Response(input), now, () => 0)
  return { ...result, ...(await storage.get('news')) }
}

test('rejects a healer headline that substitutes a different class from the body', async () => {
  const result = await editorialFixture('Holy Paladin and Restoration Shamans Struggling in WoW: Forever Raids',
    'Restoration Druids and Holy Priests were leading in logs.',
    'Священники и шаманы в затруднении\nХилеры отстают в рейдах Forever.')
  assert.equal(result.translated, 0)
  assert.deepEqual(result.published, [])
})

test('keeps the correct healer comparison and separates the developer assessment', async () => {
  const result = await editorialFixture('Holy Paladin and Restoration Shamans Struggling in WoW: Forever Raids',
    'Kris Zierhut comments on the podcast that Holy Paladin is the best single-target healer. ' +
    'Restoration Druids and Holy Priests are absolutely dominating the healing meters, as can be seen on Warcraft Logs. ' +
    'Meanwhile, Restoration Shamans and Holy Paladins are doing almost half the healing of these top specs.',
    'Священники и шаманы в затруднении\nЖрецы лучше всего лечат одну цель.\n' +
    '- Жрецы и шаманы лечат вдвое меньше, чем друиды и жрецы.\n- Показатели упали на 78%.\n' +
    '- Урон наносит Старый Гloomлуркер.')
  assert.equal(result.translated, 1)
  const [entry] = result.published
  assert.match(entry.title, /Холи-паладины и рестор-шаманы/)
  assert.match(entry.description, /холи-паладины и рестор-шаманы.+меньше.+рестор-друиды и холи-жрецы/)
  assert.deepEqual(entry.highlights, ['Крис Зирхут объяснил, что холи-паладин рассчитан на лечение одной цели, прежде всего танка.'])
})

test('keeps trap effects and respawn mechanics distinct from a generic dungeon hotfix', async () => {
  const result = await editorialFixture('Reset Cheese Fixed on Drakkisath in UBRS',
    'Fixed an issue where Explosive Trap was not hitting consistently on targets.<br>' +
    'Fixed an issue where Explosive Trap was not able to be present on targets by multiple Hunters at the same time.<br>' +
    'Fixed an issue where Explosive Trap was not activating Entrapment.<br>' +
    'Fixed an issue where Frost Trap was not able to be present on targets by multiple Hunters at the same time.<br>' +
    'Chromatic Elite Guards now respawn with General Drakkisath.<br>' +
    'Searing Gorge - “Suntara Stones” will now abandon if the Singed Letter is deleted, and vice versa. ' +
    'The Singed Letter object near Dorius’ untimely demise is now available without having to escort Dorius ' +
    'to said demise first, if you have previously done so.',
    'Хотфикс Драккисата в WoW: Forever\nИзменения затронули подземелье и охотников.\n' +
    '- Исправлена ошибка с Градом стрел охотников.\n- Исправили сброс боя у Драккисата.\n' +
    '- Исправлена ошибка с поиском Сунтарских камней.')
  assert.equal(result.translated, 1)
  const [entry] = result.published
  assert.equal(entry.highlights.length, 3)
  assert.match(entry.highlights[0], /Взрывная ловушка.+Удержания.+нескольких охотников.+«Ледяная ловушка».+нескольких охотников.+одной цели/)
  assert.match(entry.highlights[1], /стражи снова возрождаются вместе с генералом Драккисатом/)
  assert.match(entry.highlights[2], /Камни Сунтары.+удаление письма отменяет задание.+без повторного сопровождения/)
})

test('preserves initial-hit scope and uses exact supported percentages outside protected facts', async () => {
  const result = await editorialFixture('Massive WoW: Forever Raid Nerfs',
    'Khalith the Dreadspinner health reduced by 10%.<br>' +
    'Ruinous Blight initial hit damage reduced by 10%. Damage over time remains unchanged.<br>' +
    'All enemies’ melee damage reduced by 25%.',
    'Нерфы рейдов в WoW: Forever\nСнижены показатели нескольких боссов.\n' +
    '- Калит: здоровье снижено на 10%, урон Ruinous Blight снижен на 10%.\n- Ближний урон снижен на 25%.\n' +
    '- Изменения составили 45%.\n- В подземелье есть знак \uF00D.\n- Символ не восстановился \uFFFD.\n' +
    '- Неожиданное имя босса 林地.')
  assert.equal(result.translated, 1)
  assert.deepEqual(result.published[0].highlights, [
    'Ruinous Blight: урон первого попадания снижен на 10%. Периодический урон не изменился.',
    'Здоровье Khalith the Dreadspinner снижено на 10%.',
    'Ближний урон снижен на 25%.',
  ])
})

test('retains the estimated server-time interval without inventing stats outside the article', async () => {
  const result = await editorialFixture('New Cloth Healing Pants Grant Double Spell Power at Night',
    'The item Moonwoven Leggings looks like a standard set of cloth healing pants, but it has a very unique property: ' +
    'the spell power doubles at night. Based on datamining, we believe this is from 9 PM server time to 5:30 AM server time.',
    'Тканевые штаны Moonwoven Leggings для хилеров\nНовые штаны дают больше силы заклинаний ночью.\n' +
    '- Тип предмета: тканевые штаны для хилеров.\n- Ночью их эффект удваивается.')
  assert.equal(result.translated, 1)
  assert.deepEqual(result.published[0].highlights, [
    'У Moonwoven Leggings бонус к заклинаниям ночью удваивается. По данным Wowhead, предположительно с 21:00 до 05:30 по времени сервера.',
  ])
})

test('conflicting canonical summaries and bodies quarantine an item in either order', () => {
  for (const field of [description, body]) {
    const first = field('Raids open at 12:00.')
    const second = field('Raids open at 18:00.')
    for (const rows of [[item(1, first + second)], [item(1, second + first)], [item(1, first), item(1, second)]]) {
      const quarantined = new Set()
      assert.deepEqual(parseSource(rss(...rows, item(2)), Infinity, { quarantined }).map(entry => entry.id), ['2'])
      assert.deepEqual([...quarantined], ['1'])
    }
  }
})

test('identical normalized text is harmless and incomplete duplicate items can supply missing fields', () => {
  const context = description('Raids open at 12:00.')
  const text = body('Bring the Drakefire Amulet.')
  const [article] = parseSource(rss(item(1, '<description/>' + context + description(' Raids  open at 12:00. ')),
    item(1, '<content:encoded/>' + text + text)))
  assert.equal(article.context, 'Raids open at 12:00.')
  assert.equal(article.body, 'Bring the Drakefire Amulet.')
})

test('a revised summary or article body clears an obsolete translation retry delay', async () => {
  for (const field of [description, body]) {
    const storage = store()
    const prompts = []
    const ai = { async run(_model, prompt) {
      prompts.push(JSON.parse(prompt.messages[1].content))
      if (prompts.length === 1) throw new Error('Rejected original text')
      return { response: 'Подробности рейда в Забытом Городе\nДля входа нужен амулет.' }
    } }
    const check = (text, time) => refresh(storage, ai, cutoff,
      async () => new Response(rss(item(1, field(text)))), time, () => 0)
    await check('Original text.', now)
    assert.equal((await storage.get('news')).queue[0].retryAt, now + 300000)
    assert.equal((await check('Original text.', now + 1000)).translated, 0)
    assert.equal((await check('Revised text.', now + 2000)).translated, 1)
    assert.match(JSON.stringify(prompts[1]), /Revised text/)
  }
})

test('direct Discord handoff persists beyond the 40-entry RSS window and survives a staging write failure', async () => {
  const storage = store()
  const headline = 'Подробности рейда в Забытом Городе'
  const channel = '123456789012345679'
  const hook = '123456789012345678'
  const message = '123456789012345680'
  const ai = { run: async () => ({ response: headline }) }
  const env = { AI: ai, PUBLISH_SINCE: cutoff, DISCORD_PUBLISH_SINCE: cutoff, DISCORD_CHANNEL_ID: channel,
    DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/' + hook + '/fixture' }
  const config = { discordPublishSince: cutoff }
  for (let index = 0; index < 9; index++) {
    const checkTime = now + Math.floor(index / 8) * 86400000 + index * 300000
    const items = Array.from({ length: 5 }, (_, offset) => item(index * 5 + offset + 1))
    await refresh(storage, ai, cutoff, async () => new Response(rss(...items)), checkTime, () => 0, config)
  }
  const before = await storage.get('news')
  assert.equal(before.published.length, 40)
  assert.ok(!before.published.some(article => article.id === '1'))
  assert.equal(before.discordPrepared.length, 45)

  let posts = 0
  const transport = async (url, options) => {
    if (url.startsWith('https://www.wowhead.com/')) return new Response(rss(item(45)))
    if (options.method === 'GET') return Response.json({ id: hook, channel_id: channel, type: 1 })
    posts++
    return Response.json({ id: message, channel_id: channel, webhook_id: hook })
  }
  const put = storage.put.bind(storage)
  storage.put = async (key, value) => {
    if (key === 'discord-news') throw new Error('Storage write interrupted')
    await put(key, value)
  }
  const recoveryTime = now + 2 * 86400000
  await assert.rejects(runNewsCycle(storage, env, transport, recoveryTime), /Storage write interrupted/)
  assert.equal(posts, 0)
  assert.equal((await storage.get('news')).discordPrepared.length, 45)

  storage.put = put
  const result = await runNewsCycle(storage, env, transport, recoveryTime)
  const delivery = await storage.get('discord-news')
  assert.equal(result.discord.sent, 5)
  assert.equal(posts, 5)
  assert.ok(delivery.receipts['1'] || delivery.queue['1'])
  assert.equal((await storage.get('news')).discordPrepared.length, 0)
})

test('a full Discord handoff pauses eligible articles while an excluded article can translate', async () => {
  const storage = store()
  const headline = 'Подробности рейда в Забытом Городе'
  const prepared = Array.from({ length: 120 }, (_, index) => ({
    id: String(index + 10), date: Date.parse(date), title: headline,
  }))
  await storage.put('news', { queue: [], published: [], attempts: 0, discordPrepared: prepared })
  const ai = { run: async () => ({ response: headline }) }
  const result = await refresh(storage, ai, cutoff, async () => new Response(rss(item(1), item(2))), now, () => 0,
    { discordPublishSince: cutoff, discordExistingIds: '2' })
  assert.deepEqual(result, { found: 2, translated: 1, pending: 1 })
  const saved = await storage.get('news')
  assert.deepEqual(saved.queue.map(article => article.id), ['1'])
  assert.deepEqual(saved.published.map(article => article.id), ['2'])
  assert.deepEqual(saved.discordPrepared, prepared)
})

test('a valid Discord cutover drops old or excluded prepared drafts and reopens translation capacity', async () => {
  const storage = store()
  const headline = 'Подробности рейда в Забытом Городе'
  const prepared = Array.from({ length: 120 }, (_, index) => ({
    id: String(index + 10), date: index === 0 ? Date.parse(cutoff) - 1 : Date.parse(date), title: headline,
  }))
  await storage.put('news', { queue: [], published: [], attempts: 0, discordPrepared: prepared })
  const ai = { run: async () => ({ response: headline }) }
  const check = (config, id) => refresh(storage, ai, cutoff,
    async () => new Response(rss(item(id))), now, () => 0, config)
  for (const [discordPublishSince, id] of [[undefined, 1], ['malformed', 2]]) {
    await check({ discordPublishSince, discordExistingIds: '11' }, id)
    assert.deepEqual((await storage.get('news')).discordPrepared, prepared)
  }
  const result = await check({ discordPublishSince: cutoff, discordExistingIds: '11' }, 3)
  assert.deepEqual(result, { found: 1, translated: 1, pending: 0 })
  assert.deepEqual((await storage.get('news')).discordPrepared.map(article => article.id),
    [...prepared.slice(2).map(article => article.id), '3'])
})

test('RSS remains readable during Discord backpressure and reports unrelated translation stalls', async () => {
  const storage = store()
  const currentTime = Date.now()
  const overdue = currentTime - 31 * 60000
  const env = { DISCORD_PUBLISH_SINCE: new Date(overdue - 1000).toISOString(), DISCORD_EXISTING_IDS: '2',
    DISCORD_CHANNEL_ID: '123456789012345679' }
  const source = new NewsStore({ storage }, env)
  const fetchRSS = () => source.fetch(new Request('https://feed.example/rss.xml'))
  const cached = { id: '1', date: overdue, title: 'Русские новости', link: 'https://www.wowhead.com/forever/ru/news/1' }
  const pending = { id: '3', date: overdue, firstSeenAt: overdue }
  const state = { queue: [pending], published: [cached], sourceCheckedAt: currentTime,
    discordPrepared: Array.from({ length: 120 }, (_, index) => ({ ...cached, id: String(index + 10) })) }
  await storage.put('news', state)
  const response = await fetchRSS()
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-feed-status'), 'discord-backpressure')
  assert.equal(response.headers.get('x-feed-discord-backlog'), '120')
  assert.match(await response.text(), /wowhead-forever-1/)

  const partialConfig = new NewsStore({ storage }, { ...env, DISCORD_CHANNEL_ID: undefined })
  assert.equal((await partialConfig.fetch(new Request('https://feed.example/rss.xml')))
    .headers.get('x-feed-discord'), 'awaiting-verification')

  await storage.put('news', { ...state, queue: [pending, { ...pending, id: '2' }] })
  const stalled = await fetchRSS()
  assert.equal(stalled.status, 503)
  assert.equal(stalled.headers.get('x-feed-status'), 'translation-stalled')
  assert.equal(stalled.headers.get('x-feed-discord-backlog'), '120')

  await storage.put('news', { ...state, sourceCheckedAt: overdue })
  const stale = await fetchRSS()
  assert.equal(stale.status, 503)
  assert.equal(stale.headers.get('x-feed-status'), 'source-stale')
})

test('Discord cooldown starts after the time spent translating articles in the same cycle', async () => {
  const storage = store()
  let time = 0
  const ai = { async run() {
    time += 60000
    return { response: 'Подробности рейда в Забытом Городе' }
  } }
  const env = { AI: ai, PUBLISH_SINCE: cutoff, DISCORD_PUBLISH_SINCE: cutoff,
    DISCORD_CHANNEL_ID: '123456789012345679',
    DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/123456789012345678/fixture' }
  const transport = async url => url.startsWith('https://www.wowhead.com/') ? new Response(rss(item(1))) :
    Response.json({ retry_after: 420 }, { status: 429 })
  await assert.rejects(runNewsCycle(storage, env, transport, now, () => time), /destination could not be verified/)
  assert.equal((await storage.get('discord-news')).retryAt, now + 480000)
})

test('RSS health reports staged and uncertain Discord sends even after draft handoff', async () => {
  const storage = store()
  const clock = Date.now()
  const channel = '123456789012345679'
  const hook = '123456789012345678'
  await storage.put('news', { sourceCheckedAt: clock, published: [], queue: [], discordPrepared: [] })
  await storage.put('discord-news', { channel, verifiedHook: hook, verifiedAt: clock - 1000,
    queue: { 1: { sending: true }, 2: {} } })
  const source = new NewsStore({ storage }, { DISCORD_PUBLISH_SINCE: cutoff, DISCORD_CHANNEL_ID: channel,
    DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/' + hook + '/fixture' })
  const response = await source.fetch(new Request('https://feed.example/rss.xml', { method: 'HEAD' }))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-feed-discord'), 'verified')
  assert.equal(response.headers.get('x-feed-discord-backlog'), '0')
  assert.equal(response.headers.get('x-feed-discord-pending'), '2')
  assert.equal(response.headers.get('x-feed-discord-uncertain'), '1')
})

function stagedNews() {
  const storage = store()
  const channel = '123456789012345679'
  const hook = '123456789012345678'
  const message = '123456789012345680'
  const prompts = []
  const posts = []
  const ai = { async run(_model, prompt) {
    const source = JSON.parse(prompt.messages[1].content)
    prompts.push(source)
    const title = source.context === 'Updated raid time.' ? 'Подтверждено новое время рейда' : 'Подробности рейда в Забытом Городе'
    return { response: title }
  } }
  const env = { AI: ai, PUBLISH_SINCE: cutoff, DISCORD_PUBLISH_SINCE: cutoff, DISCORD_CHANNEL_ID: channel,
    DISCORD_NEWS_WEBHOOK: 'https://discord.com/api/webhooks/' + hook + '/fixture' }
  const check = (source, time) => runNewsCycle(storage, env, async (url, options) => {
    if (url.startsWith('https://www.wowhead.com/')) return new Response(source, { status: source ? 200 : 503 })
    if (options.method === 'GET') return Response.json({ id: hook, channel_id: channel, type: 1 })
    posts.push(JSON.parse(options.body))
    if (posts.length === 1) return Response.json({ retry_after: 300 }, { status: 429 })
    return Response.json({ id: message, channel_id: channel, webhook_id: hook })
  }, time, () => 0)
  return { storage, check, posts, prompts }
}

test('a queued Discord post follows a postponed source date beyond the usual future window', async () => {
  const { storage, check, posts, prompts } = stagedNews()
  await check(rss(item(1, description('Original raid time.'))), now)
  const firstHash = (await storage.get('discord-news')).queue['1'].sourceHash
  assert.match(firstHash, /^[a-f0-9]{64}$/)
  assert.deepEqual((await storage.get('news')).discordPrepared, [])
  const future = now + 2 * 3600000
  const postponed = rss(item(1, description('Updated raid time.'), new Date(future).toUTCString()))
  await check(postponed, now + 300000)
  await check(postponed, future - 1000)
  assert.equal(posts.length, 1)
  assert.equal(prompts.length, 1)
  assert.deepEqual((await storage.get('news')).discordBlocked, ['1'])

  const repaired = await check(postponed, future)
  assert.equal(repaired.translated, 1)
  assert.equal(repaired.discord.sent, 1)
  assert.equal(posts[1].embeds[0].title, 'Подтверждено новое время рейда')
  assert.equal(prompts.length, 2)
  const state = await storage.get('news')
  assert.deepEqual(state.discordBlocked, [])
  assert.deepEqual(state.discordPrepared, [])
  assert.equal(state.published.length, 1)
  assert.equal(state.published[0].date, future)
  assert.notEqual(state.published[0].sourceHash, firstHash)

  await check(rss(item(1, description('Another edit.'), new Date(future).toUTCString())), future + 300000)
  assert.equal(posts.length, 2)
  assert.equal(prompts.length, 2)
})

test('a wholly quarantined source holds a queued Discord post through an outage until the source resolves', async () => {
  const { storage, check, posts, prompts } = stagedNews()
  await check(rss(item(1, description('Original raid time.'))), now)
  const contradictory = description('Original raid time.') + description('Updated raid time.')
  await assert.rejects(check(rss(item(1, contradictory)), now + 300000), /Invalid Wowhead RSS item/)
  await assert.rejects(check(null, now + 600000), /Wowhead RSS HTTP 503/)
  assert.equal(posts.length, 1)
  assert.deepEqual((await storage.get('news')).discordBlocked, ['1'])

  await check(rss(item(1, description('Updated raid time.'))), now + 900000)
  assert.equal(posts.length, 2)
  assert.equal(posts[1].embeds[0].title, 'Подтверждено новое время рейда')
  assert.equal(prompts.length, 2)
  assert.deepEqual((await storage.get('news')).discordBlocked, [])
})

test('a malformed HTTP 200 holds known conflicting drafts even if the next source check is unavailable', async () => {
  const { storage, check, posts, prompts } = stagedNews()
  const original = item(1, description('Original raid time.'))
  const corrected = item(1, description('Updated raid time.'))
  await check(rss(original), now)
  await assert.rejects(check(rss(original, corrected) + rss(item(2)), now + 300000), /Invalid Wowhead RSS structure/)
  assert.equal(posts.length, 1, 'malformed responses cannot release staged posts')
  assert.deepEqual((await storage.get('news')).discordBlocked, ['1'])
  assert.deepEqual((await storage.get('news')).queue, [])
  await assert.rejects(check(null, now + 600000), /Wowhead RSS HTTP 503/)
  assert.equal(posts.length, 1, 'previous conflict survives a later transport failure')

  await check(rss(corrected), now + 900000)
  assert.equal(posts.length, 2)
  assert.equal(prompts.length, 2)
  assert.equal(posts[1].embeds[0].title, 'Подтверждено новое время рейда')
})

test('a malformed HTTP 200 pauses delivery even without already parsed conflicts', async () => {
  const { check, posts, prompts } = stagedNews()
  const original = item(1, description('Original raid time.'))
  await check(rss(original), now)
  await assert.rejects(check('<html>Not a feed</html>', now + 300000), /Invalid Wowhead RSS structure/)
  assert.equal(posts.length, 1)
  assert.equal(prompts.length, 1)

  await check(rss(original), now + 600000)
  assert.equal(posts.length, 2)
  assert.equal(prompts.length, 1)
})

test('a source date before cutover retires a definitely unsent post until Wowhead restores eligibility', async () => {
  const { storage, check, posts, prompts } = stagedNews()
  await check(rss(item(1, description('Original raid time.'))), now)
  const tooOld = new Date(Date.parse(cutoff) - 60000).toUTCString()
  const moved = rss(item(1, description('Updated raid time.'), tooOld))
  await check(moved, now + 300000)
  const state = await storage.get('news')
  assert.deepEqual(state.discordWithdrawn, ['1'])
  assert.deepEqual(state.published, [])
  assert.equal((await storage.get('discord-news')).queue['1'], undefined)

  await check(rss(item(2, '', tooOld)), now + 600000)
  assert.equal(posts.length, 1)
  assert.equal(prompts.length, 1)

  const restored = await check(rss(item(1, description('Updated raid time.'))), now + 900000)
  assert.equal(restored.discord.sent, 1)
  assert.equal(posts[1].embeds[0].title, 'Подтверждено новое время рейда')
  assert.deepEqual((await storage.get('news')).discordWithdrawn, [])
  assert.equal(prompts.length, 2)
})

test('a Wowhead item with an archived Discord receipt bypasses translation after reappearing', async () => {
  const { storage, check, posts, prompts } = stagedNews()
  await storage.put('discord-news:receipt:1', { messageId: '123456789012345680', at: now - 20 * 86400000 })
  const result = await check(rss(item(1)), now)
  assert.equal(result.translated, 0)
  assert.equal(prompts.length, 0)
  assert.equal(posts.length, 0)
})

test('a failed source checkpoint cannot fall through to sending a stale Discord post', async () => {
  const { storage, check, posts } = stagedNews()
  await check(rss(item(1, description('Original raid time.'))), now)
  const put = storage.put.bind(storage)
  storage.put = async (key, value) => {
    if (key === 'news') throw new Error('Source checkpoint unavailable')
    await put(key, value)
  }
  await assert.rejects(check(rss(item(1, description('Updated raid time.'))), now + 300000), /Source checkpoint unavailable/)
  assert.equal(posts.length, 1)
})

test('a staged revision can progress past 80 paused translations without increasing the 120-draft handoff', async () => {
  const { storage, check } = stagedNews()
  await check(rss(item(1, description('Original raid time.'))), now)
  const current = await storage.get('news')
  const article = current.published[0]
  const prepared = Array.from({ length: 120 }, (_, index) => ({ ...article, id: String(index + 10) }))
  const pending = Array.from({ length: 80 }, (_, index) => ({ ...article, id: String(index + 200) }))
  await storage.put('news', { ...current, queue: pending, discordPrepared: prepared })
  const ai = { run: async () => ({ response: 'Подтверждено новое время рейда' }) }
  const result = await refresh(storage, ai, cutoff, async () => new Response(rss(item(1, description('Updated raid time.')))),
    now + 300000, () => 0, { discordPublishSince: cutoff })
  assert.equal(result.translated, 1)
  const saved = await storage.get('news')
  assert.equal(saved.discordPrepared.length, 120)
  assert.deepEqual(saved.discordRevisions.map(draft => draft.id), ['1'])
  assert.equal(saved.queue.length, 80)
})

test('an uncertain send remembers a changed source across an outage and translates only after unlock', async () => {
  const { storage, check, posts, prompts } = stagedNews()
  await check(rss(item(1, description('Original raid time.'))), now)
  const delivery = await storage.get('discord-news')
  delivery.queue['1'].sending = true
  await storage.put('discord-news', delivery)
  await check(rss(item(1, description('Updated raid time.'))), now + 300000)
  const held = await storage.get('news')
  assert.deepEqual(held.discordBlocked, ['1'])
  assert.equal(held.queue[0].context, 'Updated raid time.')
  assert.equal(posts.length, 1)
  assert.equal(prompts.length, 1)

  const unlocked = await storage.get('discord-news')
  delete unlocked.queue['1'].sending
  await storage.put('discord-news', unlocked)
  await check(null, now + 600000)
  assert.equal(posts.length, 2)
  assert.equal(posts[1].embeds[0].title, 'Подтверждено новое время рейда')
  assert.equal(prompts.length, 2)
})

test('a current source image updates a queued article that has left the RSS window without another translation', async () => {
  const { storage, check, posts, prompts } = stagedNews()
  await check(rss(item(1, description('Original raid time.'))), now)
  const current = await storage.get('news')
  await storage.put('news', { ...current, published: [] })
  const banner = 'https://wow.zamimg.com/uploads/blog/images/56325-weekly-lockouts.jpg'
  await check(rss(item(1, description('Original raid time.') + '<media:content url="' + banner + '" medium="image"/>')),
    now + 300000)
  assert.equal(posts.length, 2)
  assert.equal(posts[1].embeds[0].image.url, banner)
  assert.equal(prompts.length, 1)
})

test('preserves meaningful links and emphasis in a source summary without its reading prompt', () => {
  const summary = '<a href="/news">Blackmaw Hold</a> opens <em>Friday</em> at 18:00. ' +
    '<br><em><a href="/article">Continue reading »</a></em>'
  const [article] = parseSource(rss(item(1, description(summary))))
  assert.equal(article.context, 'Blackmaw Hold opens Friday at 18:00.')
})

test('filters stray scripts and unsubstantiated percentages written in words', async () => {
  const result = await editorialFixture('Festival rewards', 'The festival grants 20% more reputation.',
    'Праздничные награды\nЗа задания дают больше репутации.\n' +
    '- За задания дают на 20 процентов больше репутации.\n' +
    '- Получите бонус в 90 процентов.\n- Праздничное событие 시작.\n- Награда за участие مرحبا.')
  assert.deepEqual(result.published[0].highlights, ['За задания дают на 20 процентов больше репутации.'])
})

test('makes rank-specific buffs readable with matched spell names, class and decimal amounts', async () => {
  const change = (name, cap, low) => name + ' increased by ' + cap + '% at max rank and ' + low + '% at lower ranks.'
  const body = ['Mage', change('Ice Barrier shield', 10, 20), change('Fire Ward and Frost Ward shields', 15, 30),
    change('Mana Shield shield', 8, 20), 'Priest',
    change('Power Word: Shield shield', 6.9, 30).replace(' and ', ', scaling down to '),
    'Warlock', change('Drain Life health drain', 10, 20).replace(' and ', ', and ')].join('\n')
  const response = ['Маги и жрецы получили усиления', 'Правки уже на серверах.',
    '- Щиты Огненный щит и Ледяной щит мага усилены.', '- Щит Mana Shield мага усилен.',
    '- Щит Слово силы: Щит жреца усилен.', '- Истощение жизни войны увеличен на 10%.'].join('\n')
  const result = await translateArticle({ run: async () => ({ response }) }, { title: 'Shields buffed', body })
  assert.deepEqual(result.highlights, [
    'Маг. «Ледяная преграда» поглощает на 10% больше урона на максимальном ранге и на 20% больше на младших рангах.',
    'Маг. «Защита от огня» и «Защита от магии льда» поглощают на 15% больше урона на максимальном ранге и на 30% больше на младших рангах.',
    'Маг. «Щит маны» поглощает на 8% больше урона на максимальном ранге и на 20% больше на младших рангах.',
    'Жрец. «Слово силы: Щит» поглощает на 6,9% больше урона на максимальном ранге и на 30% больше на младших рангах.',
    'Чернокнижник. «Похищение жизни» вытягивает на 10% больше здоровья на максимальном ранге и на 20% больше на младших рангах.',
  ])
  const other = await translateArticle({ run: async () => ({ response: 'Новости игровых классов\nПравки уже на серверах.' }) },
    { title: 'Balance changes', body: 'Warrior\n' + change('Mana Shield shield', 8, 20) })
  assert.deepEqual(other.highlights, [])
})

test('filters the overview and unrelated sections from a mixed WoW Weekly before translation', async () => {
  let input
  const story = { title: 'Forever raids, Midnight delves - WoW Weekly', context: 'Midnight and Forever.',
    body: ['Midnight and Forever.', 'World of Warcraft: Forever Raids Now Live!', 'Bring the amulet.',
      'Get the World of Warcraft® Celebration Bundle Through 5 January', 'Purchase details.',
      'Take up a Challenge in Midnight Season 3 Delves', 'PTR details.',
      'Watch the WoW: Forever Podcast', 'Next episode in January.'].join('\n') }
  const result = await translateArticle({ run: async (_, { messages }) => {
    input = messages[1].content
    return { response: 'Рейды открыты в WoW Forever\nТребуется амулет.\n- Вышел новый подкаст.\n- В Midnight доступны вылазки.\n- Вышел Mists of Pandaria Classic.' }
  } }, story)
  assert.match(input, /Bring the amulet/)
  assert.match(input, /Next episode in January/)
  assert.doesNotMatch(input, /Midnight|bundle|PTR details|Purchase/)
  assert.deepEqual(result.highlights, ['Вышел новый подкаст.'])
})

test('corrects the title and lead for a confirmed live shield buff without guessing other rollout times', async () => {
  const title = 'Mage and Priest Shields Buffed in Latest Hotfixes'
  const body = 'With hotfixes that are now on live servers, shields from Mages and Priests have been buffed.\n' +
    'Mage\nMana Shield shield increased by 8% at max rank and 20% at lower ranks.'
  const wrong = { run: async () => ({ response: 'Маги и жрецы потеряют щиты\nОслабления ожидаются завтра.' }) }
  const corrected = await translateArticle(wrong, { title, body })
  assert.equal(corrected.title, 'В WoW Forever усилили щиты магов и жрецов')
  assert.equal(corrected.description, 'Правки уже действуют на игровых серверах.')
  assert.equal(corrected.highlights.length, 1)
  const future = await translateArticle({ run: async () => ({ response: 'Маги и жрецы получат усиление\nПравки ожидаются завтра.' }) },
    { title, body: body.replace('are now', 'will be') })
  assert.equal(future.description, 'Правки ожидаются завтра.')
})

test('reserves one targeted rewrite for a broken digest and never retries a valid digest or provider outage immediately', async () => {
  for (const [kind, expected] of [['broken', 2], ['valid', 1], ['outage', 1]]) {
    const storage = store()
    const prompts = []
    const ai = { run: async (_model, input) => {
      prompts.push(input.messages)
      assert.equal((await storage.get('news')).attempts, prompts.length)
      if (kind === 'outage') throw new Error('unavailable')
      if (kind === 'broken' && prompts.length === 1) return { response: 'Нoвости игры\nПропущенные детaли' }
      return { response: 'Подробности рейда в Забытом Городе\nДля входа нужен амулет.' }
    } }
    const input = rss(item(1, body('The raid requires an amulet.')))
    const result = await refresh(storage, ai, cutoff, async () => new Response(input), now, () => 0)
    assert.equal(prompts.length, expected)
    assert.equal(result.translated, kind === 'outage' ? 0 : 1)
    if (expected === 2) {
      assert.notEqual(prompts[1][0].content, prompts[0][0].content)
      assert.equal(prompts[1][1].content, prompts[0][1].content)
    }
  }
})

test('quality review respects daily and per-cycle caps, preserving verified fallback on rejection', async () => {
  for (const used of [0, 39]) {
    const storage = store()
    await storage.put('news', { queue: [], published: [], attempts: used, day: '2026-12-04' })
    let calls = 0
    const ai = { run: async () => {
      calls++
      if (calls % 2 === 0) throw new Error('retry unavailable')
      return { response: 'Урон Frost Breath повышен на 10%.\nУрон Frost Breath повышен на 10%.' }
    } }
    const input = rss(...Array.from({ length: 6 }, (_, index) => item(index + 1, body('Frost Breath damage reduced by 10%.'))))
    const result = await refresh(storage, ai, cutoff, async () => new Response(input), now, () => 0)
    const saved = await storage.get('news')
    assert.equal(calls, used ? 1 : 5)
    assert.equal(saved.attempts, used + calls)
    assert.equal(result.translated, used ? 1 : 3)
    for (const entry of saved.published) {
      assert.equal(entry.title, 'Изменения баланса WoW Forever')
      assert.doesNotMatch(JSON.stringify(entry), /повышен/)
    }
  }
})

test('keeps visible words separate and excludes hidden markup from text and forum links', () => {
  const root = 'https://us.forums.blizzard.com/en/wow/t/'
  const hidden = '<!-- note --><style>hidden</style><script> ' + root + '123 </script>'
  const story = parseSource(rss(item(1, body('Raid' + hidden + 'opens. ' + root + '456'))))[0]
  assert.equal(story.body, 'Raid opens. ' + root + '456')
  assert.deepEqual(story.sourceBlizzardLinks, [root + '456'])
})

for (const [field, wrap] of [['context', description], ['body', body]]) {
  test('ignores literal template tags in text elements inside hidden ' + field, () => {
    const root = 'https://us.forums.blizzard.com/en/wow/t/'
    for (const element of ['textarea', 'title']) {
      for (const literal of ['<template>', '</template>']) {
        const hidden = '<template><' + element + '>' + literal + '</' + element + '>old ' + root + '123 </template>'
        const story = parseSource(rss(item(1, wrap('Raid' + hidden + 'opens. ' + root + '456'))))[0]
        assert.equal(story[field], 'Raid opens. ' + root + '456')
        assert.deepEqual(story.sourceBlizzardLinks, [root + '456'])
      }
    }
  })

  test('drops nested templates and their links without losing visible ' + field, () => {
    const root = 'https://us.forums.blizzard.com/en/wow/t/'
    const hidden = '<template id="preview">Old buff <TEMPLATE><a href="' + root + '123">old</a></TEMPLATE>' +
      ' ' + root + '234 </template>'
    const story = parseSource(rss(item(1, wrap('Raid' + hidden + 'opens. <a href="' + root + '456">Details</a>'))))[0]
    assert.equal(story[field], 'Raid opens. Details')
    assert.deepEqual(story.sourceBlizzardLinks, [root + '456'])
  })
}

test('extracts only explicit official forum topics and posts, keeping at most six distinct original links', async () => {
  const root = 'https://us.forums.blizzard.com/en/wow/t/'
  const post = root + 'hotfixes/1234/5'
  const topics = Array.from({ length: 7 }, (_, index) => root + (index + 10))
  const markup = '<!-- <a href="' + root + '55">hidden</a> -->' +
    '<script>"' + root + '66"</script><img src="' + root + '77">' +
    '<a data-href="' + root + '11" href="' + post + '">Blue post</a> ' +
    'https://us.forums.blizzard.com.example.org/en/wow/t/1234/5 ' +
    root + '1234/6?unexpected=true ' + root + '1234/7/8 ' + post + ' ' + topics.join(' ')
  const input = rss(item(1, body(markup)))
  const expected = [post, ...topics.slice(0, 5)]
  assert.deepEqual(parseSource(input)[0].sourceBlizzardLinks, expected)
  const storage = store()
  await refresh(storage, { run: async () => ({ response: 'Изменения рейдов\nОбновили список рейдовых правок.' }) },
    cutoff, async () => new Response(input), now, () => 0, { discordPublishSince: cutoff })
  const saved = await storage.get('news')
  assert.deepEqual(saved.discordPrepared[0].sourceBlizzardLinks, expected)
  assert.deepEqual(saved.published[0].sourceBlizzardLinks, expected)
})

test('persists rollout status from source and leaves historical delivery hashes alone when only forum URLs change', async () => {
  const storage = store()
  let calls = 0
  const ai = { run: async () => {
    calls++
    return { response: 'Плановые изменения подземелий\nИсправили механику боя с боссом.' }
  } }
  const check = (post, time) => refresh(storage, ai, cutoff, async () => new Response(rss(item(1,
    body('These hotfixes are now live. <a href="https://us.forums.blizzard.com/en/wow/t/1234/' + post + '">Blue post</a>')))),
    time, () => 0, { discordPublishSince: cutoff })
  await check('5', now)
  const saved = await storage.get('news')
  assert.match(saved.published[0].status, /Уже в игре/)
  assert.equal(saved.discordPrepared[0].status, saved.published[0].status)
  await check('6', now + 300000)
  assert.equal(calls, 1)
  assert.equal((await storage.get('news')).published[0].sourceHash, saved.published[0].sourceHash)
})

test('ignores a fake href inside another attribute and still reads the actual forum target', () => {
  const root = 'https://us.forums.blizzard.com/en/wow/t/'
  const raw = '<a title="hint href=\'' + root + '55\'" href="' + root + '56">Post</a>'
  assert.deepEqual(parseSource(rss(item(1, body(raw))))[0].sourceBlizzardLinks, [root + '56'])
})

test('literal generic headline from a valid provider response needs no second call', async () => {
  const storage = store()
  let calls = 0
  await refresh(storage, { run: async () => {
    calls++
    return { response: 'Изменения баланса WoW Forever\nУрон Frost Breath снижен на 10%.' }
  } }, cutoff, async () => new Response(rss(item(1, body('Frost Breath damage reduced by 10%.')))), now, () => 0)
  assert.equal(calls, 1)
})

test('a failed second reservation stops the cycle before attempting a rewrite', async () => {
  const storage = store()
  const put = storage.put.bind(storage)
  storage.put = async (key, state) => {
    if (key === 'news' && state.attempts === 2) throw new Error('cannot save reservation')
    await put(key, state)
  }
  let calls = 0
  const ai = { run: async () => { calls++; return { response: 'English text' } } }
  await assert.rejects(refresh(storage, ai, cutoff, async () => new Response(rss(item(1, body('Raid details.')))),
    now, () => 0), /cannot save reservation/)
  assert.equal(calls, 1)
  assert.equal((await storage.get('news')).queue.length, 1)
})

test('the rewrite receives the original terms and must pass the same numerical condition checks', async () => {
  const storage = store()
  const prompts = []
  const ai = { run: async (_model, input) => {
    prompts.push(input.messages)
    return { response: prompts.length === 1 ? 'Урон Чародейского выстрела повышен на 30%.\nНастроили урон охотников.' :
      'Исправления для охотников\nУрон Чародейского выстрела снижен на 30%.\n' +
      '- Урон Чародейского выстрела снижен на 30% только в PvP.\n- Урон Чародейского выстрела снижен на 70%.' }
  } }
  await refresh(storage, ai, cutoff, async () => new Response(rss(item(1, body('Arcane Shot damage reduced by 30%.')))), now, () => 0)
  assert.equal(prompts.length, 2)
  assert.match(prompts[1][0].content, /Arcane Shot = Чародейский выстрел/)
  const [article] = (await storage.get('news')).published
  assert.equal(article.title, 'Исправления для охотников')
  assert.equal(article.description, 'Урон Чародейского выстрела снижен на 30%.')
  assert.deepEqual(article.highlights, [])
})

test('repeated translation artifacts are filtered and request one clean rewrite', async () => {
  const storage = store()
  const xml = rss(item(555,body('Undermine Real crates have improved.')))
  let calls = 0
  const ai = { async run() {
    calls++
    return { response: 'Изменения наград\nНаграда стала ценнее.\n- ' + (calls === 1 ?
      'Награда в подземелье Подземелье.' : 'Содержимое ящиков за Undermine Real улучшили.') }
  } }
  await refresh(storage, ai, cutoff, async () => new Response(xml), now)
  assert.equal(calls,2)
  assert.deepEqual((await storage.get('news')).published[0].highlights,['Содержимое ящиков за Undermine Real улучшили.'])
})

test('independent verified changes survive a missing icon and inflected spelling', async () => {
  const body = 'Hunter\nLone Wolf now increases damage done while the Hunter has no pet by 15% (was 20%).\n' +
    'Priest\nImproved Mind Flay now increases Mind Flay damage per subsequent tick by 18/25% (was 10/20%).'
  const ai = { run: async () => ({ response: 'Изменения двух классов\nОбновили таланты жрецов и охотников.' }) }
  const abilities = [{ en: 'Mind Flay', name: 'Пытка разума', classSlug: 'priest' }]
  const result = await translateArticle(ai, { title: 'Class updates', body, abilities })
  assert.match(result.highlights.join(' '), /Одинокий волк.+20% → 15%/)
  assert.match(result.highlights.join(' '), /Улучшенная пытка разума.+18\/25%/)
})

test('keeps a connected clause in the same bullet when a balance fact is elsewhere', async () => {
  const line = 'С торговцем нельзя вступить в бой; у него есть задание для игроков.'
  const body = 'Frost Breath damage reduced by 10%.\nA vendor now offers a quest and cannot be attacked.'
  const ai = { run: async () => ({ response: 'Правки в подземелье\nИзменили торговца у входа.\n- ' + line }) }
  const result = await translateArticle(ai, { title: 'Raid adjustments', body })
  assert.ok(result.highlights.includes(line))
})
