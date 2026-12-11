import test from 'node:test'
import assert from 'node:assert/strict'
import { raidPreview } from './raid-preview.mjs'

const title = "Forever Raid Compendium: Barrow Deeps, Onyxia's Lair, and Hyjal Summit"
const intro = "Forever's first set of raids is live in just a few short hours."
const chain = 'This raid does require a faction-specific attunement quest chain, and we have a guide.'
const lair = "Onyxia's Lair Guides\nOnyxia's Lair is a 40-player raid in World of Warcraft: Forever. " + chain
const deeps = 'Barrow Deeps Guides\nThe Barrow Deeps is a brand-new 10-player raid.'
const hyjal = 'Hyjal Summit Guides\nHyjal Summit is the first 20-player raid in World of Warcraft: Forever.'
const body = [intro, lair, deeps, hyjal, 'Biomes and More', 'A legendary staff for healers.', 'Class Guide Updates'].join('\n')

test('a raid compendium lists group sizes without assigning nearby gear or attunement to another raid', () => {
  const result = raidPreview({ title, body })
  assert.match(result.description, /через несколько часов/)
  assert.deepEqual(result.highlights, [
    'Barrow Deeps — 10 игроков.',
    'Hyjal Summit — 20 игроков.',
    'Логово Ониксии — 40 игроков. Для входа пройди цепочку заданий своей фракции.',
  ])
})

test('sizes, names, order and requirements come from each current section', () => {
  const revised = [deeps.replace('10-', '25-') + ' This raid requires an attunement quest chain.',
    lair.replace('40-', '12-').replace(chain, 'This raid does not require an attunement quest chain.'),
    hyjal.replaceAll('Hyjal Summit', 'New Peak').replace('20-', '21-')].join('\n')
  const result = raidPreview({ title: 'WoW: Forever Raid Guides', body: revised })
  assert.deepEqual(result.highlights, [
    'Логово Ониксии — 12 игроков.',
    'New Peak — 21 игрок.',
    'Barrow Deeps — 25 игроков. Для входа пройди цепочку заданий.',
  ])
  assert.doesNotMatch(result.description, /час/)
})

test('other stories, ambiguous sizes, unsafe headings and detached requirements do not get inferred', () => {
  for (const other of ['WoW: Forever Class Guides', 'Forever Raid Guides: Class Overview',
    'Forever Raid Compendium: Hunter Hotfixes', 'Forever Raid Guides: Hotfix', 'Raid Balance Patch']) {
    assert.equal(raidPreview({ title: other, body }), undefined)
  }
  for (const bad of [deeps, body + '\n' + deeps.replace('10-', '15-'), body.replace('10-', '10- or 20-'),
    body.replace('Barrow Deeps Guides', 'Hyjal Summit Guides'), body.replace('10-player', '0-player'),
    body.replaceAll('Hyjal Summit', '@everyone'), body.replace('is a 40-', 'was a 40-')]) {
    assert.equal(raidPreview({ title, body: bad }), undefined)
  }
  const detached = body.replace(chain, '') + '\nOther Raids\n' + chain
  assert.doesNotMatch(JSON.stringify(raidPreview({ title, body: detached })), /цепочк/)
})

test('only an adjacent and unconditional statement adds an attunement', () => {
  const required = 'This raid requires a faction-specific attunement quest chain.'
  for (const separator of [' ', '\n']) {
    const updated = body.replace(' ' + chain, separator + required + ' More guides are coming.')
    assert.match(raidPreview({ title, body: updated }).highlights.at(-1), /своей фракции/)
  }
  const conditional = body.replace(chain, required.slice(0, -1) + ' only on hard mode.')
  assert.doesNotMatch(JSON.stringify(raidPreview({ title, body: conditional })), /цепочк/)
})
