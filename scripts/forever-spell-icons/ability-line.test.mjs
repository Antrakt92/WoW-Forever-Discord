import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abilityLine, findNamedAbilities } from './ability-line.mjs'
import { identifiedNewsAbilities } from './news-match.mjs'

const icon = '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:223456789012345678>'
const emojis = new Map([['fire', icon]])
const short = { name: 'Огонь', texture: 'fire' }
const long = { name: 'Священный Огонь', texture: 'holy' }

test('a missing emoji cannot disambiguate a name or expose a shorter spell inside it', () => {
  const ambiguous = [short, { ...short, texture: 'other' }]
  assert.equal(abilityLine('Огонь', ambiguous, emojis, text => text), 'Огонь')
  assert.equal(abilityLine('Священный Огонь', [short, long], emojis, text => text), 'Священный Огонь')
  assert.deepEqual(findNamedAbilities('Священный Огонь', [short, long]), [long])
  assert.equal(abilityLine('Огонь и Огонь', [short], emojis, text => text), icon + '\u00a0Огонь и Огонь')
})

test('the source selects only full ability names and excludes matching NPC text after class sections', () => {
  const shot = { en: 'Shot', classSlug: 'hunter' }
  const aimed = { en: 'Aimed Shot', classSlug: 'hunter' }
  assert.deepEqual(identifiedNewsAbilities('Hunter\nChanged Aimed Shot.', [shot, aimed]), [aimed])
  assert.deepEqual(identifiedNewsAbilities('Hunter\nBuffed Aimed Shot.\nNPCs & Bosses\nNerfed Shot.', [shot, aimed]), [aimed])
})
