import test from 'node:test'
import assert from 'node:assert/strict'
import { retainsDetails } from './coverage.mjs'
import { supportedProse } from './editorial.mjs'

test('spelled boss counts authorize only bosses, not players or an unrelated number', () => {
  const source = 'Inside, 10-player groups will face eight bosses.'
  assert.equal(supportedProse('В рейде на 10 игроков будет 8 боссов.', source), true)
  assert.equal(supportedProse('В рейде будет 8 игроков.', source), false)
  assert.equal(supportedProse('За рейд дают 8 золота.', source), false)
})

test('checks named changes by ability even when the overall numbers match', () => {
  const abilities = [{ name: 'Ледяная преграда' }, { name: 'Щит маны' }]
  const card = (a, b) => ({ title: 'Щиты', description: 'Изменения заклинаний.',
    highlights: ['Маг. «Ледяная преграда» — +' + a + '%.', 'Маг. «Щит маны» — +' + b + '%.'] })
  const baseline = card('12,5', '20')
  assert.equal(retainsDetails(card('12.5', '20'), baseline, abilities), true)
  assert.equal(retainsDetails(card('20', '12.5'), baseline, abilities), false)
  assert.equal(retainsDetails({ ...baseline, highlights: ['Маг. Щиты усилены на 12,5% и 20%.'] }, baseline, abilities), false)
  assert.equal(retainsDetails({ ...baseline, highlights: baseline.highlights.map(s => s.slice(5)) }, baseline, abilities), false)
})

test('a fluent summary must retain the actual loot button and numeric requirements', () => {
  const verified = { title: 'Когда жать «Не откажусь»', description: 'В рейде на 20 игроков.' }
  assert.equal(retainsDetails({ ...verified, title: 'Жадность' }, verified), false)
  assert.equal(retainsDetails({ ...verified, description: 'В рейде на 120 игроков.' }, verified), false)
  assert.equal(retainsDetails({ ...verified, title: 'Кнопка «Не откажусь»' }, verified), true)
})
