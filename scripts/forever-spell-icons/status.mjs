const live = '🟢 Уже в игре'
const pending = '🟡 После перезапуска серверов'
const upcoming = '🔵 Анонсировано'
const test = '🟣 Тестовый сервер (PTR)'
const unknown = '⚪ Срок не указан'
const mixed = '🟡 Изменения вводятся поэтапно'

function evidence(text) {
  const ptr = /\b(?:PTR|(?:public )?test realms?)\b|тестов\p{L}* сервер/iu.test(text)
  const restart = /(?:with|after|following|during) (?:the |our )?(?:next |weekly |scheduled )*(?:(?:realm|server) )?restarts?|(?:после|при) (?:следующ\p{L}* |еженедельн\p{L}* )?(?:перезапуск|перезагруз)|(?:requires?|needs?) (?:a )?(?:realm|server) restart/iu.test(text)
  const later = /\b(?:will (?:go live|be (?:applied|released|deployed|implemented))|coming (?:soon|in a future patch)|planned for|not yet live|not live yet)\b|вступят в силу|ещ[её] не действуют|будут применены/iu.test(text)
  const active = /\b(?:now (?:on live servers|live|in effect)|already (?:live|in effect)|hotfixes have been applied|changes are live)\b|уже (?:в игре|действуют|на игровых серверах|вступили в силу)/iu.test(text)
  // A question or denial about rollout is not evidence. Keep unrelated follow-up questions separate.
  for (const sentence of text.split(/(?<=[.!?])\s+|\n/u)) {
    if (!/\b(?:live|applied|in effect|restarts?|deployed|implemented|released|planned|coming|PTR|test realms?)\b|уже|вступят|перезапуск|перезагруз|применены|поэтапно|ещ[её] не действуют|тестов\p{L}* сервер/iu.test(sentence)) continue
    if (/\b(?:patch notes|livestream|stream|podcast|article|blog post) (?:is |are )?(?:now |already )?live\b/iu.test(sentence)) return unknown
    const statement = sentence.replace(/\bnot (?:yet live|live yet)\b|ещ[её] не действуют|\bMay \d{1,2}\b/giu, '')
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
  const all = evidence(lead + '\n' + body)
  if (all === mixed) return mixed
  return all === evidence(lead) ? all : unknown
}

export function patchStatus(entry, article) {
  if (article.provenance === 'game-data') return '⚪ Данные игры · срок не подтверждён'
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
