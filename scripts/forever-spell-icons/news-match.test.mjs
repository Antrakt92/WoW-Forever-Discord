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
