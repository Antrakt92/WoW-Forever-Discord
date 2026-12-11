import { test } from 'node:test'
import assert from 'node:assert/strict'
import { identifiedNewsAbilities } from './news-match.mjs'

const frost = { key: 'hunter-frost-trap', classSlug: 'hunter', en: 'Frost Trap', ru: 'Ледяная ловушка',
  texture: 'spell_frost_freezingbreath', ids: [13809] }
const freezing = { key: 'hunter-freezing-trap', classSlug: 'hunter', en: 'Freezing Trap', ru: 'Замораживающая ловушка',
  texture: 'spell_frost_chainsofice', ids: [1499] }
const shock = { key: 'paladin-holy-shock', classSlug: 'paladin', en: 'Holy Shock', ru: 'Шок небес',
  texture: 'spell_holy_searinglight', ids: [20473] }

test('matches precise spellbook names within the right class and discards repeated mentions', () => {
  const text = 'Classes\nHunter\nFrost Trap cooldown reduced.\nFixed Frost Trap.\nPaladin:\nHoly Shock healing increased.'
  assert.deepEqual(identifiedNewsAbilities(text, [frost, freezing, shock]), [frost, shock])
  assert.deepEqual(identifiedNewsAbilities('Dungeons and Raids\nThe Frost Trap deals damage.', [frost]), [])
  assert.deepEqual(identifiedNewsAbilities('Hunter\nFreezing Trap now deals damage.', [frost, freezing]), [freezing])
  assert.deepEqual(identifiedNewsAbilities('Hunter\nDungeon Boss\nThe Frost Trap deals damage.', [frost]), [])
  assert.deepEqual(identifiedNewsAbilities('Hunter\nPatched DeepFrost Trap.', [frost]), [])
})

test('leaves same-named spells unresolved within a class unless identity is unique', () => {
  const effect = { ...frost, key: 'hunter-frost-trap-effect', texture: 'spell_frost_frostnova', ids: [13810] }
  assert.deepEqual(identifiedNewsAbilities('Hunter\nFixed Frost Trap.', [frost, effect]), [])
})

test('inline class labels and unpunctuated changes stay inside their own class sections', () => {
  const text = 'Hunter: Frost Trap now lasts longer\nFreezing Trap cooldown reduced\n' +
    'Paladin: Holy Shock now heals more'
  assert.deepEqual(identifiedNewsAbilities(text, [frost, freezing, shock]), [frost, freezing, shock])
  assert.deepEqual(identifiedNewsAbilities('Hunter\nFrost Trap now lasts longer\nFreezing Trap damage increased.',
    [frost, freezing]), [frost, freezing])
})

test('truncated body boundaries and boss labels cannot borrow the previous player class', () => {
  for (const boundary of ['[…]', 'Boss: Anubisath (Heroic)', 'NPC: New boss (Elite)']) {
    assert.deepEqual(identifiedNewsAbilities('Hunter\nFixed Freezing Trap.\n' + boundary +
      '\nFixed Frost Trap.', [frost, freezing]), [freezing])
  }
})
test('a spec heading continues only its own class until the next section', () => {
  const shaman = { classSlug: 'shaman', en: 'Chain Lightning' }
  const priest = { classSlug: 'priest', en: 'Mind Flay' }
  const source = 'Priest\nShadow\nMind Flay damage increased.\nShaman\nElemental\nChain Lightning now costs less.'
  assert.deepEqual(identifiedNewsAbilities(source, [shaman, priest]), [shaman, priest])
  for (const boundary of ['Elemental', 'Dungeon Boss', '[…]\nShadow']) {
    assert.deepEqual(identifiedNewsAbilities('Priest\n' + boundary + '\nMind Flay damage increased.', [priest]), [])
  }
})
