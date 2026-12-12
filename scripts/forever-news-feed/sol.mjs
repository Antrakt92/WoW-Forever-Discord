// Prices in microdollars per token. Allow for cache writes, including long retention.
const LIMIT = 5_000_000
const DAY = 86_400_000
const KEY = 'sol-cost-v1'
const MODEL = 'gpt-6.2-sol'

// Keep today and the previous 31 UTC dates, covering any monthly billing cycle.
// The one NewsStore serializes cycles. Use a transaction even across restarts.
async function charge(storage, day, delta) {
  await storage.transaction(async tx => {
    const ledger = await tx.get(KEY)
    if (ledger !== undefined && (!ledger || typeof ledger !== 'object' || Array.isArray(ledger))) {
      throw new Error('Invalid Sol budget')
    }
    const next = {}
    let total = 0
    for (const [date, amount] of Object.entries(ledger ?? {})) {
      if (!/^\d+$/.test(date) || Number(date) > day || !Number.isSafeInteger(amount) || amount < 0) {
        throw new Error('Invalid Sol budget')
      }
      if (Number(date) <= day - 32) continue
      next[date] = amount
      total += amount
    }
    if (total + delta > LIMIT) throw new Error('Sol budget reached')
    next[day] = (next[day] ?? 0) + delta
    if (next[day] < 0) throw new Error('Invalid Sol reservation')
    await tx.put(KEY, next)
  })
}

export function newsAI(env, storage, transport = fetch, clock = Date.now) {
  if (env.NEWS_AI_PROVIDER === undefined || env.NEWS_AI_PROVIDER === 'cloudflare') return env.AI
  return { async run(_model, { messages, max_tokens }) {
    const key = env.OPENAI_API_KEY?.trim()
    if (env.NEWS_AI_PROVIDER !== 'sol' || !key || env.AI_EDITOR !== 'true') throw new Error('Invalid Sol settings')
    const body = JSON.stringify({
      model: MODEL, store: false, input: messages, reasoning: { effort: 'low' },
      max_output_tokens: max_tokens + 1600,
    })
    // Bound text tokens by UTF-8 bytes plus protocol overhead for two messages.
    const bytes = new TextEncoder().encode(body).length
    if (bytes > 64000 || messages.length !== 2 || ![200, 900].includes(max_tokens)) throw new Error('Invalid Sol input')
    const maxInput = bytes + 1024
    const maxOutput = max_tokens + 1600
    const reserved = 5 * maxInput + 10 * maxOutput
    const day = Math.floor(clock() / DAY)
    await charge(storage, day, reserved)
    let result
    try {
      const response = await transport('https://api.openai.com/v1/responses', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body,
      })
      if (!response.ok) throw new Error()
      result = await response.json()
    } catch {
      // Keep the reservation on uncertain delivery. Never log response bodies or headers.
      throw new Error('Sol request failed')
    }
    const { input_tokens: input, output_tokens: output } = result?.usage ?? {}
    if (!Number.isSafeInteger(input) || input <= 0 || input > maxInput ||
        !Number.isSafeInteger(output) || output <= 0 || output > maxOutput) throw new Error('Invalid Sol usage')
    await charge(storage, day, 5 * input + 10 * output - reserved)
    const parts = Array.isArray(result.output) ? result.output.filter(item => item?.type !== 'reasoning') : []
    const [message] = parts
    const [part] = Array.isArray(message?.content) ? message.content : []
    if (result.status !== 'completed' || parts.length !== 1 || message?.type !== 'message' ||
        message.role !== 'assistant' || message.status !== 'completed' || message.content?.length !== 1 ||
        part?.type !== 'output_text' || typeof part.text !== 'string' || !part.text.trim()) {
      throw new Error('Invalid Sol reply')
    }
    return { response: part.text }
  } }
}
