import test from 'node:test'
import assert from 'node:assert/strict'
import { patchCriteria, patchHint } from './patch-hint.mjs'

const release = { title: 'Changes - WoW: Forever Hotfixes for December 7, 2026', date: Date.parse('2026-12-08T01:23:29Z') }
const balance = { title: 'Mage and Priest Shields Buffed in Latest Hotfixes for WoW: Forever', date: Date.parse('2026-12-11T17:56:44Z') }
const spells = [{name:'Ледяная преграда',texture:'spell_ice_lament'}, {name:'Щит маны',texture:'spell_shadow_detectlesserinvisibility'}]

test('a calendar day requires the exact Forever hotfix title and a plausible publication date', () => {
  const date = Date.parse('2027-01-01T04:00:00Z')
  const titled = suffix => patchHint({ date, title: 'WoW: Forever Hotfixes for ' + suffix })
  assert.deepEqual(patchCriteria(patchHint(release)), { day: '2026-12-07' })
  assert.deepEqual(patchCriteria(titled('December 31st')), { day: '2026-12-31' })
  assert.deepEqual(patchCriteria(titled('January 1st, 2027')), { day: '2027-01-01' })
  for (const suffix of ['December 31th', 'December 30', 'December 31, 2027', 'January 32', 'January 1st Preview']) {
    assert.equal(titled(suffix), undefined)
  }
  assert.equal(patchHint({ title: 'WoW: Forever Hotfixes for February 29th', date: Date.parse('2027-03-01') }), undefined)
  assert.equal(patchHint({ ...release, sourceBlizzardLinks: ['unknown'] }), undefined)
  assert.equal(patchHint({ ...release, date: NaN }), undefined)
  assert.equal(patchCriteria({day:'2026-12-07'}), undefined)
})

test('class tuning matches sets independently of order and retains neither source body nor unrelated fields', () => {
  const hint = patchHint({ ...balance, body:'article' }, spells)
  assert.deepEqual(hint, { ...balance, abilities: spells })
  const match = patchCriteria(hint)
  assert.equal(match.day, '2026-12-11')
  assert.ok(match.spells)
  assert.deepEqual(patchCriteria(patchHint(balance, [...spells].reverse())), match)
  for (const missing of [[], [spells[0]], [spells[0], spells[0]], [spells[0], null], [{name:'x',texture:'../'}, spells[1]]]) {
    assert.equal(patchHint(balance, missing), undefined)
  }
  assert.equal(patchHint({ ...balance, title:'WoW: Forever class preview' }, spells), undefined)
})
