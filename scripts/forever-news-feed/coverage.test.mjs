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

test('keeps copyable waypoints with their own faction and vendor', () => {
  const one = '/way #1420 83.2 69.6'
  const two = '/way #1422 43.0 84.2'
  const vendors = (a, b) => ({ title: 'Выкройки', description: 'Где купить',
    highlights: ['Орда — Werg Thickblade. ' + a, 'Альянс — Leonard Porter. ' + b] })
  const baseline = vendors(one, two)
  assert.equal(retainsDetails(baseline, baseline), true)
  assert.equal(retainsDetails(vendors(two, one), baseline), false)
  assert.equal(retainsDetails(vendors('83.2, 69.6 (зона 1420)', two), baseline), false)
  assert.equal(retainsDetails(vendors(one + '1', two), baseline), false)
})

test('verified reward names must remain searchable', () => {
  const source = 'For World of Warcraft, this reward is Cuddly Sapphire Grrgle, another Murloc plushie.'
  const verified = { title: 'Подарок', description: 'Можно получить Cuddly Sapphire Grrgle.' }
  assert.equal(retainsDetails({ title: 'Подарок', description: 'Заберите плюшевого мурлока.' }, verified, [], source), false)
  assert.equal(retainsDetails(verified, verified, [], source), true)
})
