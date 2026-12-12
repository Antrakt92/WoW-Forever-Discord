import test from 'node:test'
import assert from 'node:assert/strict'
import { validTexture } from './spellbook.mjs'
import { itemIcons, itemIconsById } from './item-icons.mjs'

test('Russian finished products and equipment resolve to their exact Forever item textures', () => {
  for (const [id, name, texture] of [
    [13513, 'Настой всецветного сопротивления', 'inv_potion_48'],
    [250329, 'Эликсир фаланги', 'trade_alchemy_dpotion_a25'],
    [13444, 'Сильнейшее зелье маны', 'inv_potion_76'],
    [22663, 'Снежные наручи', 'inv_bracer_07'],
  ]) {
    assert.equal(itemIcons[name], texture)
    assert.equal(itemIconsById[id], texture)
  }
  const textures = new Set(Object.values(itemIconsById))
  for (const texture of textures) assert.ok(validTexture(texture))
  for (const texture of Object.values(itemIcons)) assert.ok(textures.has(texture))
})

test('ambiguous elixirs require an exact item ID, and fragments and reagents are not products', () => {
  assert.equal(itemIcons['Эликсир мудрецов'], undefined)
  assert.equal(itemIconsById[13447], 'inv_potion_29')
  assert.equal(itemIconsById[250338], 'inv_potion_165')
  assert.equal(itemIcons['Эликсир'], undefined)
  assert.equal(itemIcons['Снолист'], undefined)
})
