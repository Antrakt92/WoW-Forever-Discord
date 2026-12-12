const live = '🟢 Уже в игре'
const pending = '🟡 После перезапуска серверов'
const upcoming = '🔵 Анонсировано'
const test = '🟣 Тестовый сервер (PTR)'
const unknown = '⚪ Срок не указан'
const mixed = '🟡 Изменения вводятся поэтапно'

function evidence(text, weekly = false) {
  const ptr = /\b(?:PTR|(?:public )?test realms?)\b|тестов\p{L}* сервер/iu.test(text)
  const restart = /(?:with|after|following|during) (?:the |our )?(?:next |weekly |scheduled )*(?:(?:realm|server) )?restarts?|(?:после|при) (?:следующ\p{L}* |еженедельн\p{L}* )?(?:перезапуск|перезагруз)|(?:requires?|needs?) (?:a )?(?:realm|server) restart/iu.test(text)
  const later = weekly || /\b(?:will (?:go live|be (?:applied|released|deployed|implemented))|coming (?:soon|in a future patch)|planned for|not yet live|not live yet)\b|вступят в силу|ещ[её] не действуют|будут применены/iu.test(text)
  const active = /\b(?:now (?:on live servers|live|in effect)|already (?:live|in effect)|hotfixes have been applied|changes are live)\b|уже (?:в игре|действуют|на игровых серверах|вступили в силу)/iu.test(text)
  // A question or denial about rollout is not evidence. Keep unrelated follow-up questions separate.
  for (const sentence of text.split(/(?<=[.!?])\s+|\n/u)) {
    if (weekly && /\b(?:coming|maintenance|live|applied|deployed|delayed|postponed)\b/i.test(sentence) &&
        /\?|\b(?:rumou?red|rumou?rs?|possible|possibly|potential|speculation|may|might|could|if|delayed|postponed|went live|already|yesterday|tomorrow|today|coming (?!next week\b))\b/i.test(sentence)) return unknown
    if (!/\b(?:live|applied|in effect|restarts?|deployed|implemented|released|planned|coming|PTR|test realms?)\b|уже|вступят|перезапуск|перезагруз|применены|поэтапно|ещ[её] не действуют|тестов\p{L}* сервер/iu.test(sentence)) continue
    if (/\b(?:patch notes|livestream|stream|podcast|article|blog post) (?:is |are )?(?:now |already )?live\b/iu.test(sentence)) return unknown
    let statement = sentence.replace(/\bnot (?:yet live|live yet)\b|ещ[её] не действуют|\bMay \d{1,2}\b/giu, '')
    // “Announced some buffs” describes the scope of the announcement, not a partial rollout.
    if (weekly) statement = statement.replace(/\b(?:Blizzard has announced|alongside) some (?=(?!of\b)[a-z ,]{1,100}\b(?:buffs|nerfs)\b)/gi, '')
    if (/\?|\b(?:may|might|could|if|whether|when|some|not|never|unclear|unconfirmed)\b|n['’]t\b|возможно|неизвестно|некоторые|часть изменений|(?<!\p{L})(?:если|когда|ли|не)(?!\p{L})/iu.test(statement)) return unknown
  }
  if (/\bwill separately go live\b|поэтапно/iu.test(text)) return mixed
  if (active && (restart || later || ptr)) return unknown
  if (ptr) return restart || later ? unknown : test
  if (restart) return pending
  if (active) return live
  return later ? upcoming : unknown
}

// Scope the badge to the rollout statement. A patch date or a datamined build is not a launch announcement.
export function newsStatus({ title = '', context = '', body = '' }) {
  const lead = [title, context, body.split('\n')[0]].join('\n')
  if (!/\b(?:hotfix(?:es)?|patch(?:es)?|changes|adjustments|tuning|nerfs?|buffs?|buffed|nerfed|PTR)\b/i.test(lead)) return ''
  const weekly = /\b(?:buffs|nerfs|changes|class tuning) (?:are )?coming next week\b/i.test(title) &&
    /\bwith scheduled weekly maintenance next week, we(?:['’]ll|['’]re| will| are)\b/i.test(body)
  function rollout(text) {
    // Blizzard promises a later confirmation in each class block. It isn't a live notice.
    const notices = text.replace(/\bwe(?:['’]ll| will) confirm in the hotfixes update post once the changes are live\./gi, '')
    if (!weekly && notices !== text) return unknown
    return evidence(notices, weekly)
  }
  const all = rollout(lead + '\n' + body)
  if (all === mixed) return mixed
  return all === rollout(lead) ? all : unknown
}

export function patchStatus(entry, article) {
  if (article.provenance === 'game-data') return '⚪ По данным игры'
  const lines = (article.sections ?? []).flatMap(section => section.lines ?? [])
  const text = [entry.title, ...lines].join('\n')
  const titleStatus = evidence(entry.title ?? '')
  const status = evidence(text)
  if (status === mixed || status === titleStatus) return status
  const global = (article.sections ?? []).filter(s => s.key === 'general').flatMap(s => s.lines ?? [])
  if (global.some(line => /^(?:все (?:эти )?(?:изменения|исправления)|all (?:these )?(?:changes|hotfixes)) /iu.test(line) &&
      evidence(line) === status)) return status
  return unknown
}
