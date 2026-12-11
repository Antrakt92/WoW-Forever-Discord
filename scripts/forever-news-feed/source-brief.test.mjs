import test from 'node:test'
import assert from 'node:assert/strict'
import { directBrief, parseSource, translateArticle } from './worker.mjs'
import { newsCard, newsTextures, withNewsEmojis } from './discord.mjs'
import { supportedProse } from './editorial.mjs'
import { identifiedNewsAbilities } from '../forever-spell-icons/news-match.mjs'

const token = '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:123456789012345678>'
const card = { date: 1760000000000, id: '512345', title: 'Проверка', description: 'Коротко о балансе.' }
const spell = { classSlug: 'mage', name: 'Ледяная преграда', texture: 'spell_ice_lament', en: 'Ice Barrier' }
test('a new story keeps the source class, verb and amount through review and final rendering', async () => {
  const title = 'New class changes'
  const body = 'Mage\nIce Barrier damage increased by 17%.\nDungeons\nIce Barrier damage decreased by 12%.'
  const t = await translateArticle({ run: async () => ({ response: 'Изменили щит мага\nПоправили урон щита.\n- Маг. Урон «Ледяная преграда» снизили на 12%.' }) },
    { title, body, abilities: [spell] })
  assert.deepEqual(t.highlights, ['Маг. «Ледяная преграда» — урон +17%.'])
  const base = newsCard({ ...card, ...t })
  const textures = newsTextures(base, [spell])
  assert.deepEqual(textures, ['classicon_mage', spell.texture])
  const actual = withNewsEmojis(base, [spell], new Map(textures.map(t => [t, token]))).embeds[0]
  assert.equal(actual.description.split(token).length, 3)
  assert.ok(actual.description.includes('**+17%**'))
  assert.ok(!actual.description.includes('12%'))
  assert.equal(withNewsEmojis(base, [spell], new Map()), base)
})

test('tier groups display all nine verified class icons without a spell lookup and reject duplicate roles', async () => {
  const body = 'Raid drops\nTier Token Grouping\nHarbinger: Warrior, Shaman, Warlock\nSentinel: Paladin, Rogue, Priest\nWarden: Hunter, Mage, Druid'
  const groups = await directBrief({ title: 'Tokens', body })
  const base = newsCard({ ...card, ...groups })
  const textures = newsTextures(base)
  assert.equal(textures.length, 9)
  const out = withNewsEmojis(base, undefined, new Map(textures.map(t => [t, token])))
  assert.equal(out.embeds[0].description.split(token).length, 10)
  assert.equal(await directBrief({ title: 'Tokens', body: body.replace('Mage', 'Warrior') }), undefined)
})

test('short source preserves uncertainty and mixed recaps do not attach dates from another game', async () => {
  const teaser = await directBrief({ title: 'Pirate-Themed Raid', body:
    'developers have teased a new 10 Player Pirate-themed raid. Footage of the trailer is at the end of the podcast. potentially showing bosses such as an Ogre and a Dwarf pirate captain' })
  assert.match(teaser.title, /10 игроков/)
  assert.match(teaser.highlights[0], /Возможно/)
  const recap = await directBrief({ title: 'WoW Weekly', body: 'Watch the WoW: Forever Podcast – Get Ready for Raiding\nspecial guest Joardee as they dive into raiding with Lead Encounter Designer\nBCCA: Fury of the Sunwell Arrives January 14' })
  assert.doesNotMatch(JSON.stringify(recap), /14|Sunwell/)
  assert.match(recap.description, /Joardee/)
})

test('unknown fragments fail closed, named cooldown relationships do not attach an orphaned number', () => {
  assert.ok(!supportedProse('Клетка gần босса.'))
  assert.ok(supportedProse('Гильдия Éclair победила.', 'Éclair won'))
  assert.ok(!supportedProse('Цена снизилась до (было ).'))
  const hunter = { en: 'Strider Kick', classSlug: 'hunter' }
  const body = 'With new hotfixes on live servers, Hunters have been nerfed!\nnow has a 30 second cooldown.\nStrider Kick now shares a cooldown with Aimed Shot and Multi-Shot.'
  assert.deepEqual(identifiedNewsAbilities(body, [hunter, spell]), [hunter])
  assert.deepEqual(identifiedNewsAbilities(body.replace('Hunters','Enemies'), [hunter, spell]), [])
})

test('near-cap text beats decoration and an unverified icon is never rendered', () => {
  const base = newsCard({ ...card, description: 'а'.repeat(4050), highlights: ['Маг. Ледяная преграда.'] })
  const result = withNewsEmojis(base, [spell], new Map([['classicon_mage', token], [spell.texture, token]]))
  assert.equal(result.embeds[0].description, base.embeds[0].description)
  assert.ok(result.embeds[0].description.endsWith('Ледяная преграда.'))
})

test('deleted old bonuses and their links do not survive into the next digest', async () => {
  const title = 'Tier Set Bonuses Updated for WoW: Forever'
  const parse = diff => parseSource('<rss><channel><item><title>' + title + '</title>' +
    '<link>https://www.wowhead.com/news=436661</link><pubDate>2026-03-01T00:00:00Z</pubDate>' +
    '<content:encoded><![CDATA[Bonuses updated on live servers.\nShaman\nElemental\n' +
    '5 Set : Reduces the cooldown of your ' + diff + ']]></content:encoded></item></channel></rss>')[0]
  for (const diff of [
    '[del copy=true]Lava Burst spell by 1 sec.[/del][ins]Lightning Mastery spell by 30 sec.[/ins]',
    '<del>Old <strike>earlier</strike><a href="https://us.forums.blizzard.com/en/wow/t/123456/12">spell</a></del>' +
      '<ins>Lightning Mastery spell by 30 sec.</ins>',
  ]) {
    const item = parse(diff)
    assert.equal(item.sourceBlizzardLinks, undefined)
    assert.doesNotMatch(item.body, /Lava Burst|Old|earlier|1 sec/u)
    assert.deepEqual((await directBrief(item)).highlights, ['Шаман. В ветке «Стихии» «Власть над молнией» восстанавливается на 30 сек. быстрее.'])
  }
  assert.equal(await directBrief(parse('Lava Burst spell by 1 sec. Lightning Mastery spell by 30 sec.')), undefined)
})
