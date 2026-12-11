import test from 'node:test'
import assert from 'node:assert/strict'
import { localizedNote } from './localize.mjs'
import { noteKey } from './note-key.mjs'
import { formatPatch } from './format.mjs'

test('a known English tooltip is localized without changing the saved input or its class', () => {
  const title = 'Паладин'
  const line = 'Общее: Благословение Света: No longer taught by trainers.'
  const article = { official: [], sections: [{ title, icon: 'https://foreverchanges.pro/icon/classicon_paladin.jpg', key: 'paladin', lines: [line] }] }
  const input = structuredClone(article)
  const entry = { title: 'Проверка', link: 'https://foreverchanges.pro/ru/patch-notes#hotfix-2026-10-30' }
  const cards = formatPatch(entry, article, Infinity, true, new Map()).flatMap(p => p.embeds)
  const card = cards.find(c => c.author?.name === title)
  assert.match(card.description, /Благословение Света: [А-Яа-яЁё]/u)
  assert.doesNotMatch(card.description, /taught/)
  assert.deepEqual(article, input)
})

test('incomplete and altered conditions cannot match part of an archived effect', () => {
  for (const line of ['Заметка: No longer taught by trainers unless you visit the capital.',
    'Заметка: No longer taught by trainers. Exception for existing characters.',
    'Талант: Теперь действует 15 сек. вместо 10.',
    'Другое: Lasts 15 sec instead of 10. Only outside a raid.',
    'A talent: No longer taught by trainers.', 'Сила:']) assert.equal(localizedNote(line), line)
  assert.notEqual(noteKey('Lasts 15 sec instead of 10.'), noteKey('Lasts 10 sec instead of 15.'))
  assert.notEqual(noteKey('50% increase.'), noteKey('50% decrease.'))
})

test('the same label can receive a new value without inheriting the older numbers', () => {
  const label = 'Боевое исступление: '
  const source = label + 'Lasts 15 sec instead of 10.'
  const revised = label + 'Lasts 18 sec instead of 10.'
  assert.notEqual(localizedNote(source), source)
  assert.match(localizedNote(source), /15/u)
  assert.match(localizedNote(revised), /18/u)
  assert.doesNotMatch(localizedNote(revised), /15/u)
})
