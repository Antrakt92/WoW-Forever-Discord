import test from 'node:test'
import assert from 'node:assert/strict'
import { briefInstructions, recipeTerms, reviewedBrief } from './brief.mjs'
import { translateArticle } from './worker.mjs'
import { syncNewsIndex } from './discord.mjs'

test('source type guides the summary, only known recipe terms enter the prompt', () => {
  for (const [title, detail] of [
    ['Raid consumables', 'recipes'], ['Weekly Maintenance', 'regions'], ['Boss changes', 'mechanic'],
    ['Mage buffs', 'abilities'], ['Quest guide', 'requirements'], ['New legendary', 'item'],
    ['Producer interview', 'answer'], ['WoW Forever', 'announcement'],
  ]) assert.ok(briefInstructions(title).includes(detail), title)
  assert.deepEqual(recipeTerms('Icecaps and Gromsblood'), ['Gromsblood = Кровь Грома'])
})

test('old reviewed cards cannot override a new revision with the same ID', async () => {
  for (const id of ['384196', '384200']) {
    assert.equal(await reviewedBrief({ id, title: 'Update', body: 'Different facts' }), undefined)
  }
})

test('a provider length cutoff is rejected even when the visible sentence looks complete', async () => {
  await assert.rejects(translateArticle({ run: async () => ({
    finish_reason: 'length', response: 'Магам усилили щиты.\nИзменения уже в игре.',
  }) }, { title: 'Shields', body: 'Mage shields buffed' }), /Truncated/)
})

test('idle heartbeat is clean, a delivery incident is signalled independently of article count', async () => {
  const calls = []
  const env = { GUILD_CATALOG: 'true', NEWS_PUBLISHER: {
    fetch: async (url, options) => { calls.push(JSON.parse(options.body)); return Response.json({}) },
  } }
  for (const blocked of [false, true]) await syncNewsIndex(env, { get: async () => undefined }, [], blocked)
  await syncNewsIndex(env, { get: async () => ({ queue: { 1: { payloadRejected: true } } }) }, [])
  assert.deepEqual(calls, [{ items: [] }, { items: [], blocked: true }, { items: [], blocked: true }])
})
