// Route by the source, never by the generated title. Preserve qualifiers for unannounced changes.
const formats = [
  [/\b(?:maintenance|downtime)\b/i, 'Lead with affected regions, date and hours with original time zones. Separate extensions from scheduled downtime.'],
  [/\b(?:alchemy|consumables?|recipes?|crafting|professions?)\b/i, 'Group recipes by common change. Give a representative before/after, exceptions, and where materials come from. Do not list every recipe.'],
  [/\b(?:tuning|buffs?|nerfs?|hotfixes?|class changes)\b/i, 'Prioritize affected abilities and conditions. Leave rank-by-rank detail to patch notes. Never generalize from one rank.'],
  [/\b(?:podcast|interview|responds?|q&a)\b/i, 'Lead with the most concrete answer and attribute it. Separate plans from commitments.'],
  [/\b(?:raid|dungeon|boss|lockouts?)s?\b/i, 'State access, dates, party size, reset, boss mechanic or reward only if present. Skip generic strategy advice.'],
  [/\b(?:gear|items?|loot|legendary|rewards?|trinkets?)\b/i, 'Describe who can use the item, how to get it, its effect and limits.'],
  [/\b(?:guide|how to|unlock|quest)\b/i, 'Give requirements and actions in order. Include the reward.'],
]
export function briefInstructions(title) {
  return (formats.find(([pattern]) => pattern.test(title))?.[1] ??
    'Give the concrete announcement, who it affects and what is still unknown only when it matters.') +
    ' For planned or datamined content preserve uncertainty. For fixes state what now works. ' +
    'Write like a guildmate. Name the actual change in the headline. Do not repeat the headline in the lead. ' +
    'No commentary about sources disagreeing, reasoning, conclusions, section labels or rhetorical questions. ' +
    'Use one line per useful point and stop when the reader has the facts. Aim for 450–850 characters for most stories. ' +
    'Finish every sentence. Avoid catalogues, blanket advice and terms like «в рамках обновления». '
}

const elixirs = 'All stat-increase Elixirs with a 30 minute duration have had their duration increased to 1 hour.'
const firewater = 'Winterfall Firewater and Distilled Firewater now last 30 minutes (was 20 minutes).'
const flask = /^Flask of (?:the Titans|Distilled Wisdom|Supreme Power|Chromatic Resistance) now requires 20 [A-Za-z ]+ \(was 30\) and 6 [A-Za-z ]+ \(was 10\)\.$/
function alchemy(body) {
  const lines = body.split('\n')
  if (!lines.some(line => line.startsWith(elixirs)) || !lines.includes(firewater)) return
  const highlights = ['Огненная вода Зимней Спячки и дистиллированная огненная вода действуют 30 минут вместо 20.']
  const flasks = new Set(lines.filter(line => flask.test(line)))
  if (flasks.size === 4) highlights.push('Изменили четыре рецепта настоев. Например, на настой титанов нужно 20 ед. Крови Грома вместо 30 и 6 порций масла каменного угря вместо 10.')
  if (lines.includes('Major Mana Potion now requires 2 Dreamfoil (was 3) and 1 Icecap (was 2).')) {
    highlights.push('На сильнейшее зелье маны теперь нужны 2 ед. снолиста вместо 3 и 1 ед. ледяного зева вместо 2.')
  }
  if (body.includes('Damaged Undermine Supply Crate\nNow provides significantly increased yields across the crate’s material pool, with stronger weighting toward high-demand raiding herbs.\nNow has a substantially increased chance to contain a rare bonus material in each crate.')) {
    highlights.push('В повреждённых ящиках с припасами из Нижней Шахты стало больше материалов. Чаще попадаются травы для рейдовых расходников и редкие реагенты.')
  }
  return {
    title: flasks.size === 4 ? 'На рейдовые настои теперь нужно меньше реагентов' :
      'Получасовые эликсиры на характеристики теперь действуют час',
    description: 'Эликсиры на характеристики, которые действовали 30 минут, теперь держатся час. Часовые эликсиры и зелья с коротким эффектом не меняли.',
    highlights,
  }
}

// Wowhead corrected its December 11 rank labels. Only the corrected revision explicitly
// confirms that the last rank did not change. Never apply the correction to an unknown draft.
const reviewed = new Map([
  ['384196', 'add66517e106b848b0791f78c84ffb42fe37c8ea0ed01b2feff0442405250a82'],
  ['384200', '07a06d30bf95837925c931d959786eb0da63e56b0508a68192484ce08b7f4c65'],
])
export async function reviewedBrief({ id, title, body }) {
  if (!reviewed.has(id)) return
  const bytes = new TextEncoder().encode(JSON.stringify([title, body]))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (Array.from(digest, n => n.toString(16).padStart(2, '0')).join('') !== reviewed.get(id)) return
  if (id === '384200') return alchemy(body)
  return {
    title: 'Магам и жрецам усилили щиты, чернокнижникам — «Похищение жизни»',
    description: 'Усилили только младшие ранги. Если уже пользуешься максимальным рангом, для тебя ничего не изменилось.',
    highlights: [
      'Маг. «Ледяная преграда» поглощает на 10–20% больше урона, «Щит маны» — на 8–20%. «Защита от огня» и «Защита от магии льда» стали сильнее на 15–30%.',
      'Жрец. «Слово силы: Щит» поглощает на 6,9–30% больше урона в зависимости от ранга.',
      'Чернокнижник. «Похищение жизни» вытягивает на 10–20% больше здоровья в секунду.',
    ],
  }
}

const recipes = new Map([
  ['Flask of the Titans', 'Настой титанов'], ['Gromsblood', 'Кровь Грома'],
  ['Stonescale Oil', 'Масло каменного угря'], ['Major Mana Potion', 'Сильнейшее зелье маны'],
  ['Dreamfoil', 'Снолист'], ['Icecap', 'Ледяной зев'], ['Winterfall Firewater', 'Огненная вода Зимней Спячки'],
])
export function recipeTerms(source) {
  return [...recipes].filter(([name]) => new RegExp('\\b' + name + '\\b', 'i').test(source))
    .map(([name, ru]) => name + ' = ' + ru)
}
