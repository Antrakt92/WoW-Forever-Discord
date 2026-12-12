import { validTexture } from './spellbook.mjs'
import { categoryIcons } from './category-icons.mjs'
import { itemIcons } from './item-icons.mjs'

const catalog = new Map(Object.entries(categoryIcons))
for (const [name, texture] of Object.entries(itemIcons)) {
  if (catalog.has(name) && catalog.get(name) !== texture) catalog.delete(name)
  else catalog.set(name, texture)
}

export function entityIcon(name) {
  const texture = catalog.get(name)
  return validTexture(texture) ? 'https://wow.zamimg.com/images/wow/icons/large/' + texture + '.jpg' : undefined
}

// Only an entire quoted name, bold heading or source label establishes identity.
// In particular, never infer an item from a substring of a different recipe.
export function withEntities(text, abilities = []) {
  const known = new Set(abilities.map(a => a.name))
  const result = [...abilities]
  for (const match of text.matchAll(/«([^«»\n]+)»|\*\*([^*\n]+)\*\*|^(?:• )?([^:\n«»*]{2,90}?)(?=: | — (?!\d+ →)|$)/gmu)) {
    const name = match[1] ?? match[2] ?? match[3]
    if (known.has(name) || !catalog.has(name)) continue
    const texture = catalog.get(name)
    if (!validTexture(texture)) continue
    known.add(name)
    result.push({ name, texture })
  }
  return result
}
