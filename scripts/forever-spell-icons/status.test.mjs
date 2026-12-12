import test from 'node:test'
import assert from 'node:assert/strict'
import { newsStatus, patchStatus } from './status.mjs'

test('badges need direct deployment evidence, not publication time or a single spell note', () => {
  const title = 'Class Hotfixes'
  for (const [body, expected] of [
    ['With hotfixes that are now on live servers, shields have been buffed.', '🟢'],
    ['These changes will go live with the next realm restart.', '🟡'],
    ['The changes will be applied next week.', '🔵'],
    ['Changes are now live.\nAnother change requires a realm restart.', '⚪'],
    ['Changes are not yet live.', '🔵'],
    ['The changes will separately go live today and on Friday.', '🟡'],
    ['These changes are now live?', '⚪'],
    ['These changes are on the PTR.', '🟣'],
    ['Today\nHunter\nFrost Trap is now live.', '⚪'],
  ]) assert.ok(newsStatus({ title, body }).startsWith(expected), body)
  assert.equal(newsStatus({ title: 'The developers discuss raids' }), '')
  const patch = { title: 'Хотфикс за 1 декабря' }
  const lines = ['Все изменения уже действуют.']
  assert.match(patchStatus(patch, { sections: [{ key: 'general', lines }] }), /^🟢/)
  assert.match(patchStatus(patch, { sections: [{ key: 'mage', lines }] }), /^⚪/)
  assert.match(patchStatus(patch, { provenance: 'game-data' }), /^⚪ По данным игры$/u)
})

test('questions, speculation, partial deployment and test realms cannot confirm a live rollout', () => {
  for (const body of [
    'Changes are live?', 'Are these changes already live?', 'Hotfixes have been applied?',
    'The changes are not already in effect.', 'Not all changes are now in effect.',
    'Changes are live on the public test realm.', 'Whether these hotfixes have been applied is unclear.',
    'When will the changes go live with the next restart?', 'Are the changes now live in Europe?',
    'Some changes are now in effect.', 'These changes might already be live.', 'Patch notes are now live.',
  ]) assert.match(newsStatus({ title: 'Class hotfixes', body }), /^⚪/, body)
  assert.match(newsStatus({ title: 'Class changes on the public test realm' }), /^🟣/)
  assert.match(newsStatus({ title: 'Class changes are now live. What changed?' }), /^🟢/)
  assert.match(newsStatus({ title: 'May 12 hotfixes are now live' }), /^🟢/)
  for (const title of [
    'Все изменения уже в игре?', 'Пока неизвестно, все ли изменения уже действуют.',
    'Если изменения уже вступили в силу, проверьте таланты.', 'Все изменения уже действуют на тестовых серверах.',
  ]) assert.match(patchStatus({ title }, {}), /^⚪/, title)
})

test('upcoming class tuning stays announced until Blizzard confirms rollout', () => {
  const title = 'Holy Paladin, Restoration Shaman and Warrior Buffs Coming Next Week - Upcoming Class Tuning'
  const context = 'Blizzard has announced some large Holy Paladin and Restoration Shaman buffs coming next week, alongside some warrior buffs.'
  const schedule = 'With scheduled weekly maintenance next week, we’ll make the following changes.'
  const promise = 'We’ll confirm in the hotfixes update post once the changes are live.'
  const body = [context, schedule, promise, schedule, promise].join('\n')
  assert.equal(newsStatus({ title, context, body }), '🔵 Анонсировано')
  assert.equal(newsStatus({ title, body: schedule + " We'll confirm in the hotfixes update post once the changes are live." }), '🔵 Анонсировано')
  assert.match(newsStatus({ title: 'Class changes', body: promise }), /^⚪/)
  assert.match(newsStatus({ title: 'Class changes are live', body: promise }), /^⚪/)
  assert.match(newsStatus({ title: title + '?', body }), /^⚪/)
  assert.match(newsStatus({ title: 'Rumored ' + title, body }), /^⚪/)
  assert.match(newsStatus({ title, body: schedule.replace('changes.', 'changes?') }), /^⚪/)
  assert.match(newsStatus({ title, body: schedule.replace('we’ll', 'we might') }), /^⚪/)
  for (const extra of ['Changes are now live.', 'Some changes are live.', 'Other buffs went live yesterday.',
    'These changes may be delayed.', 'More changes are coming tomorrow.', 'Another change requires a realm restart.',
    'A second set of changes will go live today.', 'The warrior adjustments were deployed yesterday.']) {
    assert.match(newsStatus({ title, body: body + '\n' + extra }), /^⚪/, extra)
  }
  assert.match(newsStatus({ title, body: body + '\nThe changes will separately go live on Friday.' }), /^🟡/)
  assert.match(patchStatus({ title }, {}), /^⚪/)
})
