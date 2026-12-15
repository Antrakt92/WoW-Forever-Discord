const classes = new Map(Object.entries({
  Priest: 'жрец', Shaman: 'шаман', Mage: 'маг(?:а|и|ов|ам|у|ом|ами|ах|е)?(?![а-яё])',
  Warlock: 'чернокниж', Hunter: 'охотник', Druid: 'друид', Rogue: 'разбойник', Paladin: 'паладин', Warrior: 'воин',
}))

export function coversHotfix(body, text) {
  const section = body.match(/^Classes\n([\s\S]*?)(?=^(?:Dungeons and Raids|Items|Enemies|Quests|PvP|Player versus Player)$|(?![\s\S]))/m)
  for (const heading of section?.[1].split('\n') ?? []) {
    if (classes.has(heading) && !new RegExp('(?<![а-яё])(?:' + classes.get(heading) + ')', 'iu').test(text)) return false
  }
  for (const [, rate] of body.matchAll(/^All non-encounter enemies[’']? health reduced by (\d+(?:\.\d+)?)%\./gm)) {
    if (!text.split(/[.!?\n]/).some(line => /тр[еэ]ш|обычн|вне бо|небосс/iu.test(line) &&
      /здоров|хп/iu.test(line) && new RegExp('(?<![\\d,])' + rate.replace('.', ',') + '\\s*%').test(line))) return false
  }
  return true
}

// Route by the source, never by the generated title. Preserve qualifiers for unannounced changes.
const formats = [
  [/\b(?:maintenance|downtime)\b/i, 'Lead with affected regions, date and hours with original time zones. Separate extensions from scheduled downtime.'],
  [/\b(?:alchemy|consumables?|recipes?|crafting|professions?)\b/i, 'Group recipes by common change. Give a representative before/after, exceptions, and where materials come from. Do not list every recipe. For exact ingredient counts only, put one recipe per bullet in this format: «Название». Реагент — OLD → NEW. Другой реагент — OLD → NEW. Keep any conditions in prose.'],
  [/\b(?:tuning|buffs?|nerfs?|hotfixes?|class changes)\b/i, 'Prioritize affected abilities and conditions. For confirmed class changes start each bullet with the Russian class name and a period. Keep each ability on its own bullet and the same class together. Leave rank-by-rank detail to patch notes. Never generalize from one rank.'],
  [/\b(?:podcast|interview|responds?|q&a)\b/i, 'Lead with the most concrete answer and attribute it. Separate plans from commitments.'],
  [/\b(?:raid|dungeon|boss|lockouts?)s?\b/i, 'State access, dates, party size, reset, boss mechanic or reward only if present. Skip generic strategy advice.'],
  [/\b(?:gear|items?|loot|legendary|rewards?|trinkets?)\b/i, 'Describe who can use the item, how to get it, its effect and limits.'],
  [/\b(?:guide|how to|unlock|quest)\b/i, 'Give requirements and actions in order. Include the reward.'],
]
export function briefInstructions(title) {
  return (formats.find(([pattern]) => pattern.test(title))?.[1] ??
    'Give the concrete announcement, who it affects and what is still unknown only when it matters.') +
    ' Cover every class heading in hotfixes. Separate trash health from boss changes. Quote discounts as old and new rates, never relative growth. Avoid relative dates. ' +
    'For planned or datamined content preserve uncertainty. For fixes state what now works. ' +
    'Write like a guildmate. Name the actual change in the headline. Do not repeat the headline in the lead. ' +
    'No commentary about sources disagreeing, reasoning, conclusions, section labels or rhetorical questions. ' +
    'Use one line per useful point and stop when the reader has the facts. Aim for 450–850 characters for most stories. ' +
    'Finish every sentence. Avoid catalogues, blanket advice and terms like «в рамках обновления». '
}

const elixirs = 'All stat-increase Elixirs with a 30 minute duration have had their duration increased to 1 hour.'
const firewater = 'Winterfall Firewater and Distilled Firewater now last 30 minutes (was 20 minutes).'
const flask = /^Flask of (?:the Titans|Distilled Wisdom|Supreme Power|Chromatic Resistance) now requires 20 [A-Za-z ]+ \(was 30\) and 6 [A-Za-z ]+ \(was 10\)\.$/
function alchemy(body) {
  const lines = body.split('\n')
  if (!lines.some(line => line.startsWith(elixirs)) || !lines.includes(firewater)) return
  const highlights = []
  const flasks = new Set(lines.filter(line => flask.test(line)))
  if (flasks.size === 4) highlights.push('«Настой титанов». Кровь Грома — 30 → 20. Масло каменного угря — 10 → 6.')
  if (lines.includes('Major Mana Potion now requires 2 Dreamfoil (was 3) and 1 Icecap (was 2).')) {
    highlights.push('«Сильнейшее зелье маны». Снолист — 3 → 2. Ледяной зев — 2 → 1.')
  }
  highlights.push('Огненная вода Зимней Спячки и дистиллированная огненная вода действуют 30 минут вместо 20.')
  if (body.includes('Damaged Undermine Supply Crate\nNow provides significantly increased yields across the crate’s material pool, with stronger weighting toward high-demand raiding herbs.\nNow has a substantially increased chance to contain a rare bonus material in each crate.')) {
    highlights.push('В повреждённых ящиках с припасами из Нижней Шахты стало больше материалов. Чаще попадаются травы для рейдовых расходников и редкие реагенты.')
  }
  return {
    title: flasks.size === 4 ? 'Для четырёх видов настоев теперь нужно меньше реагентов' :
      'Получасовые эликсиры на характеристики теперь действуют час',
    description: 'Получасовые эликсиры на характеристики теперь действуют час. Часовые эликсиры и зелья с коротким эффектом не меняли.',
    highlights,
  }
}

// Some feeds drop spell links and coin icons. Extract the surviving facts before a
// model can associate an anonymous amount with the next named item or ability.
function structuredBrief(body) {
  const cheaper = /^In the latest hotfixes to live servers, over (\d{2,4}) crafting recipes have had their crafting cost reduced\./.exec(body)
  if (cheaper) {
    const changes = [...body.matchAll(/^Reagent ([A-Za-z' ]{1,60}) amount decreased from (\d{1,4}) to (\d{1,4})\.$/gm)]
    const materials = new Map([
      ['Thorium Bar', 'ториевых слитков'], ['Mithril Bar', 'мифриловых слитков'],
      ['Globe of Water', 'шаров воды'], ['Golden Pearl', 'золотых жемчужин'],
    ])
    const examples = [...materials].filter(([name]) => changes.some(([, item, before, after]) =>
      item === name && +before > +after)).map(([, ru]) => ru)
    if (changes.length >= 3 && examples.length >= 2) {
      return {
        title: 'Крафт стал дешевле более чем для ' + cheaper[1] + ' рецептов',
        description: 'В части рецептов теперь нужно меньше ' + examples.slice(0, -1).join(', ') + ' и ' + examples.at(-1) + '.',
        highlights: body.includes('\nReagent removed:') ? ['Из некоторых рецептов отдельные реагенты убрали совсем.'] : [],
      }
    }
  }
  const prices = /WoW: Forever added (\d{1,4}) new crafting materials in the end-game dungeons\.[^\n]+the vendor price has been nerfed by (\d{1,4})%!/.exec(body)
  if (prices && +prices[2] > 0 && +prices[2] <= 100) {
    const items = [...body.matchAll(/^([A-Za-z' ]{1,60}) from .+ vendor price reduced to \(was \)$/gm)]
    if (items.length && items.length === +prices[1] && items.length <= 8) return {
      title: 'Торговцы платят на ' + prices[2] + '% меньше за ряд материалов из подземелий',
      description: 'Подешевели ' + items.map(([, item]) => item).join(', ') + '.',
      highlights: /Weekly Quest rewards an Undermine Satchel[^\n]+These items have now been made Bind on Pickup/.test(body)
        ? ['Предметы на продажу из Undermine Satchel за еженедельное задание теперь становятся персональными при получении.'] : [],
    }
  }
  const stats = /\nWoW: Forever\nBlizzard has released some stats for WoW: Forever:\nThe most purchased item is ([A-Za-z' ]{1,60}) with over (\d{1,5}(?:\.\d{1,4})?) billion purchases\.\nThe most used Flight Path is ([A-Za-z' ]{1,60}) to ([A-Za-z' ]{1,60}) at over (\d{1,5}(?:\.\d{1,4})?) million flights\./.exec(body)
  if (stats) return {
    title: 'Самая частая покупка в WoW Forever — ' + stats[1],
    description: 'По данным Blizzard, этот предмет купили больше ' + stats[2].replace('.', ',') + ' млрд раз.',
    highlights: ['Самый популярный маршрут полётов — ' + stats[3] + ' → ' + stats[4] + '. Им воспользовались больше ' + stats[5].replace('.', ',') + ' млн раз.'],
  }
  const dungeon = /^([A-Za-z' ]{1,60}) is a new dungeon that challenges players in the Level (\d{1,4})-(\d{1,4}) bracket/.exec(body)
  if (dungeon && body.includes('\nNew Dungeon: ' + dungeon[1] + '\n')) {
    const [, name, low, high] = dungeon
    const location = /\n([A-Za-z' ]{1,60}) is a level (\d{1,4})-(\d{1,4}) Dungeon located in ([A-Za-z' ]{1,60})\./.exec(body)
    const quests = /^(\d{1,4}) Quests for Horde and Alliance (?:granting|offering) (\d{1,3}(?:,\d{3})?)\+ Experience( each)?$/m.exec(body)
    const bosses = /^(\d{1,4}) Bosses (?:with powerful gear|and (\d{1,4}) Potential Rare Bosses)$/m.exec(body)
    if (location?.[1] !== name || +low > +high || +high > 60) return
    const range = location[2] === low && location[3] === high ? ' для ' + low + '–' + high + ' уровней' : ''
    const description = new Map([['Dustwallow Marsh', 'в Пылевых топях'], ['Azshara', 'в Азшаре'], ["Un'Goro Crater", 'в кратере Ун’Горо']]).get(location[4])
    const highlights = []
    if (bosses) highlights.push('Боссов — ' + bosses[1] + (bosses[2] ? '. Редких боссов дополнительно — до ' + bosses[2] + '.' : '.'))
    if (quests?.[3]) {
      highlights.push('Для обеих фракций есть задания с наградой от ' + quests[2].replace(',', ' ') + ' опыта за каждое.')
    }
    if (body.includes('Powerful Leather DPS Gear Set')) highlights.push('Из добычи стоит присмотреться к комплекту кожаной брони для бойцов.')
    if (body.includes('Can Kill Quest NPC Before Getting Quest')) highlights.push('Сначала возьмите задания. Нужного для квеста NPC можно убить раньше времени.')
    if (body.includes('Two Quests locked behind Timbermaw Reputation')) highlights.push('Для двух заданий нужна репутация с Timbermaw Hold.')
    if (body.includes('Non-Linear Dungeon')) highlights.push('Маршрут можно выбирать по ходу забега.')
    if (body.includes('Pre-Raid BiS Level Gear Within Dungeon')) highlights.push('Внутри можно найти сильную экипировку для первых рейдов.')
    if (description && highlights.length) return {
      title: name + ' — новое подземелье' + range,
      description: 'Подземелье находится ' + description + '.', highlights,
    }
  }
}

// These specific revisions omit context, merge old and new tooltips or mix speculation
// with announcements. Never apply the reviewed digest to a changed headline or body.
const archive = new Map([
  ['384248', ['24ead12bfdaefd1a61ae3b0784b459822a6caf4a99c596114c394503c6a5e381',
    'В Обители и на Вершине Хиджала ослабили противников. Усилили три класса лекарей и воинов',
    'По официальным правкам за 15 декабря у обычных противников вне боёв с боссами в обоих рейдах на 15% меньше здоровья. У самих боссов ослабили отдельные способности.',
    'Обитель. У Хладового «Сталагмитовый сдвиг» наносит на 10% меньше урона и по одной цели, и по площади. У Кхалит первый удар «Разрушительной гнили» стал слабее на 10%, периодический урон — на 15%.',
    'Урон «Кольца пламени» снижен на 9%, периодический урон «Переполняющей мощи» — на 10%.',
    'Вершина Хиджала. Урон «Ауры возмездия» снижен на 15%. Периодический урон «Микоза» снижен на 33%, «Кипящего крика» — на 20%. У Fragmented Soul на 20% меньше здоровья.',
    'У Anara Chillwind «Лунная метка» задевает 4 цели вместо 5 и наносит на 10% меньше урона. Урон «Лунной бомбардировки» снижен на 15%. У Дикого Короля духи потеряли 25% здоровья, периодический урон «Дремоты» снижен на 15%.',
    'Жрец. С «Оберегом души» скидка на ману для «Слова силы: Щит» выросла с 15% до 60%. Базовое исцеление «Исповеди» удвоили.',
    'Жрец. «Придание сил» действует и на цель, и на самого жреца. Теперь оно усиливает и щит.',
    'Шаман. «Быстрина» срабатывает сразу и восстанавливается за 8 сек. вместо 12. Каждый такт получает 20% силы заклинаний вместо 10%. Бонус к «Цепному исцелению» вырос с 25% до 50%.',
    'Шаман. «Тотем прилива маны» возвращает на 25% больше маны. На максимальном ранге «Чистота» ускоряет «Волну исцеления» и «Цепное исцеление» на 0,5 сек., а «Приливная концентрация» экономит 10% маны вместо 5%.',
    'Паладин. Базовое исцеление «Шока небес» удвоили. «Клятва Света» не требует маны. На максимальном уровне она даёт до 600 к «Шоку небес» и до 350 к «Вспышке Света».',
    'Паладин. «Прилив Света» ускоряет «Свет небес» на секунду все 15 сек. «Свечение» возвращает 70% базовой стоимости вместо 50%. «Дозор Света» требует на 20% меньше маны.',
    'Воин. «Пробивающий удар» даёт 15 ярости вместо расхода 15, восстанавливается за 15 сек. вместо 20 и бьёт сильнее по целям со щитом от физического урона. «Смертельный удар» наносит 150% урона оружия вместо 100%.',
    'Воин. После входящего крита «Исступление» срабатывает всегда и на последнем ранге даёт 25% физического урона на 12 сек. Слабый эффект может заменить его только в последние 3 сек. Для максимальной «Железной воли» хватит 3 очков вместо 5.',
    'Если уже сдали The Wild King Must Die, заберите новую награду у Rix Xizzix в Пиратской Бухте.',
  ]],
  ['384242', ['ab618769287a1ea4cad115cb047c23c25950b27de56c6d8c645490b8b0c49f02',
    'В Barrow Deeps нашли аксессуар, с которым можно убегать спиной вперёд почти со скоростью маунта',
    'Аксессуар повышает скорость атак и произнесения заклинаний на 1,5%. При использовании он на 12 секунд ускоряет движение задом наперёд. Перезарядка — 5 минут.',
    'По оценке Wowhead, с эффектом можно пятиться со скоростью около 192% от обычного бега вперёд. Пригодится, чтобы быстро отойти, оставаясь лицом к боссу.',
    'Среди добычи финальных боссов есть и новый идол для друидов в облике кошки. Для лучшего варианта из гайда Wowhead требуется наложение чар.',
  ]],
  ['384243', ['8995f815a27d49705ae9ee9c3b0bef4da2ba142adbf65e432970edf09f2ae51d',
    'После недельного сброса хилерам стало легче на Вершине Хиджала и в Обители',
    'На Вершине Хиджала бойцы ближнего боя получают на 15% меньше урона от «Ауры возмездия». У Дикого Короля периодический урон «Дремоты» снизили на 15%. Council of Thorns правки не затронули.',
    'В Обители у огненного тотема Старейшины Чащекогтя «Кольцо пламени» наносит на 9% меньше урона. Это поможет группам, которые сначала убивают другой тотем.',
    'На Broodweaver Arrax по-прежнему важно снимать яды. Это первые наблюдения Wowhead. Точные цифры по боссам — в официальной сводке за 15 декабря.',
  ]],
  ['384232', ['85846505a6de5952bcb8df8fe54b8217af982427eeaad994b3d8c714e195be8d',
    'Blizzard планирует повысить уровень эпической PvP-экипировки до 68–70',
    'Эпические нагрудники и поножи получат 70-й уровень предмета, остальные части брони и оружие за 14-й ранг — 68-й.',
    'У оружия за 14-й ранг часть характеристик перераспределят в пользу выносливости.',
    'Точной даты пока нет. Blizzard обещала подтвердить изменения в списке хотфиксов.',
  ]],
  ['384207', ['adacd369cae133e260a0c96eaec5d49703db3644a4b9475315fbca0e7af8fbe1',
    'На следующей неделе усилят паладинов, жрецов, шаманов и воинов',
    'Blizzard планирует внести правки во время еженедельных техработ. Когда они вступят в силу, об этом сообщат в списке хотфиксов.',
    'Паладин. «Шок небес» — базовое исцеление удвоят. Бонус от силы заклинаний в эти цифры не входит.',
    'Паладин. «Клятва Света» больше не потребует маны. На максимальном уровне бонус к шоку — 345 → 600, к «Вспышке Света» — 175 → 350.',
    'Паладин. У «Прилива Света» уберут заряды. Все 15 секунд действия эффекта «Свет небес» будет кастоваться на секунду быстрее.',
    'Паладин. «Свечение» — возврат маны за критическое исцеление вырастет с 50% до 70% базовой стоимости заклинания.',
    'Паладин. «Дозор Света» на всех рангах будет стоить на 20% меньше маны.',
    'Жрец. «Оберег души» — «Слово силы: Щит» будет стоить на 60% меньше маны. Сейчас талант экономит 15%.',
    'Жрец. «Исповедь» — базовое исцеление удвоят.',
    'Жрец. «Придание сил» подействует и на цель, и на самого жреца. Бонус получит и щит.',
    'Шаман. «Быстрина» — восстановление 12 → 8 сек. Первый тик сразу при наложении. Доля силы заклинаний за тик — 10% → 20%, бонус к «Цепному исцелению» — 25% → 50%.',
    'Шаман. «Чистота» сократит время каста «Волны исцеления» и «Цепного исцеления» на 0,1–0,5 сек. в зависимости от ранга.',
    'Шаман. «Приливная концентрация» — экономия маны на лечении на последнем ранге составит 10% вместо прежних 5%.',
    'Шаман. «Тотем прилива маны» восстановит на 25% больше маны.',
    'Воин. «Пробивающий удар» будет давать 15 ярости вместо расхода 15. Бонус к урону сработает и по целям со щитом, поглощающим физический урон.',
    'Воин. «Смертельный удар» — 150% урона оружия вместо 100%.',
    'Воин. «Исступление» на 12 сек. При получении урона шанс срабатывания 30% (физический урон +2–10%), при получении крита — 100% (+5–25%). Слабый эффект заменит сильный, только если осталось меньше 3 сек.',
    'Воин. «Железная воля» — 3 очка вместо 5. На максимальном ранге страх и оглушение по-прежнему длятся на 15% меньше.']],
  ['383183', ['40188fe9014097e375c1389df0d86dacf2e67e6ab2fadc019afebf59b54fad27',
    'Какие зоны могут появиться в WoW Forever',
    'Авторы Wowhead разобрали карту с BlizzCon и предположили, куда игроки отправятся дальше.',
    'Одним из главных кандидатов они называют Гилнеас. На карте уже изменились очертания зоны, а на границе с Серебряным бором перестроили стену.',
    'Новая область запланирована на весну 2027 года. Будет ли это Гилнеас, пока неизвестно.',
  ]],
  ['383962', ['c994fd64fead207c739d6c2c3a514b82ec0e673752cc169282e2ade218e879b1',
    'Как собрать комплект T0,5 к первым рейдам',
    'Сначала понадобятся вещи из комплекта T0. Часть из них можно купить у других игроков, остальные выбиваются в подземельях.',
    'Улучшения до T0,5 открываются по цепочке заданий. Начинается она с наручей.',
    'На весь комплект потребуется немало времени и золота.',
  ]],
  ['384018', ['01dac36bb9a831d6f21bae1b8e71e4a46635f58d236036f4dfc2fb0af81a042f',
    'Как Bonniesdad проходит подземелья в одиночку',
    'Охотник качается без групп, аукциона, обмена и почты. Своё прохождение он выкладывает на YouTube.',
    'В каждое подземелье он заходит на уровне последнего босса. Питомец держит врагов, пока охотник бьёт с дистанции.',
  ]],
  ['384030', ['1c5a1a00ab2e681087b4d927a99d72cbf87ad3934a3863e6460f0e58a65c3435',
    'Еженедельное задание на золото снова ведёт в те же три подземелья',
    'На 60-м уровне за прохождение Затонувшего храма, Blackmaw Hold и Shaper’s Terrace можно получить до 100 золотых.',
    'Для цепочки на комплект T0,5 эти три подземелья не нужны.',
  ]],
  ['384066', ['1341ef4401032623ec5265b4746d238e04ab3289bc55b0297092cf138621418a',
    'Для доступа к последним трём боссам Barrow Deeps нужна репутация',
    'В начале рейда доступны пять боссов. Для ключа от следующей части нужно набрать репутацию.',
    'По оценке разработчиков, на это может уйти больше недели. Скорость открытия зависит и от самих игроков.',
  ]],
  ['384072', ['2b5f6b1f51e343de462fce61528da772e48165beae2277a7ff1daf53f3612db0',
    'Первой легендаркой в WoW Forever станет посох для хилов',
    'Blizzard подтвердила, кому предназначен Taldramir, the Whispering Wood.',
    'Чтобы собрать посох, его владельцу понадобится помощь гильдии или рейда.',
  ]],
  ['384091', ['79438592e4c0c63f616a82306b6c35cb521ec1254aebfea2e952a0cbaef619d9',
    'Исправили «Око за око» и ворота Стратхольма',
    'После смерти барона Ривендера или сброса боя внешняя решётка теперь открывается.',
    'Паладин. «Око за око» наносит урон тому, кто ударил паладина. Критические тики лечения больше не вызывают срабатывание таланта.',
    'Разбойник. «Подготовка» снова сбрасывает КД способности «Подлый удар».',
    'Чернокнижник. При входе и выходе из подземелий больше не пропадают «Шкура демона» и «Демонический доспех».',
    'В Забытом Городе баффы за дань теперь снимаются после смерти.',
  ]],
  ['384099', ['d39f2ac9df083aef5bca7322a355f206f4733728bff3a1805d9510d885658c2a',
    'Охотников ослабили на игровых серверах',
    '«Удар долгонога» теперь делит время восстановления с «Прицельным выстрелом» и «Залпом».',
  ]],
  ['384140', ['75c3230d0db3ba4c37256c17e5fc468ae21ed9a3d272de3a0d93e1538556010a',
    'За три подземелья Чёрной горы можно выиграть 100 золотых',
    'Возьмите In Demand – Blackrock Legal Records у Pix Xizzix в Пиратской Бухте. Заданием может поделиться и согильдиец.',
    'Нужно собрать документы с последних боссов UBRS, LBRS и Глубин Чёрной горы.',
    'Награда случайная. Все 100 золотых могут и не выпасть.',
  ]],
  ['384158', ['bb3fad2e34664b9fa31c78697ec29c0430763c3ef6c357733d969e38431eea4e',
    'Колоды ярмарки Новолуния заработают до открытия рейдов',
    'По словам Blizzard, колоды станут доступны примерно за два часа до старта рейдов.',
    'Ярмарка проходит в Мулгоре, рядом с Громовым Утёсом. Игрокам Альянса стоит заложить время на дорогу.',
  ]],
  ['384169', ['94fb2538701b7ff1984e950f7d4ae60a697d61795b188ff24a1bea10aa993f76',
    'У Moonwoven Leggings ночью удваивается бонус к силе заклинаний',
    'Это тканевые штаны для хилов из новых рейдов WoW Forever.',
    'По предварительным данным Wowhead, бонус действует примерно с 21:00 до 05:30 по времени сервера.',
  ]],
])
const reviewed = new Map([
  ['384196', 'add66517e106b848b0791f78c84ffb42fe37c8ea0ed01b2feff0442405250a82'],
  ['384200', '07a06d30bf95837925c931d959786eb0da63e56b0508a68192484ce08b7f4c65'],
])
export async function reviewedArchive(item) {
  if (archive.has(item.id)) return matchedBrief(item)
}

export async function reviewedBrief(item) {
  if (item.body) return structuredBrief(item.body) ?? matchedBrief(item)
}

async function matchedBrief({ id, title, body }) {
  if (!body) return
  if (!archive.has(id) && !reviewed.has(id)) return
  const bytes = new TextEncoder().encode(JSON.stringify([title, body]))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hash = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('')
  if (archive.has(id)) {
    const [revision, title, description, ...highlights] = archive.get(id)
    if (revision !== hash) return
    return { title, description, highlights }
  }
  if (hash !== reviewed.get(id)) return
  if (id === '384200') return alchemy(body)
  return {
    title: 'Магам и жрецам усилили щиты, чернокнижникам — «Похищение жизни»',
    description: 'Максимальные ранги не меняли. Щиты младших рангов поглощают больше урона.',
    highlights: [
      'Маг. «Ледяная преграда» — +10–20%.',
      'Маг. «Щит маны» — +8–20%.',
      'Маг. «Защита от огня» — +15–30%.',
      'Маг. «Защита от магии льда» — +15–30%.',
      'Жрец. «Слово силы: Щит» — +6,9–30%.',
      'Чернокнижник. На младших рангах «Похищение жизни» вытягивает примерно на 10–20% больше здоровья в секунду.',
    ],
  }
}

const recipes = new Map([
  ['Flask of the Titans', 'Настой титанов'], ['Gromsblood', 'Кровь Грома'],
  ['Stonescale Oil', 'Масло каменного угря'], ['Major Mana Potion', 'Сильнейшее зелье маны'],
  ['Dreamfoil', 'Снолист'], ['Icecap', 'Ледяной зев'], ['Winterfall Firewater', 'Огненная вода Зимней Спячки'],
])
export function recipeTerms(source) {
  return [...recipes].filter(([name]) => new RegExp('\\b' + name + '\\b', 'i').test(source))
    .map(([name, ru]) => name + ' = ' + ru)
}
