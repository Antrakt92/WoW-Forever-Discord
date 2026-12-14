import { classNote } from './localize-class.mjs'
import { effectNote } from './localize-effects.mjs'

const bonuses = new Map([
  ['(3) Set: Increased Defense +5.', '3 предмета — защита +5.'],
  ['(4) Set: Chance on block to heal for 14 to 22. Healing is doubled in Strongholds and Cities.', '4 предмета — при блокировании есть шанс восстановить 14–22 ед. здоровья. В крепостях и городах исцеление удваивается.'],
  ['(5) Set: Taking damage has a high chance to increase your Stamina by 1 for 30 sec, stacking up to 20 times.', '5 предметов — при получении урона с высокой вероятностью выносливость увеличится на 1 на 30 сек. Эффект суммируется до 20 раз.'],
  ['(4) Set: Increased Swords +1.', '4 предмета — навык владения мечами +1.'],
  ['(5) Set: Melee attacks have a chance to increase your Critical Strike chance by 2% for 20 sec. This effect is doubled in swamps.', '5 предметов — атаки ближнего боя могут повысить шанс критического удара на 2% на 20 сек. На болотах бонус удваивается.'],
])

// Some Russian data sections have a Russian label but an English tooltip.
// Translate only a complete known clause. Never splice in a partial match,
// and leave the original article intact for change detection and spell identity.
export function localizedNote(line) {
  line = line.replace('«You may take ore sample, but we strongly advise you do not take candle.»',
    '«Образец руды взять можно, но свечку брать настоятельно не советуем».')
  if (!/[А-Яа-яЁё]/u.test(line) || !/[a-z]{3}/.test(line)) return line
  const label = /: (?=[A-Z]|\(\d+\) Set:)/g
  for (const match of line.matchAll(label)) {
    const start = match.index + 2
    const clause = line.slice(start)
    if (/[А-Яа-яЁё]/u.test(clause)) continue
    const translated = bonuses.get(clause) ?? classNote(clause) ?? effectNote(clause)
    if (translated) return line.slice(0, start) + translated
    // A longer English label can precede the tooltip (e.g. a talent name).
    if (!/^[A-Z][A-Za-z ’'-]{1,60}: /.test(clause)) break
  }
  return line
}
