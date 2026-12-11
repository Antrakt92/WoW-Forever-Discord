const preview = /^(?:(?:World of Warcraft|WoW):? )?Forever(?:'s)? Raid (?:Compendium|Guides?|Overview|Preview)(?=$|\s*[:–—-])/i
const otherTopic = /\b(?:hotfix(?:es)?|patch(?:es)?|tuning|class(?:es)?|specs?|buffs?|nerfs?|balance|weekly)\b/i
const heading = /^([A-Z][A-Za-z' -]{1,60}) Guides?$/
const groupSize = /^is (?:a|an|the first) (?:brand-new |new |returning )?([1-9]\d?)-player raid(?=[.,]| in | for |$)/
const attunement = /^This raid (?:does require|requires) (?:an? )?(faction-specific )?attunement quest chain(?:\.|, and we )/

function players(count) {
  if (count >= 11 && count <= 14) return 'игроков'
  if (count % 10 === 1) return 'игрок'
  return count % 10 >= 2 && count % 10 <= 4 ? 'игрока' : 'игроков'
}

// Require the introductory sentence to name the same raid as its heading.
// Only its next sentence can add access requirements. Later sections may
// discuss unrelated loot, classes and guides in the very same article.
export function raidPreview({ title = '', body = '' }) {
  if (!preview.test(title) || otherTopic.test(title) || !body) return
  const lines = body.replace(/[’‘]/g, "'").split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const raids = new Map()
  for (const [index, paragraph] of lines.entries()) {
    if (!/\d-player raid\b/.test(paragraph)) continue
    const name = heading.exec(lines[index - 1])?.[1]
    if (!name) return
    const intro = paragraph.startsWith('The ' + name + ' ') ? paragraph.slice(4) : paragraph
    if (!intro.startsWith(name + ' ')) return
    const rest = intro.slice(name.length + 1)
    const count = Number(groupSize.exec(rest)?.[1])
    if (!count || count < 2 || raids.has(name) || /\d-player raid.*\d-player raid/.test(rest)) return
    const next = rest.split(/(?<=\.) /)[1] ?? (rest.endsWith('.') ? lines[index + 1] : '')
    const requirement = attunement.exec(next)
    const label = name === "Onyxia's Lair" ? 'Логово Ониксии' : name
    const access = requirement ? ' Для входа пройди цепочку заданий' + (requirement[1] ? ' своей фракции.' : '.') : ''
    raids.set(name, { count, text: label + ' — ' + count + ' ' + players(count) + '.' + access })
  }
  if (raids.size < 2 || raids.size > 10) return
  return {
    title: 'Гайды по рейдам WoW Forever',
    description: /^Forever's first set of raids is live in just a few short hours[.,]/.test(lines[0])
      ? 'Первые рейды откроются через несколько часов.' : 'Сколько игроков собирать в каждый рейд.',
    highlights: [...raids.values()].sort((a, b) => a.count - b.count).map(raid => raid.text),
  }
}
