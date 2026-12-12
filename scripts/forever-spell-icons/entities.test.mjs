import test from 'node:test'
import assert from 'node:assert/strict'
import { entityIcon, withEntities } from './entities.mjs'
import { categoryIcons } from './category-icons.mjs'

test('only exact labels and names can add icons, never a partial name or an inferred match', () => {
  for (const [label, icon] of Object.entries(categoryIcons)) {
    assert.equal(entityIcon(label), 'https://wow.zamimg.com/images/wow/icons/large/' + icon + '.jpg')
    assert.equal(withEntities('• ' + label + ': изменения')[0].texture, icon)
  }
  assert.equal(entityIcon('Неизвестный рейд'), undefined)
  assert.deepEqual(withEntities('«Настой титанов II» и «Эликсир мудрецов»'), [])
  const spell = { name: 'Настой титанов', texture: 'existing' }
  assert.deepEqual(withEntities('«Настой титанов»', [spell]), [spell])
  assert.deepEqual(withEntities('**Снежные наручи**\n«Снежные наручи»').map(x => x.texture), ['inv_bracer_07'])
})
