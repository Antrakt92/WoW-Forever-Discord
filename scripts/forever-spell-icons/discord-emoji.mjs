import { validTexture } from './spellbook.mjs'

const api = 'https://discord.com/api/v10'
const iconOrigin = 'https://wow.zamimg.com/images/wow/icons/large/'
const snowflake = /^\d{17,20}$/
const emojiName = /^wow_[\da-f]{24}$/
const maxImageBytes = 256 * 1024
export const batchLimit = 16

async function nameFor(texture) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texture)))
  return 'wow_' + Array.from(hash.subarray(0, 12), n => n.toString(16).padStart(2, '0')).join('')
}

async function listEmojis(request, url) {
  const response = await request(url, 'GET')
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    return null
  }
  const body = await response.json().catch(() => null)
  if (!Array.isArray(body?.items) || body.items.length > 2000) return null
  const byName = new Map()
  for (const emoji of body.items) {
    if (!emojiName.test(emoji?.name ?? '')) continue
    const usable = typeof emoji.id === 'string' && snowflake.test(emoji.id) && !emoji.animated && emoji.available !== false
    // Existing duplicate names are ambiguous. Leave them unused.
    byName.set(emoji.name, byName.has(emoji.name) || !usable ? null : emoji.id)
  }
  return { byName, size: body.items.length }
}

async function imageData(texture, transport, signal) {
  const response = await transport(iconOrigin + texture + '.jpg', {
    redirect: 'manual', signal,
  })
  if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== 'image/jpeg' ||
      Number(response.headers.get('content-length')) > maxImageBytes || !response.body) {
    await response.body?.cancel().catch(() => {})
    if (response.status === 429 || response.status >= 500) throw new Error('Icon host unavailable')
    return null
  }
  const reader = response.body.getReader()
  const chunks = []
  let length = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.length
      if (length > maxImageBytes) {
        await reader.cancel().catch(() => {})
        return null
      }
      for (let offset = 0; offset < value.length; offset += 8192) {
        chunks.push(String.fromCharCode(...value.subarray(offset, offset + 8192)))
      }
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = chunks.join('')
  if (!bytes.startsWith('\xff\xd8\xff') || !bytes.endsWith('\xff\xd9')) return null
  return 'data:image/jpeg;base64,' + btoa(bytes)
}

// Call through one serialized registry for both Workers so lookup and creation cannot race.
export async function provisionAbilityEmojis(textures, { applicationId, token, transport = fetch, deadline, onLimit }) {
  const output = new Map()
  if (!snowflake.test(applicationId ?? '') || typeof token !== 'string' || !token) return output
  const wanted = [...new Set(textures.filter(validTexture))].slice(0, 512)
  if (!wanted.length) return output
  const budget = Number.isSafeInteger(deadline) ? Math.min(15000, deadline - Date.now()) : 15000
  if (budget <= 0) return output
  const signal = AbortSignal.timeout(budget)
  const url = api + '/applications/' + applicationId + '/emojis'
  const request = (url, method, data) => transport(url, {
    method, redirect: 'manual', signal,
    headers: { Authorization: 'Bot ' + token, 'Content-Type': 'application/json' },
    ...(data && { body: JSON.stringify(data) }),
  })
  let inventory
  try {
    inventory = await listEmojis(request, url)
  } catch {
    return output
  }
  if (!inventory) return output
  // Limit new CDN + POST pairs per invocation. Existing emojis need no additional network calls.
  let remaining = batchLimit
  let created = 0
  let ambiguous = false
  for (const texture of wanted) {
    const name = await nameFor(texture)
    let id = inventory.byName.get(name)
    if (id === null) ambiguous = true
    if (!signal.aborted && remaining > 0 && !inventory.byName.has(name) && inventory.size < 2000) {
      remaining--
      let image
      try {
        image = await imageData(texture, transport, signal)
      } catch {
        remaining = 0
        continue
      }
      if (!image) continue
      try {
        const response = await request(url, 'POST', { name, image })
        if (!response.ok) {
          await response.body?.cancel().catch(() => {})
          remaining = 0
          continue
        }
        const emoji = await response.json().catch(() => null)
        if (emoji?.name !== name || typeof emoji.id !== 'string' || !snowflake.test(emoji.id) ||
            emoji.animated || emoji.available === false) {
          remaining = 0
          continue
        }
        id = emoji.id
        inventory.size++
        created++
      } catch {
        // Reconcile against Discord's inventory on the next call after an uncertain creation.
        remaining = 0
      }
    }
    if (id) output.set(texture, `<:${name}:${id}>`)
  }
  // Only a completely successful batch may request another pass. A missing image,
  // ambiguous inventory item or uncertain POST must never trigger immediate retries.
  if (created === batchLimit && !ambiguous && !signal.aborted && inventory.size < 2000 &&
      output.size < wanted.length && wanted.length === new Set(textures).size) onLimit?.()
  return output
}
