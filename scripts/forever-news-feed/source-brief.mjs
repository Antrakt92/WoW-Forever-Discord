import { classLabels } from '../forever-interactions/commands.mjs'
import { raidPreview } from './raid-preview.mjs'
import { raidLoot } from './raid-loot.mjs'
import { rewardBrief } from './rewards.mjs'
import { tuningBrief } from './tuning.mjs'

// For compact fact patterns, keep the conditions and numbers together. These rules
// depend on evidence in the current revision, never just an article ID or headline.
export function sourceBrief(item, rollout) {
  const { title, body } = item
  if (!body) return
  const brief = tuningBrief(item, rollout) ?? rewardBrief(item) ?? raidPreview(item) ?? raidLoot(item)
  if (brief) return brief
  const has = (...parts) => parts.every(part => body.includes(part))
  const card = (title, description, ...highlights) => ({ title, description, highlights: highlights.filter(Boolean) })
  if (has("Wowhead's new Find a Crafter tool", 'players who upload their characters with the Client are listed',
    'Search for the recipe or item you need, then filter by Region, Ruleset, Faction, and how recently they were online',
    'copy the templated whisper and send it their way'))
    return card('На Wowhead можно найти мастера по рецепту',
      'В Find a Crafter введи название предмета или рецепта. В списке будут персонажи, которых игроки загрузили через Wowhead Client.',
      'Выбери регион, тип сервера и фракцию. Можно отфильтровать мастеров по тому, когда они последний раз заходили в игру.',
      'Скопируй готовое сообщение и отправь его мастеру в личку в игре.')
  if (/^Announced at the Game Awards, World of Warcraft is coming to Season 2 of Secret Level on Prime Video!/.test(body) &&
      has('adult animated anthology series', 'Azeroth is coming to Secret Level Season 2.'))
    return card('Во втором сезоне Secret Level покажут историю об Азероте',
      'О появлении World of Warcraft в мультсериале Prime Video объявили на The Game Awards.')
  const episode = /^WoW: Forever Podcast Episode (\d{1,3}): (.+)$/.exec(title)
  if (episode && /WoW: Forever podcast/i.test(body)) {
    if (episode[2] === 'Design Philosophy' && /design philosophy/i.test(body))
      return card('Как разработчики принимают решения о WoW Forever',
        'В ' + episode[1] + '-м выпуске подкаста команда обсуждает принципы, по которым проектирует игру.')
    if (has('discusses difficulty, playtesting'))
      return card('В ' + episode[1] + '-м выпуске подкаста WoW Forever обсудили рейды',
        'Разработчики рассказали, как выбирают сложность боёв и тестируют их до открытия рейдов.')
  }
  if (has('PTR servers have not been updated yet', 'removing the Forever Beta and adding a new WoW: Forever PTR option'))
    return card('В Battle.net вместо беты WoW Forever появился PTR',
      'Тестовые серверы пока не обновили. Появление пункта в лаунчере ещё не означает, что тестирование уже началось.')
  if (/Reagent Economy.+After Death/i.test(title) && has('enable Reagent Economy by logging out and logging back in', 'after every wipe in a raid'))
    return card('После смерти перестаёт работать «Экономия реагентов»',
      'Чтобы вернуть эффект таланта, выйди из игры и зайди снова. На рейде после каждого вайпа это придётся повторять.')
  if (has('the staff has been revealed on live servers.', 'Taldramir, the Whispering Wood', 'healer legendary'))
    return card('В игре появился легендарный посох для хилов Taldramir',
      'После хотфикса игроки увидели Taldramir, the Whispering Wood.',
      has("It's possible that someone has obtained the starting quest") &&
        'Возможно, кто-то уже начал цепочку заданий. Подтверждения этому пока нет.')
  if (has('Onyxia having been tuned up for Forever players', 'Certain mechanics like Deep Breath have been cleaned up.', 'you should want to bring a full 40-player raid'))
    return card('На первые убийства Ониксии советуют собрать 40 игроков',
      'Бой усложнили по сравнению с классикой и поправили несколько механик, включая «Глубокий вдох».',
      has('as you get more player power, you could probably start clearing it with less') &&
        'По словам разработчиков, с хорошей экипировкой босса, вероятно, получится убить и меньшим составом.')
  if (body.includes('\nTier Token Grouping\n')) {
    const groups = [...body.matchAll(/^(Harbinger|Sentinel|Warden): ([A-Za-z]+, [A-Za-z]+, [A-Za-z]+)$/gm)]
    const tokens = groups.map(([, label, names]) => [label, names.split(', ').map(n => classLabels.get(n.toLowerCase()))])
    const classes = tokens.flatMap(([, names]) => names)
    if (tokens.length === 3 && new Set(tokens.map(([name]) => name)).size === 3 &&
        classes.every(Boolean) && new Set(classes).size === 9) {
      return card('Кому подходят жетоны рейдовых комплектов', 'Каждый жетон делят три класса.',
        ...tokens.map(([label, names]) => label + ' — ' + names.join(', ') + '.'),
        has('Onyxia (40-Man) drops Helm', 'Tracker Stillwind (20-Man) drops Boots', 'Kathris (20-Man) drops Shoulders') &&
          'У Ониксии падает жетон на шлем, у Tracker Stillwind — на сапоги, у Kathris — на плечи.')
    }
  }
  if (has('the pattern for Stormshroud Pants', 'Stormshroud Pants are one of the best pre-raid pants for Rogues')) {
    const sellers = [...body.matchAll(/^(Horde|Alliance): ([A-Za-z' ]+) - \/way #(\d+) (\d+\.\d+) (\d+\.\d+) \2$/gm)]
    if (sellers.length === 2 && sellers[0][1] !== sellers[1][1]) return card(
      'Выкройка Stormshroud Pants снова продаётся у торговцев',
      'Для разбойников это одни из лучших штанов до рейдов.',
      ...sellers.map(([, side, name, map, x, y]) =>
        (side === 'Horde' ? 'Орда' : 'Альянс') + ' — ' + name + '. /way #' + map + ' ' + x + ' ' + y),
      has('the vendor appears to no longer have limited stock') && 'По наблюдениям игроков, запас выкроек у торговцев больше не ограничен.')
  }
  if (has('Players can now skin mobs above level 60', 'level 61 and level 62. To skin these, players need 305 skill and 310 skill respectively.',
    'skill caps at 300', "Pip's Skinner from The Beast in UBRS", 'Enchant Gloves - Advanced Skinning'))
    return card('С мобов выше 60-го уровня теперь можно снимать шкуры',
      'Для 61-го уровня нужен навык 305, для 62-го — 310.',
      'Прокачать навык можно до 300. Остальное добирается экипировкой или чарами.',
      'Подойдут нож Pip’s Skinner со Зверя в UBRS или чары для перчаток Advanced Skinning.')
  if (has('Kris Zierhut has announced a brand-new level 60 zone', 'a new outdoor zone is coming in the same patch as the Druid and Shaman changes.', 'It has elite areas.'))
    return card('Для игроков 60-го уровня готовят новую зону',
      'В открытом мире появится локация с участками для боёв с элитными противниками.',
      'По словам Криса Зирхута, зону добавят в том же патче, что и изменения друидов и шаманов.')
  if (has('the Wild King Blackthorne.', 'Blizzard released a new WoW: Forever short story, "The Road to Eternity,"', 'Mount Hyjal', 'promises of destiny, freedom, and eternal life'))
    return card('Вышел рассказ «Дорога в вечность» о Диком короле',
      'У горы Хиджал Блэкторн собирает сторонников, обещая им свободу и вечную жизнь.',
      has('PDF') && 'Рассказ можно скачать в PDF.')
  if (has('Vexillum has cleared Hyjal Summit as the World First guild', 'Numen', 'The Wild King'))
    return card('Vexillum первой в мире прошла Hyjal Summit',
      'В гонке за убийство The Wild King лидер менялся несколько раз. Среди ближайших соперников была гильдия Numen.',
      has('Tisumi', 'logs') && 'Tisumi из Vexillum поделился логами боя.')
  if (has('Blizzard has confirmed that WoW: Forever raids will have a Weekly Lockout!', 'Wednesdays at 04:00 GMT', 'Europe', 'Tuesdays at 07:00 PST'))
    return card('В Европе рейды сбрасываются по средам в 04:00 GMT',
      'У всех рейдов WoW Forever недельный КД. В пределах одного региона они сбрасываются одновременно.',
      has('Barrow Deeps, Hyjal Summit, and Onyxia’s Lair.') && 'Это касается Barrow Deeps, Hyjal Summit и логова Ониксии.')
  if (/WoW Weekly/i.test(title) && has('WoW: Forever Podcast', 'Raid')) {
    if (has('World of Warcraft: Forever Raids Now Live!', 'level 60 raid', 'Drakefire Amulet required to enter Onyxia’s Lair.'))
      return card('В WoW Forever открылись рейды для 60-го уровня',
        'Чтобы попасть в логово Ониксии, понадобится амулет Пламени дракона (Drakefire Amulet).',
        has('as they tap into design philosophy') && 'В новом выпуске подкаста разработчики рассказывают, как проектируют WoW Forever.')
    if (has('Watch the WoW: Forever Podcast – Get Ready for Raiding', 'special guest Joardee as they dive into raiding with Lead Encounter Designer'))
      return card('В подкасте WoW Forever обсудили подготовку к рейдам',
        'Гость выпуска — Joardee. Вместе с разработчиками он разбирает, что ждёт игроков в первых рейдах.')
  }
  if (/pirate-themed/i.test(title) && has('developers have teased a new 10 Player Pirate-themed raid', 'Footage of the trailer is at the end of the podcast'))
    return card('В WoW Forever показали пиратский рейд на 10 игроков',
      'Тизер можно посмотреть в конце выпуска подкаста.',
      has('potentially showing bosses such as an Ogre and a Dwarf pirate captain') && 'В кадре есть огр и дворф — капитан пиратов. Возможно, это будущие боссы.')
  if (has('items such as trinkets have power increases linked to the biome', 'Biomes (along with creature sub-types) should be raid relevant'))
    return card('В каких зонах срабатывают бонусы экипировки',
      'Некоторые предметы, в том числе аксессуары, становятся сильнее в определённом биоме.',
      'По словам разработчиков, в рейдах при подборе экипировки тоже стоит учитывать биом и тип противника.')
  if (has('with purchasing game time in WoW: Forever', 'a very long delay between the completion of the purchase and the game time being applied', 'players are no longer experiencing delays'))
    return card('Blizzard исправила задержку при покупке игрового времени',
      'У части игроков оплата проходила сразу, а время на аккаунте появлялось гораздо позже. По данным Blizzard, задержек больше нет.')
  if (has('Blizzard definition of Need and Greed', 'whether that is a gear upgrade or profession upgrade.'))
    return card('Когда в подземелье жать «Нужно», а когда «Не откажусь»',
      'По правилам, которые описала Blizzard, «Нужно» выбирают, если предмет улучшит экипировку или пригодится для прокачки профессии.',
      'Если хочешь просто продать вещь, выбирай «Не откажусь». О других правилах лучше договориться с группой заранее.')
  if (title.includes('Dawn Waker') && has('Secret Finding Discord', 'Completing the final step rewards Eluvi\'tor', "a Shen'dorei Wisp pet", 'need help of someone who has defeated Onyxia', 'a raid boss fight on Zephyrs isle'))
    return card('Игроки разгадали тайну Dawn Waker',
      'Для финала понадобится помощь игрока, который уже победил Ониксию. Цепочка заканчивается боем с рейдовым боссом на острове Zephyrs.',
      'За последний этап дают клинок Eluvi’tor и питомца Shen’dorei Wisp.')
  if (/^How Consumables Stack/i.test(title) && has('You can use a Flask and Elixirs', 'Runes, Healthstones, Mana Gems, Thistle Tea, etc. share a Cooldown'))
    return card('Какие расходники можно сочетать в рейде',
      'Настой можно использовать вместе с эликсирами.',
      has('Flask\n1 total') && 'Одновременно действует только один настой.',
      has('Elixirs that give the same stat can be used, but only the highest one counts') &&
        'Если два эликсира дают одну и ту же характеристику, засчитывается только более сильный бонус.',
      has('Potions share a 2-minute Cooldown') && 'У всех зелий общая перезарядка — 2 минуты.',
      'Руны, камни здоровья, самоцветы маны и чай из чертополоха делят общее время восстановления. Если потратишь один из них, остальные тоже уйдут на перезарядку.')
  if (/^Tier Set Bonuses Updated/i.test(title) && has('updated on live servers')) {
    const blocks = [
      ['Druid', 'Guardian', 'Barkskin ability by 20 sec.', 'Друид. В ветке «Страж» перезарядка «Дубовой кожи» короче на 20 сек.'],
      ['Shaman', 'Elemental', 'Lightning Mastery spell by 30 sec.', 'Шаман. В ветке «Стихии» «Власть над молнией» восстанавливается на 30 сек. быстрее.'],
      ['Warrior', 'Protection', 'Last Stand ability by 60 sec.', 'Воин. В ветке «Защита» перезарядка «Ни шагу назад» короче на 60 сек.'],
    ]
    const lines = blocks.filter(([role, spec, change]) => {
      const section = body.split('\n' + role + '\n')[1]?.split(/\n(?:Druid|Hunter|Mage|Paladin|Priest|Rogue|Shaman|Warlock|Warrior)\n/)[0]
      return section?.split(spec + '\n')[1]?.split(/\n[A-Za-z]+\n/)[0].split('\n')
        .includes('5 Set : Reduces the cooldown of your ' + change)
    }).map(block => block[3])
    if (lines.length) return card('В игре обновили бонусы первых рейдовых комплектов',
      'Бонусы за пять предметов сокращают время восстановления способностей.', ...lines)
  }
  if (/Raid Difficulty/.test(title) && has('Josh "Aggrend" Greenfield', 'we do need to look at some data', 'any adjustments we might land on', 'Early bosses', 'later bosses'))
    return card('Джош Гринфилд рассказал, какой видит сложность рейдов',
      'Первые боссы должны быть доступны большинству групп. На последних разработчики хотят оставить место для освоения.',
      'Команда сначала изучит данные с игровых серверов. Конкретные изменения пока не объявляли.')
  if (item.context?.includes('Forged Delivery Receipts') && has('after earning Friendly reputation with either faction', 'Waylaid Crates', 'Uncertified Scribes', 'Azeroth Commerce Authority', 'Durotar Supply and Logistics'))
    return card('Как сдавать ящики за репутацию с торговцами',
      'С уровня «Дружелюбие» у Azeroth Commerce Authority или Durotar Supply and Logistics за заполненные ящики Waylaid Crates можно получать репутацию.',
      'Купи Forged Delivery Receipts у Uncertified Scribes в лагере своей фракции. Приложи квитанцию к заполненному ящику и сдай его там же.')
  if (has('Dire Maul Tribute buffs are now removed on death.', 'These buffs last for 2 hours'))
    return card('Баффы за дань в Забытом Городе теперь пропадают после смерти',
      'Время действия осталось прежним — два часа. Раньше эти эффекты сохранялись и после воскрешения.')
  if (/Hotfixes/i.test(title) && has('Stamina now provides 15 health per point (was 10 health per point) of Stamina above 20 points of Stamina.',
    'Damage done by enemies in high-level (50+) dungeons increased by 10%.','Damage done by all outdoor world enemies increased by 20%.'))
    return card('Выносливость даёт больше здоровья, а противники бьют сильнее',
      'Каждое очко выносливости сверх первых 20 теперь даёт 15 здоровья вместо 10.',
      'В открытом мире урон противников вырос на 20%, в подземельях 50-го уровня и выше — на 10%.',
      has('Health granted by bandages, food, and healing potions (including rejuvenation and discolored potions) increased by 25%.','Mana gained from drinks increased by 25%.') &&
        'Бинты, еда и лечебные зелья восстанавливают на 25% больше здоровья, напитки — на 25% больше маны.',
      has('Frostfire Bolt was gaining two times the normal benefit from Arcane Blast stacks.') &&
        'Маг. «Стрела ледяного огня» больше не получает двойной бонус от стаков «Чародейской вспышки».',
      has('Shadow Focus now increases the chance that your Mana Burn spell lands.') &&
        'Жрец. «Средоточие Тьмы» теперь повышает шанс попадания заклинанием «Сожжение маны».')
  if (/World Buffs/i.test(title) && has('The Warchief’s Blessing, Might of Stormwind, and Rallying Cry of the Dragonslayer world buffs now affect players in all capital cities',
    'Warchief’s Blessing and Might of Stormwind no longer affect players in Durotar, The Barrens, Elwynn Forest, Westfall, or Redridge Mountains.'))
    return card('За мировыми баффами теперь можно идти в любую столицу',
      'Во всех столицах действуют Warchief’s Blessing, Might of Stormwind и Rallying Cry of the Dragonslayer.',
      'Первые два баффа больше не раздают в Дуротаре, Степях, Элвиннском лесу, Западном Крае и Красногорье.',
      has('Enchant Bracer - Lesser Deflection and Enchant Necklace - Deflection now grant their stated +5 Defense (was incorrectly +2).') &&
        'Чары Lesser Deflection для наручей и Deflection для ожерелья теперь дают +5 к защите вместо +2.',
      has('Grand Crusader Dathrohan should now always transform when his health reaches 40%.') &&
        'В Стратхольме Датрохан теперь должен каждый раз превращаться при 40% здоровья.')
  if (has('Undermine Real crates value and volume have been increased.', 'Resource costs of many potions, elixirs and flasks will be significantly reduced soon.'))
    return card('На изготовление рейдовых расходников скоро понадобится меньше материалов',
      'Джош Гринфилд рассказал, что у многих зелий, эликсиров и настоев снизят требования к реагентам.',
      'Ящики за Undermine Real уже улучшили. В них стало больше материалов, а содержимое ценнее.',
      has('dry runs with only food or flasks first to learn') &&
        'Совет Гринфилда на освоение босса — пока учите механики, хватит еды или настоя. Полный набор расходников пригодится, когда уже близки к убийству.')
  if (has('Before you start killing bosses in the Barrow Deeps raid, you can farm trash for Friendly reputation', 'Each mob kill grants between 5 and 40 reputation', "it's unclear what reputation you need to unlock the door"))
    return card('Как быстрее набрать репутацию с The Watchers в Barrow Deeps',
      'До убийства первого босса можно добить репутацию до дружелюбия на обычных мобах. За каждого дают от 5 до 40 очков.',
      'Дальше за них репутации уже не дадут. Сколько нужно для доступа к последним боссам, пока неизвестно.')
  if (has('Once you get Friendly reputation, you can head to Nelanna Keeneye at /way #1452 52.8 40.4.', 'A Ring of Gems, where you can trade 8 Enchanted Thorium Bar for one ring!', 'The Watchers'))
    return card('Как получить кольцо за репутацию с The Watchers',
      'Подними репутацию до дружелюбия. Это можно сделать на обычных мобах в Barrow Deeps.',
      'У Nelanna Keeneye возьми задание A Ring of Gems. Координаты — /way #1452 52.8 40.4',
      'За 8 зачарованных ториевых слитков можно выбрать одно кольцо.',
      has('some players have noted that you can purchase additional rings at Honored Reputation') &&
        'По словам игроков, с уровня «Уважение» можно купить ещё одно кольцо для второго спека.')
  if (has('Barrow Deeps is a brand-new 10-player raid with 8 bosses.', 'You need to defeat the first 5 bosses first.', 'Each boss drops a Fragment needed to build the Broach of the Wardens', "Hyjal Summit is a new 20-player raid.", "Onyxia's Lair is the returning 40-player raid"))
    return card('Первые рейды WoW Forever рассчитаны на 10, 20 и 40 игроков',
      'В Barrow Deeps идут вдесятером. Внутри восемь боссов. С первых пяти падают фрагменты броши, для изготовления которой нужна репутация.',
      'Hyjal Summit — на 20 игроков.', 'Логово Ониксии — на 40 игроков.')
  if (has('Restarts are scheduled to occur at 2am Eastern/11pm Pacific.', 'estimated downtime is 1 hour'))
    return card('Blizzard объявила об экстренном перезапуске серверов WoW Forever',
      'Перезапуск назначен на 02:00 по восточному времени США (23:00 по тихоокеанскому). В Battle.net указано, что работы могут занять около часа.')
}
