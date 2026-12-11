import { provisionAbilityEmojis } from './discord-emoji.mjs'

const address = 'https://spell-emoji.internal/resolve'

export async function resolveEmojis(binding, textures) {
  if (!binding || !textures?.length) return new Map()
  try {
    const response = await binding.fetch(address, {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(18000),
      body: JSON.stringify([...new Set(textures)].slice(0, 512)),
    })
    if (!response.ok) return new Map()
    return new Map(await response.json())
  } catch {
    // Loss of icon service should never stop the text of a feed.
    return new Map()
  }
}

export function emojiRegistry(env) {
  return env.SPELL_EMOJIS?.get(env.SPELL_EMOJIS.idFromName('forever'))
}

export class SpellEmojis {
  constructor(_state, env) {
    this.env = env
    this.pending = Promise.resolve()
  }

  async fetch(request) {
    if (request.url !== address || request.method !== 'POST') return new Response(null, { status: 404 })
    const textures = await request.json().catch(() => undefined)
    if (!Array.isArray(textures) || textures.length > 512 ||
        !textures.every(texture => typeof texture === 'string' && texture.length <= 111)) {
      return new Response(null, { status: 400 })
    }
    const work = this.pending.then(() => provisionAbilityEmojis(textures, {
      applicationId: this.env.DISCORD_BOT_ID, token: this.env.DISCORD_BOT_TOKEN,
    }))
    this.pending = work.catch(() => {})
    return Response.json([...(await work)])
  }
}
