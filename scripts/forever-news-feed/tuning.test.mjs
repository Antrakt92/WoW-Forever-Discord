import test from 'node:test'
import assert from 'node:assert/strict'
import { skillChanges, tuningBrief } from './tuning.mjs'

const spell = (classSlug, en, name) => ({ classSlug, en, name })
const maul = spell('druid', 'Maul', 'Трепка')
const poison = spell('rogue', 'Deadly Poison', 'Смертельный яд')
const shared = spell('hunter', 'Maul', 'Другая способность')
const text = 'Maul damage increased by 15%.'

test('numbers stay with the verified class even when spell names coincide', () => {
  const body = 'Druid\n' + text + '\nHunter\n' + text
  const rows = skillChanges(body, [maul, shared])
  assert.deepEqual(rows, ['Друид. «Трепка» — урон +15%.', 'Охотник. «Другая способность» — урон +15%.'])
  assert.deepEqual(skillChanges(body, [maul]), rows.slice(0, 1))
  assert.deepEqual(skillChanges(body, [maul, { ...maul }]), [])
  assert.deepEqual(skillChanges(body, [{ ...maul, classSlug:undefined }]), [])
})

test('class scope stops at NPCs, gaps, unlabelled sections and conditional or incomplete clauses', () => {
  for (const boundary of ['Boss: Underground', '[…]', 'Blackmaw Hold', 'Items and Spells', 'Quests', 'Dungeons']) {
    assert.deepEqual(skillChanges('Druid\n' + boundary + '\n' + text, [maul]), [])
  }
  assert.deepEqual(skillChanges('Druid\nMaul\ndamage increased by 15%.\nMaul damage increased by 10% while stunned.', [maul]), [])
  assert.deepEqual(skillChanges('Rogue:\nAssassination\nDeadly Poison damage increased by 35%.', [poison]),
    ['Разбойник. «Смертельный яд» — урон +35%.'])
})

test('hunter cooldowns, ranks, pet requirement and apostrophes survive without borrowing a boss change', () => {
  const title = 'Hunter Nerfs and Blackmaw Hold Purge Change'
  const body = [
    'Hunter', 'Damage on all ranks of Arcane Shot reduced by approximately 30%.',
    'Hunter’s Mark now grants 90 Ranged Attack Power at max rank (was 143), with lower ranks reduced proportionately.',
    'Strider Kick now shares a cooldown with Aimed Shot and Multi-Shot.',
    'Lone Wolf now increases damage done while the Hunter has no pet by 15% (was 20%).',
    'Volley now has a 30 second cooldown.', 'Dungeons', 'Arcane Shot damage increased by 77%.',
    'Blackmaw Hold', "Elder Bloodmane's Purge spell can no longer remove player buffs.",
  ].join('\n')
  const abilities = [['Arcane Shot', 'Чародейский выстрел'], ["Hunter's Mark", 'Метка охотника'], ['Volley', 'Град стрел'],
    ['Strider Kick', 'Удар долгонога'], ['Aimed Shot', 'Прицельный выстрел'], ['Multi-Shot', 'Залп']]
    .map(([en, name]) => spell('hunter', en, name))
  const result = tuningBrief({ title, body, abilities }).highlights.join('\n')
  assert.match(result, /всех рангов примерно −30%/)
  assert.match(result, /максимальном ранге 143 → 90\. Младшие ранги/)
  assert.match(result, /«Удар долгонога», «Прицельный выстрел» и «Залп»/)
  assert.match(result, /без питомца 20% → 15%/)
  assert.match(result, /Град стрел.*30 сек/)
  assert.doesNotMatch(result, /77%/)
  assert.doesNotMatch(skillChanges(body, abilities.slice(0, -1)).join('\n'), /общее время/)
  assert.doesNotMatch(skillChanges(body.replace('max rank', 'rank 3'), abilities).join('\n'), /Метка/)
  assert.equal(tuningBrief({ title, body: body.replace('Arcane Shot', 'Unknown Shot'), abilities }), undefined)
})

test('announced class tuning and live talent refunds keep separate leads and exact class conditions', () => {
  const title = 'Rogue Buffs and Tank Threat Changes'
  const lines = [
    'Druid', 'Maul threat generated is now on a multiplier of 1.2 (was 1.75).',
    'Rogue', 'Deadly Poison damage increased by 35%.',
    'Mutilate damage increased to 100% weapon damage (was 90%) and now deals 50% increased damage to Poisoned targets (was 20%).',
    'Shaman', 'Elemental', 'Lightning Mastery cooldown reduced to 2 minutes (was 3 minutes).',
    'Items', "Whitemane's Chapeau now correctly reduces the casting time of the Druid spell Revive.",
  ].join('\n')
  const abilities = [maul, poison, spell('rogue', 'Mutilate', 'Расправа'), spell('druid', 'Revive', 'Оживление'),
    spell('shaman', 'Lightning Mastery', 'Власть над молнией')]
  const notice = 'Изменения вступят в силу в два этапа.'
  const upcoming = tuningBrief({ title, body: lines, abilities }, notice)
  assert.equal(upcoming.description, notice)
  assert.match(upcoming.highlights.join('\n'), /Друид.*1,75 → 1,2/)
  assert.match(upcoming.highlights.join('\n'), /отравленным целям 20% → 50%/)
  assert.match(upcoming.highlights.join('\n'), /Шаман.*3 → 2 мин/)
  assert.match(upcoming.highlights.join('\n'), /Друид.*Вайтмейн.*Оживление/)
  assert.equal(tuningBrief({ title, body: lines, abilities }), undefined)
  assert.equal(tuningBrief({ title, body: lines.replace('Rogue', 'Druid'), abilities }, notice), undefined)
  assert.equal(tuningBrief({ title, body: lines.replace('increased by 35%', 'reduced by 35%'), abilities }, notice), undefined)
  const refund = 'Fixed an issue where some Priest and Hunter talents from the early development of Forever were unintentionally accessible. Talent points spent on these talents have been refunded.'
  const current = tuningBrief({ title:'Hotfixes', body: refund + '\n' + lines, abilities })
  assert.match(current.description, /вернули очки/)
  assert.doesNotMatch(current.description, /два этапа/)
})

test('pet healing is class-specific while writ rewards require the full matching level and payout', () => {
  const body = [
    'Reputation from Craftsman’s Writs have been increased.', "Craftsman's Writs are one-time completion quests.",
    'Hunter', 'All Pet Base Health increased by 25%.', 'All Pet Health Scaling increased by 25%.',
    'Pet auto attack damage reduced by 20%.', 'Mend Pet healing increased by 25%.',
    'Warlock', 'Health Funnel healing increased by 25%.', 'Professions',
    'Expert writs now give 225 reputation (was 125) and up to 2 gold 50 silver (was 1 gold). Expert writs now require level 20.',
  ].join('\n')
  const abilities = [spell('hunter', 'Mend Pet', 'Лечение питомца'), spell('warlock', 'Health Funnel', 'Канал здоровья')]
  const read = text => tuningBrief({ title:'Pet health', body:text, abilities }).highlights.join('\n')
  assert.match(read(body), /Охотник\. «Лечение питомца».*\+25%/)
  assert.match(read(body), /Чернокнижник\. «Канал здоровья».*\+25%/)
  assert.match(read(body), /20-го уровня.*125 → 225/)
  assert.doesNotMatch(read(body.replace('level 20.', 'level 30.')), /Умелец/)
  assert.equal(tuningBrief({ body: body.replace('Pet auto', 'Correction: Pet auto'), abilities }), undefined)
})
