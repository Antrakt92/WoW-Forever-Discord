// Item names and prices belong to one reward. Don't extrapolate auction values
// from a small opening sample or attach a nearby number to the purchase price.
export function rewardBrief({ title = '', body = '' }) {
  if (/^Undermine Supply Crates\b/i.test(title) && /^Damaged Undermine Supply Crate$/m.test(body)) {
    const prices = [...body.matchAll(/\bUndermine Crates can be bought for ([1-9]\d{0,3}) Tarnished Undermine Real\./g)]
    const loot = /^Damaged Undermine Supply Crate\nNow provides significantly increased yields across the crate[’']s material pool, with stronger weighting toward high-demand raiding herbs\.\nNow has a substantially increased chance to contain a rare bonus material in each crate\.\nNow contains Dark Rune and Death Lotus and an increased yield of existing rare drops\.$/m
    if (prices.length !== 1 || !loot.test(body) || /\b(?:no longer|not|never) (?:contains?|drops?|rewards?|includes?) [^\n]*(?:Dark Rune|Death Lotus)\b/i.test(body)) return
    const highlights = [
      'Теперь могут выпасть Dark Rune и Death Lotus. Шанс получить дополнительный редкий материал тоже вырос.',
    ]
    if (/^No longer rewards Raw Winter Squid, Stonescale Eel, Devilsaur Leather, or Huge Emerald\.$/m.test(body))
      highlights.push('Из ящиков убрали Raw Winter Squid, Stonescale Eel, Devilsaur Leather и Huge Emerald.')
    if (/This currency is obtained from defeating a dungeon boss for the first time each day\./.test(body))
      highlights.push('Валюту дают за первое за день убийство босса подземелья.')
    return {
      title: 'В ящиках за Undermine Real стало больше реагентов',
      description: 'Ящик стоит ' + prices[0][1] + ' Tarnished Undermine Real. Травы для рейдовых расходников теперь попадаются чаще.',
      highlights,
    }
  }
  if (/^Purple Campfire Toy Removed\b/.test(title) &&
      /Pouch of Violet Dust has been removed from the toy box of WoW: Forever characters and is no longer available\./.test(body)) {
    return {
      title: 'Из коллекции убрали Pouch of Violet Dust',
      description: /If you still have the icon on one of your bars, [^.]+but it will no longer work\./.test(body)
        ? 'Даже если значок игрушки остался на панели, использовать её уже нельзя.'
        : 'Игрушка больше недоступна персонажам WoW Forever.',
      highlights: /turned any campfire purple, doubling the duration of campfire buffs\./.test(body)
        ? ['Игрушка окрашивала костёр в фиолетовый и вдвое продлевала его баффы.'] : [],
    }
  }
  if (body.includes('For World of Warcraft, this reward is Cuddly Sapphire Grrgle, another Murloc plushie.') &&
      body.includes('Once you log into your account') && body.includes("Blizzard's Timewalking Website")) {
    return {
      title: 'За вход на сайт Timewalking дают плюшевого мурлока',
      description: 'Зайди на сайт Timewalking под своей учётной записью Battle.net, чтобы получить Cuddly Sapphire Grrgle для WoW.',
      highlights: body.includes('Battle.net Account hours played across all games.\nMost-run Mythic+ dungeon.\nFavorite Mounts\nWoW: Forever Boars killed')
        ? ['Там же можно узнать, сколько часов ты провёл в играх Blizzard, в какой ключ ходил чаще всего и сколько кабанов убил в Forever.'] : [],
    }
  }
}
