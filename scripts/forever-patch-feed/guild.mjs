import { isOfficialGuid, officialPostKey } from './official.mjs'
import { patchCriteria, spellSet, utcDay } from '../forever-spell-icons/patch-hint.mjs'
import { comparisonTags } from './comparisons.mjs'
import { commands, classLabels as labels } from '../forever-interactions/commands.mjs'
import { subscribe, sendSubscriptions, pendingSweep } from './subscriptions.mjs'

const valid = id => typeof id === 'string' && /^[1-9]\d{16,19}$/.test(id)
const clean = text => String(text ?? '').replace(/[\p{C}\s]+/gu, ' ').replace(/[\\@<>[\]*_~|#\x60]/g, '').trim().slice(0, 155)
const delivered = state => state?.hash && !state.pending && !state.retired && !state.tombstone && valid(state.ids?.[0])
const link = (env, channel, id) => 'https://discord.com/channels/' + env.DISCORD_GUILD_ID + '/' + channel + '/' + id
const ready = env => env.GUILD_CATALOG === 'true' && valid(env.DISCORD_GUILD_ID) && valid(env.DISCORD_CHANNEL_ID)
const newest = (a,b) => b.date - a.date || b.messageId.length - a.messageId.length || b.messageId.localeCompare(a.messageId)
const patchKey = 'guild:patches'

function hotfixMeta(entry, article, state) {
  const day = utcDay(entry.date)
  if (!day) return
  if (isOfficialGuid(entry.guid) && entry.kind === 'rolling' && article.provenance === 'official' &&
      officialPostKey(entry.link) && utcDay(Date.parse(entry.editorialDay)) === entry.editorialDay &&
      Math.abs(Date.parse(entry.editorialDay) - entry.date) < 2 * 86_400_000) {
    return { day: entry.editorialDay, hash: state.hash }
  }
  if (entry.guid !== 'foreverchanges-hotfix-' + day || entry.anchor !== 'hotfix-' + day ||
      !/^Хотфикс, /.test(entry.title) || !['official','game-data'].includes(article.provenance)) return
  const spells = spellSet(article.abilities)
  const coverage = article.provenance === 'official' && article.officialCoverage?.length === 1
    ? officialPostKey(article.officialCoverage[0]) : undefined
  if (coverage || spells) return { day, hash: state.hash, coverage, spells }
}

export async function indexPatch(store, env, entry, article) {
  if (!ready(env)) return
  try {
    const state = await store.get('patch:' + entry.guid)
    if (!delivered(state)) return
    const messageId = state.ids[0]
    const groups = article.sections.filter(s => labels.has(s.key) && s.lines?.length)
    const changes = groups.map(s => ({ key: s.key, tags: comparisonTags(s.lines, s.key) }))
    const hotfix = hotfixMeta(entry, article, state)
    const item = {
      guid: entry.guid, messageId, title: clean(entry.title), date: entry.date, changes,
      ...(hotfix && { hotfix }),
      publishedAt: Number(BigInt(messageId) >> 22n) + 1420070400000,
      post: officialPostKey(entry.link) ?? null,
    }
    const rows = await store.get(patchKey) ?? []
    const next = [item, ...rows.filter(r => r.guid !== entry.guid)].sort(newest).slice(0, 30)
    if (JSON.stringify(next) !== JSON.stringify(rows)) await store.put(patchKey, next)
  } catch { console.warn('Patch catalog update failed') }
}

async function current(store, env, criteria) {
  const rows = await store.get(patchKey) ?? []
  if (!rows.length) return []
  const states = await store.get(rows.map(r => 'patch:' + r.guid))
  return rows.filter(r => {
    const state = states.get('patch:' + r.guid)
    if (!delivered(state) || state.ids[0] !== r.messageId) return false
    if (!criteria) return true
    const hotfix = r.hotfix
    if (hotfix?.day !== criteria.day || state.hash !== hotfix.hash) return false
    if (criteria.spells) return hotfix.spells === criteria.spells
    return r.post || (hotfix.coverage && state.officialCoverage?.includes(hotfix.coverage))
  }).map(r => ({ ...r, url: link(env, env.DISCORD_CHANNEL_ID, r.messageId), classes: r.changes.map(c => c.key) }))
}

function active(env, now) {
  return ready(env) && env.DISCORD_DMS_ENABLED === 'true' && valid(env.DISCORD_BOT_ID) &&
    env.DISCORD_BOT_TOKEN && Date.parse(env.DISCORD_BOT_FROM) <= now
}

// Continue a large opt-in list independently of the feed's request budget.
export async function subscriptionSweep(store, env, now = Date.now(), transport = fetch) {
  if (!active(env, now)) return
  const verified = await store.get('guild:sync')
  if (!verified || now - verified > 30 * 60_000 || verified < Date.parse(env.DISCORD_BOT_FROM)) return
  await sendSubscriptions(store, env, await current(store, env), now, transport)
  const next = await pendingSweep(store, env, Date.now())
  if (next) await store.setAlarm(next)
}

export async function afterSync(store, env, now = Date.now()) {
  if (!ready(env)) return
  try {
    await store.put('guild:sync', now)
    if (active(env, now) && !await store.getAlarm()) await store.setAlarm(now + 1000)
  } catch { console.warn('Guild background work incomplete') }
}

async function related(store, env, links, hint) {
  if (!links.length) {
    const criteria = patchCriteria(hint)
    if (!criteria) return {}
    const matches = await current(store, env, criteria)
    return matches.length === 1 ? { url: matches[0].url } : {}
  }
  const keys = new Set(links.map(officialPostKey))
  if (keys.size !== 1 || keys.has(undefined)) return {}
  const [key] = keys
  const guid = await store.get('blizzardCoverage:' + key)
  if (guid) {
    const state = await store.get('patch:' + guid)
    if (delivered(state) && state.officialCoverage?.includes(key)) return { url: link(env, env.DISCORD_CHANNEL_ID, state.ids[0]) }
  }
  const exact = (await current(store, env)).filter(r => r.post === key)
  return exact.length === 1 ? { url: exact[0].url } : {}
}

function display(items) {
  return items.slice(0, 5).map(r => '[**' + (r.title || 'Обновление') + '**](<' + r.url + '>)' +
    (r.matches?.length ? ' · ' + [...new Set(r.matches)].map(c => labels.get(c)).join(', ') : '')).join('\n') ||
    'В последних публикациях подходящих записей пока нет.'
}

async function commandReply(store, env, data) {
  const { command, classes } = data
  if (command === 'подписки') return subscribe(store, active(env, Date.now()) ? env : { ...env, DISCORD_DMS_ENABLED: 'false' }, data)
  const news = await store.get('guild:news')
  if (command === 'статус') {
    const time = ms => ms ? '<t:' + Math.floor(ms / 1000) + ':R>' : 'нет данных'
    return 'Последняя проверка\nНовости — ' + time(news?.at) +
      (news?.blocked ? ' · есть проблемы с публикацией' : '') + '\nПатчи — ' + time(await store.get('guild:sync'))
  }
  if (command === 'новости') return display((news?.items ?? []).map(r => ({ ...r, url: link(env, env.DISCORD_NEWS_CHANNEL_ID, r.messageId) })))
  const patches = await current(store, env)
  if (command === 'патч') return display(patches.slice(0, 1))
  const tag = command === 'баффы' ? 'buff' : 'nerf'
  return display(patches.map(p => ({ ...p, matches: p.changes.filter(c => command === 'баланс'
    ? c.key === classes[0] : c.tags.includes(tag)).map(c => c.key) })).filter(p => p.matches.length))
}

// Only available over the private Worker binding. The public interactions Worker verifies Discord signatures.
export async function guildRequest(request, env, store) {
  const deny = () => new Response(null, { status: 403 })
  const { origin, pathname } = new URL(request.url)
  if (!ready(env) || origin !== 'https://guild.internal' || request.method !== 'POST') return deny()
  const data = await request.json().catch(() => null)
  if (!data || !valid(data.channelId)) return deny()
  if (data.channelId === env.DISCORD_NEWS_CHANNEL_ID) {
    if (pathname === '/links' && Array.isArray(data.links) && data.links.length <= 6)
      return Response.json(await related(store, env, data.links, data.hint))
    if (pathname === '/news' && Array.isArray(data.items) && data.items.length <= 10) {
      const items = data.items.filter(r => valid(r?.messageId) && Number.isFinite(r.date))
        .map(r => ({ title: clean(r.title), messageId: r.messageId, date: r.date })).sort(newest)
      if (data.blocked !== undefined && typeof data.blocked !== 'boolean') return deny()
      await store.put('guild:news', { items, at: Date.now(), blocked: data.blocked === true })
      return Response.json({ ok: true })
    }
  }
  const allowed = data.command === 'статус' ? [env.DISCORD_ALERT_CHANNEL_ID] : [env.DISCORD_CHANNEL_ID, env.DISCORD_NEWS_CHANNEL_ID]
  if (pathname !== '/commands' || data.guildId !== env.DISCORD_GUILD_ID || !allowed.includes(data.channelId) ||
      !valid(data.userId) || !valid(data.interactionId) || !commands.some(c => c.name === data.command) ||
      !Array.isArray(data.classes) || data.classes.length > labels.size || !data.classes.every(c => labels.has(c)) ||
      (data.command === 'баланс' && data.classes.length !== 1)) return deny()
  return Response.json({ content: await commandReply(store, env, data) })
}

// A new operator-supplied probe label requests one read-only preflight, even before bot cutover.
export async function probeBot(store, env, transport = fetch) {
  const label = env.DISCORD_BOT_PROBE
  if (!ready(env) || !/^[a-z0-9-]{1,40}$/.test(label ?? '') || !env.DISCORD_BOT_TOKEN ||
      !valid(env.DISCORD_BOT_ID) || !valid(env.DISCORD_NEWS_CHANNEL_ID)) return
  const key = 'guild:probe'
  if ((await store.get(key))?.label === label) return
  const check = async (path, accept) => {
    try {
      const result = await transport('https://discord.com/api/v10/' + path, {
        method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(3500),
        headers: { Authorization: 'Bot ' + env.DISCORD_BOT_TOKEN },
      })
      if (!result.ok) {
        await result.body?.cancel()
        return result.status
      }
      return accept(await result.json()) ? 200 : 'mismatch'
    } catch { return 'unavailable' }
  }
  const identity = await check('users/@me', data => data.bot && data.id === env.DISCORD_BOT_ID)
  const channel = id => check('channels/' + id, data => data.id === id &&
    data.guild_id === env.DISCORD_GUILD_ID && [0,5].includes(data.type))
  const patches = identity === 200 ? await channel(env.DISCORD_CHANNEL_ID) : 'skipped'
  const news = identity === 200 && patches !== 429 ? await channel(env.DISCORD_NEWS_CHANNEL_ID) : 'skipped'
  await store.put(key,{ label, identity, patches, news })
  console.log('Bot preflight identity=' + identity + ' patches=' + patches + ' news=' + news)
}
