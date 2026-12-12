import { normalizePercentUnits } from './balance.mjs'

// Preserve line breaks and control bytes for the worker's existing validation.
export function cleanProse(line) {
  if (typeof line !== 'string') return ''
  return line.replace(/[\p{Zs}]+/gu, ' ').trim()
    .replace(/(?<!\p{L})Blizzard (подтвердил|объявил|выпустил|анонсировал)(?!\p{L})/gu, 'Blizzard $1а')
    .replace(/(?<!\p{L})Б[аэ]рроу Дипс(?!\p{L})/gu, 'Barrow Deeps')
    .replace(/(?<!\p{L})Хайджал Суммит(?!\p{L})/gu, 'Hyjal Summit')
    .replace(/Хайжал Саммит/gu, 'Hyjal Summit')
    .replace(/пластинчат(?:ых доспехах|ые доспехи)/gu, phrase => phrase.endsWith('ах') ? 'латах' : 'латы')
    .replace(/, делая (?:их|рейды|подземелья) более доступными для широкого спектра (?:рейдовых )?групп[.!]?$/iu, '.')
    .replace(/(\d+[–-]\d+)-го уровней(?!\p{L})/gu, '$1 уровней')
    .replace(/любимые mounts(?!\p{L})/gu, 'любимые маунты')
    .replace(/^Техническое обслуживание в регионе NA (?:теперь )?продлено до /u, 'В Северной Америке техработы продлили до ')
    .replace(/^Техническое обслуживание (.+?) продлено$/u, 'В $1 продлили техработы')
    .replace(/на живых серверах/gu, 'на игровых серверах')
    .replace(/^(?:заголовок|headline|лид|краткое содержание|ключевые изменения|итог|резюме):\s+/iu, '')
    .replace(/^(?:#{1,4} )?([-•] )?\*\*([^*]+)\*\*$/u, '$1$2')
}

// Do not translate a partial item name or silently finish a sentence the model cut off.
const fragments = /(?:\.{3}|…|[,;:–—→/-]|(?:^|\s)(?:и|или|но|чтобы|без|с|в|от|к|за|по|для|на|под|при|из|до|что|как|теперь|вместо|[а-яё]))[.!]?$/iu
const generic = /^(?:(?:изменения|новости|хотфикс|обновление)(?: в| для| по)? (?:world of warcraft|wow):? forever|почему (?:цифры|значения) отличаются|что (?:это значит|изменилось)|(?:читайте|прочитайте|смотрите|подробности|подробнее).{0,55}на wowhead)[.!?]?$/iu
const mojibake = /(?:[РС][\u0400-\u04ff\u0080-\u00bf\u2000-\u206f]){3}/u
const broken = /перезагрузк\p{L}* (?:последнего )?босса|(?:мы|я) (?:составил|подготовил|расскаж|собрал)|(?:до|вместо|было)\s*\)|(?:до|вместо)\s*\(было|окрутк\p{L}* охотник|репутационно закреп|эксплойтная перезагрузка|сухие пробежки|классовый тюнинг|situational utility|истощение жизни войны|из кложи|(?:^| )\p{L}+ая (?:Potion|Flask|Elixir) |(?:Potion|Flask|Elixir) [А-ЯЁ]\p{L}* (?:теперь|требует)|щит mana shield|улучшени[ея] игрового опыта/iu
const unsupported = /[^\p{Script=Cyrillic}\p{Script=Latin}\p{P}\p{S}\p{Zs}0-9]|[\p{Script=Cyrillic}][\p{Script=Latin}]|[\p{Script=Latin}][\p{Script=Cyrillic}]|\uFFFD/u

function complete(text) {
  if (!text || fragments.test(text) || generic.test(text) || broken.test(text) || mojibake.test(text) || unsupported.test(text)) return false
  for (const [left, right] of ['()', '[]', '«»', '“”']) {
    if (text.split(left).length !== text.split(right).length) return false
  }
  return text.split('"').length % 2 === 1
}

const unit = [
  ['min', /^(?:minutes?|mins?)\b|^мин(?:ут\p{L}*)?(?!\p{L})/iu],
  ['hour', /^(?:hours?|hrs?)\b|^час(?:а|ов)?(?!\p{L})/iu],
  ['sec', /^(?:seconds?|secs?)\b|^сек(?:унд\p{L}*)?(?!\p{L})/iu],
  ['bosses', /^boss(?:es)?\b|^босс(?:а|ов)?(?!\p{L})/iu],
  ['players', /^(?:players?|man)\b|^игрок(?:а|ов)?(?!\p{L})/iu],
  ['%', /^%/u],
]

const counts = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']

function* numbers(input, english) {
  // A spelled-out boss count must never validate an unrelated amount or a player count.
  if (english) input = input.replace(/\b[a-z]+(?= bosses?\b)/gi, word => {
    const n = counts.indexOf(word.toLowerCase())
    return n < 0 ? word : String(n)
  })
  const text = normalizePercentUnits(input)
    .replace(/\b(?:one|an?) (hour|minute|second)\b/gi, '1 $1')
    .replace(english ? /(?<=\d),(?=\d{3}(?:[^\d]|$))/g :
      /(?<=\d)[ \u00a0\u202f](?=\d{3}(?:[^\d]|$))/g, '')
  const values = []
  for (const match of text.matchAll(/\d{1,2}(?::\d\d)?\s*(?:am|pm)\b|\d{1,2}:\d\d|\d+(?:[.,]\d+)?/gi)) {
    const [digits] = match
    if (digits.includes(':') || /[ap]m$/i.test(digits)) {
      const [hour, minute = '00'] = digits.replace(/\s*[ap]m$/i, '').split(':')
      const h = /[ap]m$/i.test(digits) ? +hour % 12 + (/pm$/i.test(digits) ? 12 : 0) : +hour
      values.push({ value: h + ':' + minute, kind: 'clock' })
      continue
    }
    const before = text.slice(Math.max(0, match.index - 12), match.index)
    const after = text.slice(match.index + digits.length, match.index + digits.length + 28).replace(/^[- ]*/, '')
    const kind = /(?:^|\s)(?:ranks?|ранг\p{L}*) $/iu.test(before) || /^(?:(?:[йм]|го) )?ранг\p{L}*/iu.test(after)
      ? 'rank' : unit.find(([, re]) => re.test(after))?.[0]
    const previous = values.at(-1)
    const gap = text.slice(previous?.end ?? match.index, match.index)
    const item = { value: digits.replace(',', '.'), kind, end: match.index + digits.length }
    // "from 20 to 30 minutes" and "30 минут вместо 20" both express two durations.
    if (kind && previous && !previous.kind && /^ (?:to|до) $/iu.test(gap)) previous.kind = kind
    if (!kind && previous?.kind && /^ [\p{L}%]+\.? (?:\(was |вместо )$/iu.test(gap)) {
      item.kind = previous.kind
    }
    values.push(item)
  }
  for (const { value, kind } of values) yield [value, kind]
}

// Filter invented digits independently of the more specific balance and glossary checks.
// An unrelated count in the same article cannot substantiate a duration, rank or raid size.
export function supportedProse(text, source = '') {
  if (typeof text !== 'string' || !complete(text)) return false
  // Some fluent-looking translations confuse currency, containers and dungeons.
  if (/\bUndermine (?:Supply Crates?|Reals?)\b/i.test(source) &&
      /ящик\p{L}* (?:снабжения |с припасами )?(?:из )?подземелья|за реал(?:ы|ов)(?!\p{L})/iu.test(text)) return false
  if (/(?:ящик|сундук|контейнер)\p{L}* [^.!?]{0,80}выпуска\p{L}* [^.!?]{0,40}(?:добыч|наград|предмет)/iu.test(text) ||
      /(?:^|\s)\d+[-‑]игров\p{L}* рейд/iu.test(text)) return false
  if (/тканев\p{L}* (?:брон|доспех|экипиров)/iu.test(text) && !/\bcloth\b/i.test(source)) return false
  if (/\bwhat is (?:the )?shamans?[’']? niche\b[^?]*\?/i.test(source) &&
      /ниш\p{L}* [^.!?]{0,40}не определен/iu.test(text)) return false
  if (/what about Restoration Shamans\?/i.test(source) && /шаман/iu.test(text) &&
      /не (?:обсуждал|говорил|упоминал|затрагивал|рассмотрел)/iu.test(text) &&
      !/(?:did not|didn['’]t|never) (?:discuss|mention|talk about) (?:restoration )?shamans/i.test(source)) return false
  // Non-ASCII names can be legitimate (e.g. a guild). Require the actual
  // source spelling before accepting a stray word from another language.
  for (const [word] of text.matchAll(/\p{Script=Latin}+/gu)) {
    if (/[^\x00-\x7f]/u.test(word) && !source.includes(word)) return false
  }
  if (!/\d/.test(text)) return true
  if (/(?:одн(?:а|ой|у) из|друг(?:ая|ой)|неизвестн(?:ая|ой)) способност|(?:^|[.!?] )у способности,|(?:одн(?:о|ого) из|другое) заклинани/iu.test(text) &&
      !/[«»]/.test(text)) return false
  const evidence = [...numbers(source, true)]
  for (const [amount, kind] of numbers(text, false)) {
    if (!evidence.some(([value, type]) => amount === value && kind === type)) return false
  }
  return true
}

function key(text) {
  return text.toLowerCase().replace(/ё/g, 'е').replace(/[«»”“"]/g, '').replace(/[.!]+$/u, '').trim()
}

export function distinctProse(lines, previous = []) {
  const seen = new Set(previous.filter(Boolean).map(key))
  return lines.map(cleanProse).filter(text => {
    const normalized = key(text)
    if (!normalized || seen.has(normalized)) return false
    seen.add(normalized)
    return true
  })
}
