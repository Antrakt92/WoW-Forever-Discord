import { classNote } from './localize-class.mjs'
import { effectNote } from './localize-effects.mjs'

// Some Russian data sections have a Russian label but an English tooltip.
// Translate only a complete known clause. Never splice in a partial match,
// and leave the original article intact for change detection and spell identity.
export function localizedNote(line) {
  if (!/[А-Яа-яЁё]/u.test(line) || !/[a-z]{3}/.test(line)) return line
  const label = /: (?=[A-Z]|\(\d+\) Set:)/g
  for (const match of line.matchAll(label)) {
    const start = match.index + 2
    const clause = line.slice(start)
    if (/[А-Яа-яЁё]/u.test(clause)) continue
    const translated = classNote(clause) ?? effectNote(clause)
    if (translated) return line.slice(0, start) + translated
    // A longer English label can precede the tooltip (e.g. a talent name).
    if (!/^[A-Z][A-Za-z ’'-]{1,60}: /.test(clause)) break
  }
  return line
}