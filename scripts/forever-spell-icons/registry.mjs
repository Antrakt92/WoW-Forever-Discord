import { batchLimit, provisionAbilityEmojis } from './discord-emoji.mjs'
import { validTexture } from './spellbook.mjs'

const address = 'https://spell-emoji.internal/resolve'
const moreHeader = 'x-forever-more-icons'
const deadlineHeader = 'x-forever-icons-deadline'
const resolveMs = 18000

function validPairs(rows, pending) {
  if (!Array.isArray(rows) || rows.length > pending.size) return false
  const seen = new Set()
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 2 || !pending.has(row[0]) || seen.has(row[0]) ||
        typeof row[1] !== 'string' || !/^<:wow_[0-9a-f]{24}:\d{17,20}>$/.test(row[1])) return false
    seen.add(row[0])
  }
  return true
}

export async function resolveEmojis(binding, textures) {
  const resolved = new Map()
  if (!binding || !textures?.length) return resolved
  try {
    const pending = new Set()
    for (const texture of textures) {
      if (validTexture(texture)) pending.add(texture)
      if (pending.size === 512) break
    }
    const signal = AbortSignal.timeout(resolveMs)
    const deadline = Date.now() + resolveMs
    for (let batch = 0; batch < 6 && pending.size && !signal.aborted && Date.now() < deadline; batch++) {
      const response = await binding.fetch(address, {
        method: 'POST', headers: { 'content-type': 'application/json', [deadlineHeader]: String(deadline) },
        signal, body: JSON.stringify([...pending]),
      })
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        break
      }
      const rows = await response.json()
      if (!validPairs(rows, pending)) break
      for (const [texture, code] of rows) {
        resolved.set(texture, code)
        pending.delete(texture)
      }
      if (rows.length < batchLimit || response.headers.get(moreHeader) !== '1') break
    }
  } catch {
    // Loss of icon service should never stop the text of a feed.
  }
  return resolved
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
    let more = false
    const work = this.pending.then(() => provisionAbilityEmojis(textures, {
      applicationId: this.env.DISCORD_BOT_ID, token: this.env.DISCORD_BOT_TOKEN,
      deadline: request.headers.has(deadlineHeader) ? Number(request.headers.get(deadlineHeader)) : undefined,
      onLimit: () => { more = true },
    }))
    this.pending = work.catch(() => {})
    const result = await work
    return Response.json([...result], more ? { headers: { [moreHeader]: '1' } } : {})
  }
}
