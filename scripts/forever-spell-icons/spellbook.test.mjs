import { test } from 'node:test'
import assert from 'node:assert/strict'
import { collectSpellbook, pairedSpellbook } from './spellbook.mjs'

const html = (name, texture = 'spell_ice_lament', id = 11426, classSlug = 'mage') => {
  const spell = { id: 'mage-ice-barrier', name, icon: texture, ranks: [{ forever: { spell_id: id } }] }
  const props = { classSlug, book: { tabs: [{ spells: [spell] }] } }
  const line = '50:' + JSON.stringify(['$', '$L78', null, props]) + '\n'
  const split = Math.floor(line.length / 2)
  return [line.slice(0, split), line.slice(split)]
    .map(chunk => '<script>self.__next_f.push(' + JSON.stringify([1, chunk]) + ')</script>').join('')
}

test('pairs the class spellbook by upstream identity, texture and Forever rank IDs', () => {
  assert.deepEqual(pairedSpellbook(html('Ice Barrier'), html('Ледяная преграда'), 'mage'), [{
    key: 'mage-ice-barrier', classSlug: 'mage', en: 'Ice Barrier', ru: 'Ледяная преграда',
    texture: 'spell_ice_lament', ids: [11426],
  }])
  assert.deepEqual(pairedSpellbook(html('Ice Barrier'), html('Ледяная преграда', 'spell_wrong'), 'mage'), [])
  assert.deepEqual(pairedSpellbook(html('Ice Barrier'), html('Ледяная преграда', 'spell_ice_lament', 1), 'mage'), [])
  assert.throws(() => pairedSpellbook(html('Ice Barrier'), html('Ледяная преграда'), 'hunter'), /Missing/)
})

test('loads only the two expected class spellbooks and rejects oversized and unsafe inputs', async () => {
  const calls = []
  const transport = async (url, options) => {
    calls.push(url)
    assert.equal(options.redirect, 'manual')
    return new Response(url.includes('/ru/') ? html('Ледяная преграда') : html('Ice Barrier'))
  }
  assert.equal((await collectSpellbook('mage', transport))[0].ids[0], 11426)
  assert.deepEqual(calls, ['https://foreverchanges.pro/spellbook/mage',
    'https://foreverchanges.pro/ru/spellbook/mage'])
  await assert.rejects(collectSpellbook('../mage', transport), /Unsupported/)
  await assert.rejects(collectSpellbook('mage', async () => new Response('x'.repeat(2 * 1024 * 1024 + 1))), /size limit/)
})

test('incomplete spell rows cannot pair as real abilities or hide valid records', () => {
  const page = name => {
    const row = { id: 'mage-ice-barrier', icon: 'spell_ice_lament', name, ranks: [{ forever: { spell_id: 11426 } }] }
    const spells = [null, { ...row, id: 'mage-missing', icon: null }, { ...row, id: 'mage-array', icon: ['bad'] },
      { ...row, id: 'mage-invalid', ranks: [null] }, row]
    const props = { classSlug: 'mage', book: { tabs: [null, {}, { spells }] } }
    const chunk = [1, 'f:' + JSON.stringify(['$', '$L78', null, props]) + '\n']
    return '<script>self.__next_f.push(' + JSON.stringify(chunk) + ')</script>'
  }
  assert.deepEqual(pairedSpellbook(page('Ice Barrier'), page('Ледяная преграда'), 'mage').map(row => row.key),
    ['mage-ice-barrier'])
})

test('rejected spellbook responses release their body without consuming a download slot', async () => {
  let cancelled = 0
  await assert.rejects(collectSpellbook('mage', async () =>
    new Response(new ReadableStream({ cancel() { cancelled++ } }), { status: 503 })), /Could not read/)
  assert.equal(cancelled, 2)
})
