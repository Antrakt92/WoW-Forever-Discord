import { localizedNote } from './localize.mjs'

// Match the complete source section, including every number. Never reuse
// reviewed copy if the upstream editor changes the mechanics.
const reviewed = new Map([
  ['foreverchanges-1.60.1.71427', {
    general: {
      hash: '0cad93d4219a1acae9f61a999b3a1cfd48af765eb1f671bcca1faaced03d1afb',
      lines: [
        'В клиент перенесли серверные правки за 8–13 декабря. Среди них — вторые бонусы за 4 части Т1, заказы ремесленников на 20-м и 35-м уровнях и изменения рецептов.',
        'Значения талантов, классовых и расовых способностей и предметов совпадают с уже действующими хотфиксами. Изменения баланса классов на 15 декабря в эту сборку не вошли.',
        'Данные взяты из файлов игры. Отдельных заметок Blizzard к сборке нет.',
      ],
    },
    'dungeons-and-raids': {
      hash: '6bc826bbc05a84ecff7d0fd6f94c95fd553a235d6067d9aca206613bc037de49',
      lines: [
        'Изменились названия боссов и боёв. В каждой паре сначала указано старое название.',
        'Hippogryph Rider → Sylvestris and Stormwraith',
        'Wild Hunt Tracker → Tracker Stillwind',
        'The Haunted → Kathris the Haunted',
        'Furbolg Shaman → Elder Tangleclaw',
        'The Fallen Warden → Sonya Darkhallow',
        'Yeti → Chillhowl',
        'Restoring the Polar God → The Restoration of Ala’ro',
        'У нескольких способностей боссов изменилась школа урона.',
        'Rotting Spit теперь наносит урон от тёмной магии вместо сил природы.',
        'Bulwark of Lost Seasons теперь наносит урон от магии льда вместо тёмной магии.',
        'Gruesome Wail теперь наносит физический урон вместо урона от сил природы.',
        'У боссов Serpent Sting переименовали в Serrated Barb. Урон стал физическим вместо урона от сил природы.',
      ],
      extra: [{ key: 'warlock', title: 'Чернокнижник', icon: 'https://foreverchanges.pro/icon/classicon_warlock.jpg', lines: [
        'Исправили описание «Жизнеотвода». Талант «Улучшенный жизнеотвод» увеличивает только количество получаемой маны. Расход здоровья остаётся прежним.',
      ] }],
    },
    items: { hash: 'bcf35dd5904f3b764df1cdfc7a53bba87f9afdd1c4d1026cb2153528ce3e34cf', lines: [] },
  }],
  ['foreverchanges-hotfix-2026-12-14', {
    general: {
      hash: '4c5deaf43818fe87c3dc56b8f99e02c3f8dc277325573ec9ec1444c471091119',
      lines: ['Изменения рейдовой добычи за 14 декабря. Ниже — сравнение со старыми значениями.'],
    },
    raids: {
      hash: 'e3b8d2b53f736ee205ecb1582df0b23f1c80eb7c5ae9bce4890d54859c5fdc6e',
      lines: [
        'Изменили 377 рейдовых предметов. У 303 повысили уровень и характеристики. У остальных 74 изменили характеристики или эффекты без повышения уровня.',
        '92 предмета подняли с 65-го до 68-го уровня, 150 — до 70-го и 61 — до 72-го.',
        'Предметы из комплектов Spirit of Eskhandar и Scale of the Gods выросли с 65-го до 68-го, 70-го или 72-го уровня. Исключение — Eskhandar’s Pelt.',
        'Legwraps of Gathering Flame теперь дают до 44 к исцелению вместо 25 и до 15 к урону вместо 8. Если стоять на месте, оба бонуса удваиваются.',
        'Loop of Lingering Echoes даёт 38 к силе атаки вместо 36.',
        'Warplate of Burden при полных сумках даёт 10 к силе вместо 8. Уровень предмета повысили с 65 до 72.',
        'Featherstorm Longbow теперь 70-го уровня вместо 65-го. Storm Shot наносит 90–134 ед. урона от сил природы вместо 85–125.',
        'Blizzard: «В первой половине каждого рейда мы в основном делаем добычу полезнее. Во второй половине мы также немного повышаем уровень предметов».',
      ],
    },
    'tier-1-sets': {
      hash: '9db45dcbd41c10767d4783638a89bebdaa7d247f7aa25f5978b738eb2892de1f',
      lines: [
        'У всех частей Т1 повысили уровень и характеристики. Раньше все они были 65-го уровня.',
        'Шлемы теперь 68-го уровня.',
        'Наплечники, перчатки и обувь — 70-го.',
        'Нагрудники и поножи — 72-го.',
        'Изменения затронули все варианты комплектов Glory, Wildstalker, Grimstitch, Manaflare, Demonheart, Conviction, Justice, Spiritcaller и Grovekeeper.',
      ],
    },
  }],
])

const english = /\b(?:is|are|has|have|was|were|now|instead|when|while|increased|reduced|deals|grants|fixed|costs|causes|will|can|longer|should|changed|their|your)\b/iu

// Keep proper names, stat abbreviations and name changes. A Russian category
// or introductory sentence alone is not evidence that the note was translated.
function untranslated(text) {
  const prose = text.replace(/https?:\/\/\S+/gu, '').replace(/^Данные игры · /u, '')
  if (/^(?:Blizzard|ForeverChanges|[a-z0-9]+(?:-[a-z0-9]+)+)$/u.test(prose)) return false
  return english.test(prose) ||
    /\b(?:damage|healing|health|mana|cooldown|cost|duration|range)\s+(?:up|down|reduction|bonus|increase|decrease|doubled|removed|adjusted|increases|decreases)\b/iu.test(prose) ||
    (!/[а-яё]/iu.test(prose) && !/^[A-Z][a-zA-Z’' -]+ → [A-Z][a-zA-Z’' -]+$/u.test(prose) && /[a-z]{3}/u.test(prose)) ||
    /(?:\b[a-z]{2,}\s+){3}[a-z]{2,}\b/u.test(prose)
}

export async function russianArticle(entry, article, fingerprint) {
  const copy = reviewed.get(entry.guid)
  const sections = []
  for (const section of article.sections) {
    const revision = copy?.[section.key]
    const title = section.title === 'Tier 1 sets' ? 'Комплекты Т1' : section.title
    if (revision?.hash && revision.hash === await fingerprint(section.lines)) {
      if (revision.lines.length) sections.push({ ...section, title, lines: revision.lines })
      if (revision.extra) sections.push(...revision.extra)
    } else sections.push({ ...section, title })
  }
  if (!sections.length || untranslated(entry.title) || sections.some(section =>
    untranslated(section.title) || section.lines.some(line => untranslated(localizedNote(line))))) return null
  return { ...article, sections }
}
