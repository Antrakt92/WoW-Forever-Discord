// Only deterministic, unambiguous mechanics may override a secondary
// source. Model output never supplies these values. The receiver repeats
// the same reconciliation before checking any changed numbers.
export function authorityFor(text = '') {
  const values = [...text.matchAll(/\bStalagmite Upheaval['’]s (single target|AOE target) damage reduced by (\d+(?:\.\d+)?)%\./gi)]
  if (values.length !== 2 || values[0][1] === values[1][1] || values[0][2] !== values[1][2]) return
  const rate = values[0][2]
  if (+rate > 0 && +rate <= 100) return { stalagmite: rate }
}

export function reconcile(sections, authority) {
  if (!/^\d+(?:\.\d+)?$/.test(authority?.stalagmite) || +authority.stalagmite > 100 || +authority.stalagmite <= 0) return sections
  return sections.map(s => s.key !== 'raids' ? s : { ...s, lines: s.lines.map(line =>
    /^(?:Chillhowl|Хладовой): урон от «(?:Сталагмитового сдвига|Stalagmite Upheaval)» снижен на \d+(?:[–-]\d+)?%\.$/iu.test(line)
      ? 'Хладовой. По данным Blizzard, урон «Сталагмитового сдвига» снижен на ' +
        authority.stalagmite.replace('.', ',') + '% по одной цели и по площади.' : line) })
}
