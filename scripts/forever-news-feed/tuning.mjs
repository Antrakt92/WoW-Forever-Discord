import { classLabels } from '../forever-interactions/commands.mjs'
import { classSections } from '../forever-spell-icons/news-match.mjs'

// Read narrowly defined numeric statements from the original lines. When a spell link
// has disappeared from RSS, never attach the orphaned number to the preceding spell.
const number = value => value.replace('.', ',')
const apostrophes = value => value.replace(/[’‘]/g, "'")
const plain = /^([A-Z][A-Za-z': -]+?) (damage|healing|threat) (increased|reduced|decreased) by (approximately )?(\d+(?:\.\d+)?)%\.$/
const allRanks = /^Damage on all ranks of (.+?) reduced by (approximately )?(\d+(?:\.\d+)?)%\.$/
const threat = /^(.+?) threat generated is now on a multiplier of (\d+(?:\.\d+)?) \(was (\d+(?:\.\d+)?)\)\.$/
const second = /^(.+?) now has a (\d+) second cooldown\.$/
const minutes = /^(.+?) cooldown reduced to (\d+) minutes? \(was (\d+) minutes?\)\.$/
const healing = /^(.+?) base healing value before modifiers increased by (\d+(?:\.\d+)?)%\.$/
const metrics = { damage: 'урон', healing: 'исцеление', threat: 'угроза' }

function classNames(abilities, slug) {
  const names = new Map()
  for (const { en, name, classSlug } of abilities) {
    if (slug !== classSlug || !en || !name) continue
    const key = apostrophes(en)
    names.set(key, names.has(key) ? null : name)
  }
  return names
}

function classChanges(slug, texts, names) {
  const lines = []
  for (const text of texts) {
    const action = plain.exec(text)
    const ranks = allRanks.exec(text)
    const multiplier = threat.exec(text)
    const cooldown = second.exec(text)
    const shorter = minutes.exec(text)
    const base = healing.exec(text)
    const name = names.get((action || ranks || multiplier || cooldown || shorter || base)?.[1])
    if (!name) continue
    const prefix = '«' + name + '» — '
    if (action) lines.push(prefix + metrics[action[2]] + (action[4] ? ' примерно' : '') +
      (action[3] === 'increased' ? ' +' : ' −') + number(action[5]) + '%.')
    if (ranks) lines.push(prefix + 'урон всех рангов ' + (ranks[2] ? 'примерно ' : '') + '−' + number(ranks[3]) + '%.')
    if (multiplier) lines.push(prefix + 'множитель угрозы ' + number(multiplier[3]) + ' → ' + number(multiplier[2]) + '.')
    if (cooldown) lines.push(prefix + 'время восстановления ' + cooldown[2] + ' сек.')
    if (shorter) lines.push(prefix + 'время восстановления ' + shorter[3] + ' → ' + shorter[2] + ' мин.')
    if (base) lines.push(prefix + 'базовое исцеление до применения модификаторов +' + number(base[2]) + '%.')
  }
  const has = line => texts.includes(line)
  if (slug === 'paladin' && names.get('Righteous Fury') && has('Righteous Fury bonus to all threat generated increased to 80% (was 33%).'))
    lines.push('«Праведное неистовство» — бонус к угрозе 33% → 80%.')
  if (slug === 'priest' && names.get('Mind Flay') &&
      has('Improved Mind Flay now increases Mind Flay damage per subsequent tick by 18/25% (was 10/20%).'))
    lines.push('«Улучшенная пытка разума» — бонус к урону каждого следующего тика «Пытки разума» вырос с 10/20% до 18/25% в зависимости от ранга таланта.')
  if (slug === 'shaman' && names.get('Lightning Bolt') && names.get('Chain Lightning') &&
      has('Call of Thunder talent now also reduces the mana cost of Lightning Bolt and Chain Lightning by 50%.'))
    lines.push('С талантом «Зов грома» заклинания «Молния» и «Цепная молния» расходуют на 50% меньше маны.')
  if (slug === 'rogue' && names.get('Mutilate') &&
      has('Mutilate damage increased to 100% weapon damage (was 90%) and now deals 50% increased damage to Poisoned targets (was 20%).'))
    lines.push('«Расправа» — урон от оружия 90% → 100%. Бонус по отравленным целям 20% → 50%.')
  if (slug === 'druid' && names.get('Lacerate') &&
      has('Lacerate weapon damage per stack increased to 20% (was 10%).') &&
      has('Lacerate weapon damage threat generated is now on a multiplier of 1.5 (was 3.33).') &&
      has('Lacerate damage-over-time threat generated is now on a multiplier of 2.3 (was 3.33).'))
    lines.push('«Растерзать» — урон от оружия за стак 10% → 20%. Множитель угрозы от удара 3,33 → 1,5, от периодического урона 3,33 → 2,3.')
  if (slug === 'hunter') {
    const cooldown = 'Strider Kick now shares a cooldown with Aimed Shot and Multi-Shot.'
    if (['Strider Kick', 'Aimed Shot', 'Multi-Shot'].every(key => names.get(key)) &&
        (has(cooldown) || has(cooldown + ' The tooltip for these will be updated in a future hotfix.')))
      lines.push('«Удар долгонога», «Прицельный выстрел» и «Залп» теперь используют общее время восстановления.')
    for (const text of texts) {
      const mark = /^(Hunter's Mark|Trueshot Aura) now grants (\d+) Ranged Attack Power at max rank \(was (\d+)\), with lower ranks reduced proportionately\.$/.exec(text)
      if (mark && names.get(mark[1])) lines.push('«' + names.get(mark[1]) + '» — сила атаки дальнего боя на максимальном ранге ' +
        mark[3] + ' → ' + mark[2] + '. Младшие ранги ослабили пропорционально.')
    }
    if (has('Lone Wolf now increases damage done while the Hunter has no pet by 15% (was 20%).'))
      lines.push('«Одинокий волк» — бонус к урону без питомца 20% → 15%.')
  }
  return lines.map(line => classLabels.get(slug) + '. ' + line)
}

export function skillChanges(body, abilities = []) {
  const lines = []
  for (const [slug, texts] of classSections(body)) {
    const names = classNames(abilities, slug)
    lines.push(...classChanges(slug, texts, names))
  }
  return [...new Set(lines)]
}

const writs = [
  ['Journeyman writs now give 175 reputation (was 75) and up to 1 gold (was 50 silver).',
    'Подмастерье — репутация 75 → 175, награда до 1 золотого.'],
  ['Expert writs now give 225 reputation (was 125) and up to 2 gold 50 silver (was 1 gold). Expert writs now require level 20.',
    'Умелец (с 20-го уровня) — репутация 125 → 225, до 2 золотых 50 серебряных.'],
  ['Artisan writs now give 300 reputation (was 200) and up to 6 gold (was 2 gold). Artisan writs now require level 35.',
    'Искусник (с 35-го уровня) — репутация 200 → 300, до 6 золотых.'],
]

export function tuningBrief({ title = '', body = '', abilities = [] }, rollout) {
  const source = new Set(apostrophes(body).split(/\r?\n/).map(line => line.trim()))
  const has = line => source.has(apostrophes(line))
  const buffs = skillChanges(body, abilities)
  const announced = rollout && title.startsWith('Rogue Buffs and Tank Threat Changes')
  const refunded = has('Fixed an issue where some Priest and Hunter talents from the early development of Forever were unintentionally accessible. Talent points spent on these talents have been refunded.')
  if ((announced || refunded) && buffs.some(s => /^Разбойник\..+урон .*\+\d/u.test(s)) &&
      buffs.some(s => s.startsWith('Друид.') && s.includes('множитель угрозы'))) {
    if (classNames(abilities, 'druid').get('Revive') && has('Whitemane’s Chapeau now correctly reduces the casting time of the Druid spell Revive.'))
      buffs.push('Друид. Шляпка Вайтмейн снова ускоряет «Оживление».')
    buffs.sort((a,b) => a.split('.')[0].localeCompare(b.split('.')[0], 'ru'))
    if (has('Bind-on-Pickup rewards from encounters are now restricted to players that were present when the boss was defeated. This includes the Tribute chest at the end of Dire Maul.'))
      buffs.push('Лут с привязкой при получении достанется только тем, кто присутствовал при убийстве босса. Это касается и сундука с данью в Забытом Городе.')
    return {
      title: announced ? 'Разбойников усилят, а танкам изменят набор угрозы' : 'Изменили баланс классов и вернули очки за недоступные таланты',
      description: announced ? rollout : 'Охотникам и жрецам вернули очки, вложенные в таланты, которые по ошибке можно было взять вне дерева.',
      highlights: buffs,
    }
  }
  if (has('All Pet Base Health increased by 25%.') && has('All Pet Health Scaling increased by 25%.') &&
      (has('Pet auto attack damage reduced by 20%.') ||
        has('Pet auto attack damage reduced by 20%. This is a fix to a bug that caused pets to unintentionally receive an increase to the damage they dealt.')) &&
      has("Craftsman's Writs are one-time completion quests.") &&
      has("Reputation from Craftsman's Writs have been increased.")) {
    return {
      title: 'Питомцам добавили здоровья, за заказы ремесленников дают больше репутации',
      description: 'Базовое здоровье питомцев и прибавку к нему от характеристик повысили на 25%. Урон автоатак снизили на 20%.',
      highlights: [...buffs, 'Каждый заказ ремесленников теперь можно выполнить только один раз.',
        ...writs.filter(([statement]) => has(statement)).map(([, line]) => line),
        ...(has('The destination for Craftsman’s Writs will now be marked on your map even if you do not yet have the requested item.') ?
          ['Место сдачи заказа отмечается на карте, даже если нужного предмета пока нет.'] : [])],
    }
  }
  if (title.startsWith('Hunter Nerfs and Blackmaw Hold') && buffs.some(s => /^Охотник\..+урон .*−\d/u.test(s)) &&
      has('Elder Bloodmane’s Purge spell can no longer remove player buffs.')) {
    return { title: 'Охотникам снизили урон и поправили бой в Крепости Черночревов',
      description: 'В Крепости Черночревов босс Elder Bloodmane больше не снимает с игроков баффы.',
      highlights: buffs }
  }
}
