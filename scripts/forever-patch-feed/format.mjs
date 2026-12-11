import { patchStatus } from '../forever-spell-icons/status.mjs'
import { comparisonLine, spellRanks } from './comparisons.mjs'
import { validTexture } from '../forever-spell-icons/spellbook.mjs'
import { abilityLine } from '../forever-spell-icons/ability-line.mjs'

export const SITE = 'https://foreverchanges.pro'
export const NOTES = '/ru/patch-notes'
export const FEED = SITE + NOTES + '/feed.xml'

const colors = {
  warrior: 0xc69b6d, paladin: 0xf48cba, hunter: 0xaad372,
  rogue: 0xfff468, priest: 0xffffff, shaman: 0x0070dd,
  mage: 0x3fc7eb, warlock: 0x8788ee, druid: 0xff7c0a,
  undead: 0x77865a,
}
const entities = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', thinsp: ' ', ensp: ' ', emsp: ' ',
  laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', bdquo: '„', lsquo: '‘', rsquo: '’',
  mdash: '—', ndash: '–', minus: '−', times: '×', hellip: '…', rarr: '→', plusmn: '±',
}
const attributesPattern = String.raw`(?:"[^"]*"|'[^']*'|[^"'<>])*`
function rawTextPattern(tag) {
  // A self-closing SVG title is common and does not start a text region.
  const closing = tag === 'title' ? '(?<!/)>' : '>'
  return String.raw`<${tag}(?=[\s/>])${attributesPattern}${closing}[^]*?(?:<\/${tag}\s*>|$)`
}
const rawMarkup = ['script', 'style', 'title', 'textarea'].map(rawTextPattern).join('|')
const tagPattern = String.raw`<!--[^]*?(?:-->|$)|${rawMarkup}|<(/?)([a-z][\w:-]*)\b(${attributesPattern})>`
const xmlTagPattern = String.raw`<(/?)([^\s/<>"'!?=]+)(?=[\s/>])(${attributesPattern})>`
const rssScalars = new Set(['guid', 'title', 'link', 'pubdate'])
const voidTags = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link',
  'meta', 'param', 'source', 'track', 'wbr'])

function decode(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (original, entity) => {
    if (!entity.startsWith('#')) return Object.hasOwn(entities, entity) ? entities[entity] : original
    const number = entity[1].toLowerCase() === 'x'
      ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
      ? String.fromCodePoint(number) : original
  })
}

function visibleText(value) {
  // Non-whitespace C0 controls can expand to six bytes each in JSON.
  return value.replace(/\u0085/g, ' ').replace(/[\x00-\x08\x0e-\x1f\x7f-\x9f]/g, '')
}

function normalize(value) {
  return visibleText(value).replace(/\s+/gu, ' ').trim()
    .replace(/\s+([,.;:!?%)»])/gu, '$1').replace(/([«(])\s+/gu, '$1')
}

