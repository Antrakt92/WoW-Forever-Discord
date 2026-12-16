// Prices in microdollars per token. Allow for cache writes, including long retention.
const LIMIT = 5_000_000
const DAY = 86_400_000
const KEY = 'sol-cost-v1'
const MODEL = 'gpt-6.2-sol'

export async function availableBudget(storage, now = Date.now()) {
  const day = Math.floor(now / DAY)
  const spent = Object.entries(await storage.get(KEY) ?? {}).reduce((sum, [k, v]) =>
    Number(k) > day - 32 ? sum + v : sum, 0)
  return Math.max(0, LIMIT - spent)
}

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

function requestFormat(review) {
  const properties = {
    ...(review && { verdict: { type: 'string', enum: ['OK', 'EDIT', 'HOLD'] } }),
    headline: { type: 'string' },
    lead: { type: 'string' },
    bullets: { type: 'array', items: { type: 'string' } },
  }
  return { type: 'json_schema', name: review ? 'review_news' : 'draft_news', strict: true,
    schema: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } }
}

function unpack(text, review) {
  let data
  try { data = JSON.parse(text) } catch { throw new Error('Invalid Sol JSON') }
  const { verdict, headline, lead, bullets } = data ?? {}
  if (!Array.isArray(bullets) || [headline, lead, ...bullets].some(line => typeof line !== 'string' || /[\r\n]/.test(line))) {
    throw new Error('Invalid Sol fields')
  }
  // A complete, intentionally blank draft can still be checked by the independent editor.
  if (!review && verdict === undefined && !headline.trim() && !lead.trim() && !bullets.length) return ''
  if (review && ['OK', 'HOLD'].includes(verdict) && !headline && !lead && !bullets.length) return verdict
  if ((review ? verdict !== 'EDIT' : verdict !== undefined) || !headline.trim() ||
      (bullets.length && !lead.trim()) || bullets.some(line => !line.trim())) throw new Error('Invalid Sol verdict')
  return [review && 'EDIT', headline.trim(), lead.trim(), ...bullets.map(line => '- ' + line.trim().replace(/^[-•]\s+/u, ''))]
    .filter(Boolean).join('\n')
}

function newsInput(messages, review) {
  const directions = 'Ответ в формате JSON. Поля headline, lead и bullets заменяют первую, вторую и остальные строки. ' +
    'Каждый пункт — отдельная строка массива без маркера. Заголовок сообщает новость, в lead сразу дай другую полезную деталь. ' +
    'Не начинай с «В WoW: Forever». Оставь только факты о Forever. Не пропускай предупреждения, ограничения, способы получения и сроки. ' +
    'Вопросы автора не превращай в факты. Не утверждай, что тему не обсуждали, если источник лишь задал вопрос. ' +
    'Сохрани названия из словаря точно, не выдумывай русские имена NPC и предметов. Не перечисляй цифры для безымянных способностей. ' +
    'Если указаны классы, для каждого сохрани ключевую правку и название способности. Не повторяй verifiedNotes. ' +
    (review ? 'Для OK или HOLD верни пустые headline и lead, bullets = []. Если нужна правка или нет черновика, верни EDIT и полный текст. ' +
      'Проверь, что каждому числу соответствует правильный объект. Отсутствие названий у численных изменений, ' +
      'пропущенные предупреждения и дубли — ошибки. При невозможности восстановить факты верни HOLD.' :
      'Напиши всю новость, а не только заголовок. Если подробностей нет, lead может быть пустым, bullets = [].')
  return [{ role: 'system', content: messages[0].content + ' ' + directions }, messages[1]]
}

export function newsAI(env, storage, transport = fetch, clock = Date.now) {
  if (env.NEWS_AI_PROVIDER === undefined || env.NEWS_AI_PROVIDER === 'cloudflare') return env.AI
  return { async run(_model, { messages, max_tokens, review = false, desk }) {
    const key = env.OPENAI_API_KEY?.trim()
    if (env.NEWS_AI_PROVIDER !== 'sol' || !key || env.AI_EDITOR !== 'true') throw new Error('Invalid Sol settings')
    if (messages.length !== 2) throw new Error('Invalid Sol input')
    const body = JSON.stringify({
      model: MODEL, store: false, input: desk ? messages : newsInput(messages, review),
      text: { format: desk ? deskFormat(desk, review) : requestFormat(review) },
      reasoning: { effort: 'low' },
      max_output_tokens: max_tokens + 1600,
    })
    // Bound text tokens by UTF-8 bytes plus protocol overhead for two messages.
    const bytes = new TextEncoder().encode(body).length
    if (bytes > 64000 || !(desk ? [1800, 4800] : [200, 900]).includes(max_tokens)) throw new Error('Invalid Sol input')
    const maxInput = bytes + 1024
    const maxOutput = max_tokens + 1600
    const reserved = 5 * maxInput + 10 * maxOutput
    const day = Math.floor(clock() / DAY)
    await charge(storage, day, reserved)
    let result
    try {
      const response = await transport('https://api.openai.com/v1/responses', {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(desk === 'patch' || desk === 'final' ? 90000 : 30000),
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
    return desk ? JSON.parse(part.text) : { response: unpack(part.text, review) }
  } }
}

export function deskFormat(kind, review) {
  const string = { type: 'string' }
  if (kind === 'final') return { type: 'json_schema', name: 'final_editor', strict: true,
    schema: { type: 'object', additionalProperties: false, required: ['verdict', 'edits'],
      properties: { verdict: { type: 'string', enum: ['OK','EDIT','HOLD'] },
        edits: { type: 'array', items: { type: 'object', additionalProperties: false,
          required: ['before','after'], properties: { before: string, after: string } } } } } }
  const list = { type: 'array', items: string }
  const properties = {
    ...(review && { verdict: { type: 'string', enum: ['OK', 'EDIT', 'HOLD'] } }),
    ...(kind === 'news' ? { title: string, description: string, highlights: list } : { lines: list }),
  }
  return { type: 'json_schema', name: kind + (review ? '_editor' : '_author'), strict: true,
    schema: { type: 'object', additionalProperties: false, properties, required: Object.keys(properties) } }
}
