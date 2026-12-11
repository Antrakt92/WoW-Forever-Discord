// Content key for reviewed wording only. Keep the numbers as an independent guard
// so even a one-digit balance correction cannot reuse a stale translated value.
export function noteKey(text) {
  let a = 0x811c9dc5
  let b = 5381
  for (const byte of new TextEncoder().encode(text)) {
    a = Math.imul(a ^ byte, 0x01000193)
    b = (Math.imul(b, 33) ^ byte) >>> 0
  }
  return [(a >>> 0).toString(36), b.toString(36), text.length, ...(text.match(/\d+(?:\.\d+)?%?/g) ?? [])].join(':')
}