function markdown(value) {
  return visibleText(value).replace(/[\\`*_~|<>\[\]]/g, '\\$&')
}

function markdownUrl(url) {
  return url.replace(/[()\[\]\\]/g, symbol => '%' + symbol.charCodeAt(0).toString(16).toUpperCase())
}

function attr(attributes, name) {
  for (const [, key, quoted, singleQuoted, unquoted] of attributes.matchAll(
    /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
  )) {
    if (key.toLowerCase() === name) return decode(quoted ?? singleQuoted ?? unquoted ?? '')
  }
  return ''
}

export function isPatchGuid(guid) {
  return typeof guid === 'string' && /^foreverchanges-[\w.-]{1,512}$/.test(guid)
}

function readRssFields(item, cdata) {
  const fields = new Map()
  const stack = []
  let malformed = false
  const addField = (name, raw) => {
    const values = fields.get(name) ?? new Set()
    const value = raw.split(/\0(\d+)\0/).map((part, index) =>
      index % 2 ? cdata[Number(part)] : decode(part)).join('')
    values.add(normalize(value))
    fields.set(name, values)
  }

  for (const token of item.matchAll(new RegExp(xmlTagPattern, 'gi'))) {
    const [tag, closing, rawName, attrs] = token
    const name = rawName.toLowerCase()
    if (!closing) {
      const parent = stack.at(-1)
      if (parent) parent.nested = true
      if (!attrs.trimEnd().endsWith('/')) {
        stack.push({ name, start: token.index + tag.length })
      } else if (!parent && rssScalars.has(name)) {
        addField(name, '')
      }
      continue
    }
    const open = stack.pop()
    if (open?.name !== name) {
      malformed = true
    } else if (!stack.length && rssScalars.has(name)) {
      if (open.nested) malformed = true
      else addField(name, item.slice(open.start, token.index))
    }
  }
  return { fields, malformed: malformed || stack.length > 0 }
}

function* channelItems(feed) {
  const parents = []
  const itemElements = []
  let start
  let sawRoot = false
  let sawChannel = false
  for (const token of feed.matchAll(new RegExp(xmlTagPattern, 'gi'))) {
    const [tag, closing, rawName, attrs] = token
    const name = rawName.toLowerCase()
    const empty = attrs.trimEnd().endsWith('/')
    if (itemElements.length) {
      if (closing) {
        // Recover at the matching ancestor. The field reader rejects the item
        // if this skips an unclosed element, without losing the next item.
        const opening = itemElements.lastIndexOf(name)
        if (opening >= 0) itemElements.length = opening
        if (!itemElements.length) yield feed.slice(start, token.index)
      } else if (!empty) {
        itemElements.push(name)
      }
      continue
    }
    if (closing) {
      if (parents.pop() !== name) throw new Error('Invalid ForeverChanges RSS structure')
      continue
    }
    if (!parents.length) {
      if (sawRoot || name !== 'rss' || empty) throw new Error('Invalid ForeverChanges RSS structure')
      sawRoot = true
    }
    if (parents.length === 1 && name === 'channel') {
      if (sawChannel) throw new Error('Invalid ForeverChanges RSS structure')
      sawChannel = true
    }
    if (empty) continue
    if (name === 'item' && parents.length === 2 && parents[1] === 'channel') {
      start = token.index + tag.length
      itemElements.push(name)
    } else {
      parents.push(name)
    }
  }
}

export function readFeed(xml, { onIssue, onQuarantine } = {}) {
  const entries = new Map()
  const quarantined = new Set()
  if (xml.includes('\0')) throw new Error('Invalid ForeverChanges RSS document')
  const cdata = []
  const feed = xml.replace(/<!\[CDATA\[([^]*?)(?:\]\]>|$)|<!--[^]*?(?:-->|$)|<\?[^]*?(?:\?>|$)/g, (_token, value) =>
    value === undefined ? '' : `\0${cdata.push(value) - 1}\0`)
  let ordinal = 0
  let reportedIssues = 0
  function quarantine(guids, reason) {
    for (const guid of guids) {
      if (!isPatchGuid(guid) || quarantined.has(guid)) continue
      entries.delete(guid)
      quarantined.add(guid)
      onQuarantine?.(guid)
    }
    if (onIssue && reportedIssues < 10) {
      reportedIssues++
      onIssue({ ordinal, reason })
    }
  }
  for (const item of channelItems(feed)) {
    ordinal++
    const { fields, malformed } = readRssFields(item, cdata)
    const values = name => [...fields.get(name) ?? []]
    const guids = values('guid')
    const titles = values('title')
    const links = values('link')
    const dates = values('pubdate')
    if (malformed) {
      quarantine(guids, 'invalid-item')
      continue
    }
    if ([guids, titles, links, dates].some(values => values.length > 1)) {
      quarantine(guids, 'conflicting-fields')
      continue
    }
    const [guid] = guids
    const [title] = titles
    if (quarantined.has(guid)) continue
    let link
    try { link = new URL(links[0]) } catch {
      quarantine([guid], 'invalid-link')
      continue
    }
    const date = Date.parse(dates[0])
    const anchor = link.hash.slice(1)
    if (link.origin !== SITE || link.username || link.password ||
        !/^\/ru\/patch-notes(?:\/page\/(?:[2-9]|[1-9]\d+))?$/.test(link.pathname) || link.search ||
        !isPatchGuid(guid) || markdownUrl(link.href).length > 2000 ||
        guid !== 'foreverchanges-' + anchor ||
        !title || !Number.isFinite(date)) {
      quarantine([guid], 'invalid-item')
      continue
    }
    const previous = entries.get(guid)
    if (previous) {
      if (previous.title !== title || previous.link !== link.href || previous.date !== date) {
        quarantine([guid], 'conflicting-guid')
      }
      continue
    }
    entries.set(guid, { guid, title, link: link.href, anchor, date })
  }
  if (!ordinal) throw new Error('ForeverChanges RSS is empty or changed format')
  if (!entries.size) throw new Error('Unexpected ForeverChanges RSS item: no usable entries')
  return [...entries.values()].reverse().sort((a, b) => a.date - b.date)
}

function* articleTokens(html, start = 0) {
  const tags = new RegExp(tagPattern, 'gi')
  tags.lastIndex = start
  let templateDepth = 0
  let templateStart
  for (const token of html.matchAll(tags)) {
    if (token[2]?.toLowerCase() === 'template') {
      if (!token[1]) {
        if (templateDepth++ === 0) templateStart = token.index
        continue
      }
      if (templateDepth) {
        if (--templateDepth === 0) yield {
          0: html.slice(templateStart, token.index + token[0].length), index: templateStart,
        }
        continue
      }
    }
    if (!templateDepth) yield token
  }
  if (templateDepth) throw new Error('Unbalanced ForeverChanges template markup')
}

export function articleIndex(html) {
  const index = new Map()
  let listItem
  for (const token of articleTokens(html)) {
    const tag = token[2]?.toLowerCase()
    if (listItem && !html.slice(listItem.end, token.index).trim()) {
      if (!tag) {
        listItem.end = token.index + token[0].length
        continue
      }
      if (!token[1] && tag === 'div' && attr(token[3], 'class').split(/\s+/).includes('bt-build-id')) {
        const anchor = attr(listItem.attributes, 'id')
        if (!/^[\w.-]{1,512}$/.test(anchor) || index.has(anchor)) {
          throw new Error('Invalid or duplicate ForeverChanges patch anchor')
        }
        index.set(anchor, listItem.start)
      }
    }
    listItem = !token[1] && tag === 'li'
      ? { start: token.index, end: token.index + token[0].length, attributes: token[3] } : undefined
  }
  if (!index.size) throw new Error('ForeverChanges patch page changed format')
  return index
}

export function extractArticle(html, start) {
  let depth = 0
  for (const tag of articleTokens(html, start)) {
    if (tag[2]?.toLowerCase() !== 'li') continue
    depth += tag[1] ? -1 : 1
    if (!depth && tag[1]) return html.slice(start, tag.index + tag[0].length)
  }
  throw new Error('Patch entry ended unexpectedly')
}

function nodes(html) {
  const root = { tag: '', children: [] }
  const stack = [root]
  let end = 0
  for (const token of articleTokens(html)) {
    const current = stack.at(-1)
    if (token.index > end) current.children.push(html.slice(end, token.index))
    end = token.index + token[0].length
    const tag = token[2]?.toLowerCase()
    if (!tag) {
      if (/^<textarea(?=[\s/>])/i.test(token[0])) throw new Error('Patch contains unsupported text input')
      continue
    }
    if (token[1]) {
      if (tag !== current.tag) throw new Error('Unbalanced ForeverChanges patch markup')
      stack.pop()
      continue
    }
    const next = { tag, attrs: token[3], children: [] }
    current.children.push(next)
    if (!(voidTags.has(tag) || token[3].endsWith('/'))) stack.push(next)
  }
  if (stack.length !== 1) throw new Error('Unbalanced ForeverChanges patch markup')
  return root
}

function descendants(node, match, found = []) {
  for (const child of node.children) {
    if (typeof child === 'string') continue
    if (match(child)) found.push(child)
    descendants(child, match, found)
  }
  return found
}

function nodeText(node, omitted = []) {
  if (typeof node === 'string') return decode(node)
  if (omitted.includes(node.tag) || node.tag === 'svg') return ''
  if (node.tag === 'br') return ' '
  const content = node.children.map(child => nodeText(child, omitted)).join('')
  return ['p', 'div', 'section'].includes(node.tag) ? ' ' + content + ' ' : content
}

const hasClass = (node, name) => attr(node.attrs, 'class').split(/\s+/).includes(name)
const element = (node, tag) => node.children.find(child => child.tag === tag)

function linesIn(block) {
  const lines = []
  function collectNestedLists(node, label) {
    for (const child of node.children) {
      if (typeof child === 'string') continue
      if (child.tag === 'ul' || child.tag === 'ol') collect(child, label)
      else collectNestedLists(child, label)
    }
  }
  function collect(node, label = '') {
    for (const child of node.children) {
      if (typeof child === 'string') {
        const line = normalize(nodeText(child))
        if (line) lines.push(label ? `${label}: ${line}` : line)
        continue
      }
      if (/^h[4-6]$/.test(child.tag)) {
        label = normalize(nodeText(child))
      } else if (child.tag === 'li' || child.tag === 'p') {
        const line = normalize(nodeText(child, ['ul', 'ol']))
        if (line) lines.push(label ? `${label}: ${line}` : line)
        if (child.tag === 'li') collectNestedLists(child, label)
      } else if (['div', 'section', 'ul', 'ol'].includes(child.tag)) {
        const previousCount = lines.length
        const childLabel = collect(child, label)
        // A wrapper containing only a heading can label the following list.
        if (lines.length === previousCount) label = childLabel
      } else if (!['h3', 'summary'].includes(child.tag) && normalize(nodeText(child))) {
        throw new Error('Patch section contains unsupported content')
      }
    }
    return label
  }
  collect(block)
  return lines
}

function officialLink(href) {
  let url
  try { url = new URL(href) } catch { return undefined }
  if (url.protocol !== 'https:' || !/^(?:[a-z]+\.)?forums\.blizzard\.com$/i.test(url.hostname) ||
      url.username || url.password || url.port || markdownUrl(url.href).length > 2000) return undefined
  return url.href
}

function isClassPreview(figure) {
  if (figure.tag !== 'figure' || !hasClass(figure, 'pn-cc-thumb')) return false
  const children = figure.children.filter(child => typeof child !== 'string' || child.trim())
  const [anchor, caption] = children
  if (children.length !== 2 || anchor.tag !== 'a' || caption.tag !== 'figcaption') return false
  const path = attr(anchor.attrs, 'href')
  const image = element(anchor, 'span')
  const captionLink = element(caption, 'a')
  const captionLabel = normalize(attr(anchor.attrs, 'aria-label')) || 'Изменения классов с первого взгляда'
  return /^(?:\/ru)?\/patch-notes\/class-changes\/[\w.-]+$/.test(path) &&
    Boolean(image && hasClass(image, 'pn-cc-zoom') && attr(image.attrs, 'aria-hidden') === 'true') &&
    Boolean(captionLink && attr(captionLink.attrs, 'href') === path &&
      normalize(nodeText(caption)) === captionLabel)
}

function linkedAbilities(body) {
  const identities = new Map()
  const conflicting = new Set()
  for (const link of descendants(body, node => node.tag === 'a' && hasClass(node, 'pn-live-spell'))) {
    const id = attr(link.attrs, 'data-spell')
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(id) || id.length > 100) continue
    let url
    try { url = new URL(attr(link.attrs, 'href'), SITE) } catch { continue }
    if (url.origin !== SITE || url.username || url.password || url.search) continue
    const params = new URLSearchParams(url.hash.slice(1))
    const spellbook = /^(?:\/ru)?\/spellbook\/([a-z]+)$/.exec(url.pathname)
    const race = /^(?:\/ru)?\/racials$/.test(url.pathname)
    const key = spellbook ? 's' : race ? 'ability' : null
    if (!key || params.getAll(key).length !== 1) continue
    if (spellbook ? params.get(key) !== id || !id.startsWith(spellbook[1] + '-') :
      params.get(key) !== 'racial-' + id) continue
    const images = descendants(link, node => node.tag === 'img')
    if (images.length !== 1) continue
    const source = attr(images[0].attrs, 'src')
    const texture = /^\/icon\/([^/]+)\.jpg$/.exec(source)?.[1]
    const name = normalize(nodeText(link))
    if (!validTexture(texture) || !name || name.length > 160) continue
    const previous = identities.get(id)
    if (previous && (previous.name !== name || previous.texture !== texture)) conflicting.add(id)
    identities.set(id, { id, name, texture })
  }
  return [...identities.values()].filter(({ id }) => !conflicting.has(id))
}

const blizzardPreamble = /^Что говорит список изменений Blizzard\s*[:.]?$/iu

export function readArticle(html) {
  const [body, extraBody] = descendants(nodes(html), node => hasClass(node, 'bt-build-body'))
  if (!body) throw new Error('Patch body missing')
  if (extraBody) throw new Error('Patch has multiple candidate bodies')
  const official = new Set(descendants(body, node => node.tag === 'a')
    .map(node => officialLink(attr(node.attrs, 'href'))).filter(Boolean))
  const officialCoverage = new Set()
  const sections = []
  const general = []
  let hasClassPreview = false
  let snapshot = false
  function collect(parent, fromData = false) {
    const addGeneral = line => general.push(fromData ? `Данные игры · ${line}` : line)
    for (const child of parent.children) {
      if (typeof child === 'string') {
        const line = normalize(nodeText(child))
        if (line) addGeneral(line)
        continue
      }
      if (child.tag === 'p') {
        const line = normalize(nodeText(child))
        if (!fromData && blizzardPreamble.test(line)) {
          for (const link of descendants(child, node => node.tag === 'a')) {
            const href = officialLink(attr(link.attrs, 'href'))
            if (href && /^\/en\/wow\/t\/(?:[\w-]+\/)?[1-9]\d*\/[1-9]\d*\/?$/.test(new URL(href).pathname)) {
              officialCoverage.add(href)
            }
          }
        }
        if (!fromData && /^Хотфиксы? к клиенту .*в копии хотфиксов игровых миров, которую Raidbots сделал /iu.test(line)) {
          snapshot = true
        }
        if (line && !blizzardPreamble.test(line) &&
            !/^Попробуй эти изменения в дереве талантов:/iu.test(line)) addGeneral(line)
        continue
      }
      if (isClassPreview(child)) {
        hasClassPreview = true
        continue
      }
      const key = attr(child.attrs, 'data-class') || attr(child.attrs, 'data-topic')
      const details = child.tag === 'details'
      if ((child.tag === 'section' && key) || details) {
        const heading = details ? element(child, 'summary') : element(child, 'h3')
        const title = heading && normalize(nodeText(heading, ['small']))
        const lines = linesIn(child)
        if (details && !title && !key && child.children.every(node =>
          typeof node === 'string' || node.tag === 'p')) {
          lines.forEach(addGeneral)
          continue
        }
        if (!title) throw new Error('Patch section is missing its title')
        if (!lines.length) throw new Error('Patch section is missing its changes')
        const image = descendants(heading, node => node.tag === 'img')[0]
        const src = image ? attr(image.attrs, 'src') : ''
        const path = src.startsWith(SITE + '/') ? src.slice(SITE.length) : src
        let icon = path.length <= 180 && /^\/icon\/[\w.-]+\.(?:jpg|jpeg|png|webp)$/i.test(path) ? SITE + path : undefined
        if (!icon && Object.hasOwn(colors, key) && key !== 'undead') icon = SITE + `/icon/classicon_${key}.jpg`
        const dataNote = (details || fromData) && !hasClass(child, 'bt-note-said')
        const marked = dataNote ? lines.map(line => `Данные игры · ${line}`) : lines
        const id = key || attr(child.attrs, 'id') || title
        const existing = sections.find(section => section.key === id && section.title === title)
        if (existing) existing.lines.push(...marked)
        else sections.push({ key: id, title, icon, lines: marked })
        continue
      }
      if (child.tag === 'section' || child.tag === 'div') {
        collect(child, fromData || hasClass(child, 'bt-notes'))
      } else if (child.tag === 'ul' || child.tag === 'ol') {
        linesIn(child).forEach(addGeneral)
      } else {
        throw new Error('Patch contains unsupported content')
      }
    }
  }
  collect(body)
  if (hasClassPreview && !sections.some(({ key }) => Object.hasOwn(colors, key) && key !== 'undead')) {
    throw new Error('Patch is missing its full class notes')
  }
  if (general.length) sections.unshift({ key: 'general', title: 'Обновление', lines: general })
  if (!sections.length) throw new Error('Patch has no supported content')
  const provenance = officialCoverage.size ? 'official' : snapshot ? 'game-data' : undefined
  const abilities = linkedAbilities(body)
  const article = { sections, official: [...official], officialCoverage: [...officialCoverage], provenance }
  if (abilities.length) article.abilities = abilities
  return article
}

function splitDescription(text, limit = 3900) {
  const result = []
  while (text.length > limit) {
    const newline = text.lastIndexOf('\n', limit)
    const space = text.lastIndexOf(' ', limit)
    let end = newline > limit / 2 ? newline : space > limit / 2 ? space : limit
    end = inlineBoundary(text, end)
    result.push(text.slice(0, end))
    text = text.slice(end).trimStart()
  }
  if (text) result.push(text)
  return result
}

function inlineBoundary(text, end) {
  // Keep a surrogate pair and a Markdown escape together.
  const code = text.charCodeAt(end)
  if (code >= 0xdc00 && code <= 0xdfff) end--
  const emojiStart = text.lastIndexOf('<:wow_', end - 1)
  if (emojiStart > 0 && text[emojiStart - 1] !== '\\') {
    const emojiEnd = text.indexOf('>', emojiStart)
    if (emojiEnd >= end && /^<:wow_[a-z_0-9]+:\d{17,20}>$/.test(text.slice(emojiStart, emojiEnd + 1))) end = emojiStart
  }
  let backslashes = 0
  for (let index = end - 1; index >= 0 && text[index] === '\\'; index--) backslashes++
  return end - backslashes % 2
}

function shorten(text, limit) {
  return text.length <= limit ? text : text.slice(0, inlineBoundary(text, limit - 1)) + '…'
}

// ForeverChanges often supplies plain text. Match only verified spell names and inflections.
const spellEmojis = {
  // Spell 13813, 13809 and 20929 respectively in the Forever spellbook.
  explosive: '<:wow_explosive_trap:900000000000000007>',
  frost: '<:wow_frost_trap:900000000000000008>',
  shock: '<:wow_holy_shock:900000000000000009>',
}
const trapEnd = '(?:ая|ой|ую|ые|ых|ыми|ым) ловуш(?:к(?:а|е|и|у|ой|ами|ах|ам)|ек)'
const spellNames = new RegExp([
  String.raw`(?<![\p{L}\p{N}_])(?:`,
  `(?<explosive>Explosive Trap|Взрывн${trapEnd})|`,
  `(?<frost>Frost Trap|Ледян${trapEnd})|`,
  '(?<shock>Holy Shock|Шок(?:а|у|ом|е)? небес)',
  String.raw`)(?![\p{L}\p{N}_])`,
].join(''), 'giu')

function bulletText(line, showSpellIcons) {
  if (!showSpellIcons) return markdown(line)
  let offset = 0
  let formatted = ''
  const seen = new Set()
  for (const match of line.matchAll(spellNames)) {
    const spell = Object.keys(match.groups).find(key => match.groups[key] !== undefined)
    if (seen.has(spell)) continue
    seen.add(spell)
    const quote = line[match.index - 1] === '«' ? 1 : 0
    formatted += markdown(line.slice(offset, match.index - quote)) + spellEmojis[spell] + '\u00a0'
    offset = match.index - quote
  }
  return formatted + markdown(line.slice(offset))
}

function bullets(section, showSpellIcons, abilities, emojis, dataOnly) {
  const render = line => emojis ? abilityLine(line, abilities, emojis, markdown) : bulletText(line, showSpellIcons)
  const blocks = section.lines.map(line => {
    if (dataOnly && section.key === 'general') {
      // Keep the build date and observation time distinct from a release date.
      const source = /^Хотфиксы? к клиенту от (\d{1,2} \p{L}+), (?:впервые замеченный )?в копии хотфиксов игровых миров, которую Raidbots сделал (в|к) (\d\d:\d\d UTC \d{1,2} \p{L}+)\. Blizzard не публиковала к (?:нему|ним) заметок\. (.+)$/u.exec(line)
      if (source) {
        return comparisonLine(source[4], render, section.key) + '\n\n' +
          'Клиент от ' + source[1] + '. Снимок Raidbots ' + source[2] + ' ' + source[3] + '. Заметок Blizzard нет.'
      }
    }
    return spellRanks(line, section.key, abilities, render, dataOnly) ?? '• ' + comparisonLine(line, render, section.key)
  })
  return blocks.join(blocks.some(block => block.includes('\n')) ? '\n\n' : '\n')
}

function size(embed) {
  return (embed.title?.length ?? 0) + (embed.description?.length ?? 0) + (embed.author?.name.length ?? 0)
}

export function formatPatch(entry, article, byteLimit = Infinity,
  showSpellIcons = false, emojis) {
  const { sections, official, provenance, abilities } = article
  const status = patchStatus(entry, article)
  const descriptionLimit = Number.isFinite(byteLimit) ? 1550 : 3900
  const entryTitle = entry.title.replace(/,\s+(?=\d)/, ' ').replace(/\s+\d{4}\s+г\.$/u, '')
  const directBlizzard = Boolean(officialLink(entry.link))
  const kind = directBlizzard || provenance === 'official' ? 'Хотфикс Blizzard'
    : provenance === 'game-data' ? 'Изменения из игровых данных' : undefined
  const labeledTitle = kind ? entryTitle.replace(/^Хотфикс(?: Blizzard)?(?=\s+|$)/u, kind) : entryTitle
  const title = shorten(markdown('WoW Forever · ' + labeledTitle), 220)
  const header = { color: 0xdeac54 }
  const embeds = [header]
  const general = []
  for (const section of sections) {
    const description = bullets(section, showSpellIcons,
      abilities?.filter(({ id }) => id.startsWith(section.key + '-')), emojis, provenance === 'game-data')
    if (!section.icon) {
      general.push(`**${shorten(markdown(section.title), 256)}**\n${description}`)
      continue
    }
    for (const part of splitDescription(description, descriptionLimit)) {
      embeds.push({
        author: { name: shorten(visibleText(section.title), 256), icon_url: section.icon },
        color: Object.hasOwn(colors, section.key) ? colors[section.key] : 0x77865a,
        description: part,
      })
    }
  }
  const primaryUrl = markdownUrl(entry.link)
  if (primaryUrl.length > 2000) throw new Error('Patch source link is too long')
  const externalUrls = official.map(markdownUrl).filter(url => url !== primaryUrl && url.length <= 2000)
  const sources = [`[${directBlizzard ? 'Blizzard' : 'ForeverChanges'}](${primaryUrl})`,
    ...externalUrls.map((link, index) => {
      const number = index + (directBlizzard ? 2 : 1)
      return `[Blizzard${number > 1 ? ` ${number}` : ''}](${link})`
    })]
  const headerSources = []
  while (sources.length && [...headerSources, sources[0]].join(' · ').length <= 520) {
    headerSources.push(sources.shift())
  }
  const sourceLine = headerSources.join(' · ')
  const summary = general.filter(group => /^\*\*(?:Классы|Игрок против игрока|Обновление)\*\*/u.test(group))
  const intro = summary.join('\n\n').replace('**Игрок против игрока**', '**PvP**')
  const headerWith = text => [status, text, sourceLine].filter(Boolean).join('\n\n')
  const fitsIntro = intro && intro.length <= 1350 && headerWith(intro).length <= descriptionLimit
  const headerText = headerWith(fitsIntro ? intro : '')
  if (headerText) header.description = headerText
  const rest = fitsIntro ? general.filter(group => !summary.includes(group)) : general
  const descriptions = splitDescription(rest.join('\n\n'), descriptionLimit)
  for (const description of [...descriptions, ...sources]) embeds.push({ description, color: 0xdeac54 })

  const messages = []
  let batch = []
  let characters = 0
  let bytes = 0
  const encoder = new TextEncoder()
  const mentions = { parse: [] }
  const flags = 4096
  if (embeds.length <= 10 && size({ ...header, title }) + embeds.slice(1).reduce((total, embed) => total + size(embed), 0) <= 6000) {
    const single = { embeds: [{ ...header, title }, ...embeds.slice(1)], allowed_mentions: mentions, flags }
    if (!Number.isFinite(byteLimit) || encoder.encode(JSON.stringify(single)).length <= byteLimit) return [single]
  }
  const envelopeBytes = encoder.encode(JSON.stringify({ embeds: [], allowed_mentions: mentions, flags })).length
  // The number of cards is an upper bound on the number of messages.
  const numberedTitle = `${title} · ${embeds.length}/${embeds.length}`
  for (const embed of embeds) {
    const embedBytes = Number.isFinite(byteLimit) ? encoder.encode(JSON.stringify(embed)).length : 0
    const embedCharacters = size(embed)
    if (batch.length && (batch.length === 10 || characters + embedCharacters > 6000 ||
        bytes + embedBytes + 1 > byteLimit)) {
      messages.push(batch)
      batch = []
    }
    if (!batch.length) {
      characters = embedCharacters + numberedTitle.length
      const withTitle = { ...embed, title: numberedTitle }
      bytes = Number.isFinite(byteLimit) ? envelopeBytes + encoder.encode(JSON.stringify(withTitle)).length : 0
    } else {
      characters += embedCharacters
      bytes += embedBytes + 1
    }
    batch.push(embed)
  }
  messages.push(batch)
  return messages.map((parts, index) => ({
    embeds: [{ ...parts[0], title: messages.length === 1 ? title : `${title} · ${index + 1}/${messages.length}` }, ...parts.slice(1)],
    allowed_mentions: mentions,
    flags,
  }))
}
