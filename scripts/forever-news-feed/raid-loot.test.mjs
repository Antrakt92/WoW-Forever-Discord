import test from 'node:test'
import assert from 'node:assert/strict'
import { raidLoot } from './raid-loot.mjs'

const title = 'Over 300 New Items Discovered from the WoW: Forever’s Newest Raids'
const intro = "Over 300 new items were discovered yesterday from WoW: Forever's first raid tier."
const full = 'Full Bags\nPlate players have an item with a special effect granting bonus strength if their bags are completely full.'
const control = 'Anti-CC\nSome items reduce the chance of being hit by specific CC effects.'
const staff = 'Lock Picking\nThis staff looks like a key and has a unique effect: Key to the Kingdom. What could this key open?'
const body = [intro, full, 'Bonus Effects', control, staff].join('\n')

test('raid loot distinguishes the plate condition, partial control resistance and an unidentified key', () => {
  const result = raidLoot({ title, body })
  assert.match(result.title, /больше 300 новых предметов/)
  assert.match(result.description, /латников.*сил[еу].*сумках нет ни одного свободного места/)
  assert.match(result.highlights[0], /снижает шанс.*отдельные виды контроля/)
  assert.match(result.highlights[1], /посоха.*эффект Key to the Kingdom.*неизвестно/)
  assert.doesNotMatch(JSON.stringify(result), /ткан|иммунитет|Оникс|босс|доспех/iu)
})

test('a different story uses the current number and only its supported effects', () => {
  const other = raidLoot({ title: 'More than 425 New Items Discovered in WoW: Forever’s First Raid Tier',
    body: [intro.replace('300', '425'), control].join('\r\n') })
  assert.match(other.title, /больше 425/)
  assert.match(other.description, /контроля/)
  assert.deepEqual(other.highlights, [])
  assert.doesNotMatch(JSON.stringify(other), /300|латник|сил[ыу]|посох/)
})

test('disagreements, corrections and unrelated headlines cannot trigger an old raid digest', () => {
  for (const text of [body.replace('300', '320'), body.replace('first raid tier', 'new dungeons'),
    body + '\nOver 210 new items were discovered.', body + '\nCorrection: two of these effects were removed.',
    body.replace('were discovered', 'could be discovered'), intro, '', null]) {
    assert.equal(raidLoot({ title, body: text }), undefined)
  }
  for (const label of [title.replace('Forever', 'Classic'), title + ' on PTR', 'Raid loot', undefined]) {
    assert.equal(raidLoot({ title: label, body }), undefined)
  }
})

test('a deleted, modified or qualified effect does not leak into unrelated highlights', () => {
  for (const bags of [full.replace('Plate', 'Cloth'), full.replace('completely full', 'empty'),
    full + ' Only during raids.', full + '\nOnly during raids.', full + '\n' + full, full.split('\n')[1]]) {
    const result = raidLoot({ title, body: [intro, bags, control].join('\n') })
    assert.match(result.description, /контроля/)
    assert.doesNotMatch(JSON.stringify(result), /сумк|латник|ткан|сил[ыу]/)
  }
})
