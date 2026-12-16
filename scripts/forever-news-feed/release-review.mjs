import { finalCall, proof, refuse, sweep } from './proof.mjs'

const balance = /\b(?:hotfix(?:es)?|nerf\w*|buffs?|balance|tuning|adjustments|damage|cooldown|healing|reduced|increased)\b|баланс|нерф|баф|хотфикс|урон|исцелен|ослаб|усил|перезаряд|восстановлени[яе] маны|поглоща|→|\d\s*%/iu

export async function rememberSource(storage, hash, item) {
  const { title, body, context, abilities = [] } = item
  const source = [title, body, context].filter(Boolean).join('\n')
  const terms = abilities.map(({ name, en, texture }) => [name, en, texture])
  await storage.put('proof-source:' + hash, { source, terms, until: Date.now() + 14 * 86400000 })
}

export async function sweepNews(storage, now) {
  if (!await sweep(storage, now)) return
  const rows = await storage.list({ prefix: 'proof-source:', limit: 500 })
  for (const [k,v] of rows) if (v.until <= now) await storage.delete(k)
}

export async function reviewNewsDelivery({ env, storage, article, card, emojis, readonly }) {
  const key = article.sourceHash
  const evidence = key && await storage.get('proof-source:' + key)
  if (!evidence || evidence.until <= Date.now()) refuse()
  const { source, terms } = evidence
  const embed = card.embeds[0]
  if (!balance.test([source, embed.title, embed.description].join('\n')) && !terms.length) return card
  const [approved] = await proof({ storage, revision: key, cards: [card], emojis, readonly, kind: 'news',
    material: view => ({ source, terms, view }),
    request: async (input, start) => {
      if (!await env.finalDesk?.reserve?.()) refuse()
      await start()
      return finalCall(env.finalDesk.ai, input)
    } })
  return approved
}
