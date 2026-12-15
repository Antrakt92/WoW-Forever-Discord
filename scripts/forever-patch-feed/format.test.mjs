import assert from 'node:assert/strict'
import test from 'node:test'
import { articleIndex, extractArticle, formatPatch, NOTES, readArticle, readFeed, SITE } from './format.mjs'

const anchor = 'hotfix-2026-12-01'
const entry = { title: 'Хотфикс, 1 декабря 2026 г.', link: SITE + NOTES + '#' + anchor }
const date = 'Tue, 01 Dec 2026 12:00:00 GMT'

function article(body) {
  const html = `<ol><li class='patch' id = '${anchor}'><div class='padded bt-build-id'></div>
    <div class='bt-build-body'>${body}</div></li></ol>`
  return readArticle(extractArticle(html, articleIndex(html).get(anchor)))
}

test('gear art needs matching image and caption IDs, ambiguous elixirs need a verified item link', () => {
  const link = (id, text) => '<a href="/ru/item/' + id + '/test" data-tip="' + id + '">' + text + '</a>'
  const read = text => article('<section data-topic="items"><h3>Предметы</h3><ul><li>' + text + '</li></ul></section>')
  const img = '<img src="/icon/inv_misc_monsterclaw_01.jpg">'
  const name = 'Кровавые атакующие когти'
  assert.equal(read(link(280068, img) + link(280067, name)).items, undefined)
  assert.equal(read(link(13447, name)).items, undefined)
  assert.equal(read(link(13447, 'Эликсир мудрецов')).items[0].texture, 'inv_potion_29')
  assert.equal(read(link(13447, 'Эликсир мудрецов') + link(250338, 'Эликсир мудрецов')).items, undefined)
  const gear = read(link(280068, img) + link(280068, name))
  const code = '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:123456789012345678>'
  const cards = formatPatch(entry, gear, Infinity, true, new Map([['inv_misc_monsterclaw_01', code]]))
  assert.ok(JSON.stringify(cards).includes(code + '\u00a0' + name))
})

test('preserves spellbook identity and texture only from consistent linked abilities', () => {
  const img = texture => `<img src="/icon/${texture}.jpg">`
  const spell = (id, href, texture, name) =>
    `<a class="pn-live-spell" data-spell="${id}" href="${href}">${img(texture)}${name}</a>`
  const frost = '/ru/spellbook/mage#s=mage-frost-ward&f=update'
  const parsed = article(`<section data-class="mage"><h3>Маг</h3><ul>
    <li>${spell('mage-frost-ward', frost, 'spell_frost_frostward', 'Защита от магии льда')}</li>
    <li>${spell('mage-fire-ward', frost, 'spell_fire_firearmor', 'Защита от огня')}</li>
    <li>${spell('mage-fire-ward', 'https://other.invalid/ru/spellbook/mage#s=mage-fire-ward', 'spell_fire_firearmor', 'Защита от огня')}</li>
    <li>${spell('mage-mana-shield', '/ru/spellbook/mage#s=mage-mana-shield', 'spell_shadow_detectlesserinvisibility', 'Щит маны')}</li>
    <li>${spell('mage-mana-shield', '/ru/spellbook/mage#s=mage-mana-shield', 'spell_frost_frostward', 'Щит маны')}</li>
    <li>${spell('undead-touch-of-the-grave', '/ru/racials#race=horde-undead&ability=racial-undead-touch-of-the-grave', 'spell_shadow_fingerofdeath', 'Могильное касание')}</li>
  </ul></section>`)
  assert.deepEqual(parsed.abilities, [
    { id: 'mage-frost-ward', name: 'Защита от магии льда', texture: 'spell_frost_frostward' },
    { id: 'undead-touch-of-the-grave', name: 'Могильное касание', texture: 'spell_shadow_fingerofdeath' },
  ])
  assert.match(parsed.sections[0].lines[1], /Защита от огня/)
})

test('renders only the verified ability emoji once per bullet, with text fallback for everything else', () => {
  const parsed = article(`<section data-class="hunter"><h3>Охотник</h3><ul>
    <li>«Взрывная ловушка» срабатывает. Эффект взрывной ловушки исправлен.</li>
    <li>Исправлено действие ледяных ловушек. Freezing Trap не менялась.</li>
    <li>«Шока небес» и Holy Shock упомянуты в одном пункте.</li>
    <li>&lt;:wow_fake:900000000000000009&gt; не является игровой способностью.</li>
  </ul></section>`)
  for (const limit of [Infinity, 6500]) {
    const text = formatPatch(entry, parsed, limit, true).flatMap(message => message.embeds)
      .map(embed => embed.description).join('\n')
    assert.match(text, /<:wow_explosive_trap:900000000000000007>\u00a0«Взрывная ловушка»/u)
    assert.equal(text.match(/<:wow_explosive_trap:/gu)?.length, 1)
    assert.match(text, /<:wow_frost_trap:900000000000000008>\u00a0ледяных ловушек/u)
    assert.match(text, /Freezing Trap не менялась/u)
    assert.match(text, /<:wow_holy_shock:900000000000000009>\u00a0«Шока небес»/u)
    assert.equal(text.match(/<:wow_holy_shock:/gu)?.length, 1)
    assert.match(text, /\\<:wow\\_fake:900000000000000009\\>/u)
  }
  assert.doesNotMatch(JSON.stringify(formatPatch(entry, parsed)), /<:wow_explosive/u)
})

test('a compact message boundary cannot split a custom ability emoji', () => {
  const parsed = article(`<section data-class="hunter"><h3>Охотник</h3><ul>
    <li>${'б'.repeat(1530)} «Взрывная ловушка»</li>
  </ul></section>`)
  const messages = formatPatch(entry, parsed, 6500, true)
  const descriptions = messages.flatMap(message => message.embeds).map(embed => embed.description ?? '')
  assert.equal(descriptions.filter(description => description.includes('<:wow_explosive_trap:900000000000000007>')).length, 1)
  assert.ok(messages.every(message => Buffer.byteLength(JSON.stringify(message)) <= 6500))
})

test('numbered updates refresh one hotfix without changing its original date or receipt key', () => {
  const row = (n, label = n) => `<item><title>${entry.title}${label ? ', обновление ' + label : ''}</title>
    <link>${entry.link}</link><pubDate>${n ? date.replace('12:', '15:') : date}</pubDate>
    <guid>foreverchanges-${anchor}${n ? '-' + n : ''}</guid></item>`
  const feed = text => readFeed('<rss><channel>' + text + '</channel></rss>', { onIssue: () => assert.fail('invalid entry') })
  for (const order of [row(3) + row(2) + row(), row() + row(2) + row(3)]) {
    assert.deepEqual(feed(order), [{ ...entry, anchor, guid: 'foreverchanges-' + anchor, date: Date.parse(date), update: 3 }])
  }
  assert.equal(feed(row(2))[0].guid, 'foreverchanges-' + anchor)
  assert.throws(() => feed(row(3, 2)), /invalid entry/)
  assert.throws(() => feed(row(2).replace(', обновление 2', '')), /invalid entry/)
})

test('reads RSS comments, CDATA and XML entities without fabricating entries', () => {
  const xml = `<rss><channel><!-- <item>ignored</item> -->
    <item xmlns:extra="https://example.test">
      <title><![CDATA[Хотфикс <Классы> & таланты </item>]]> &#x2728;</title>
      <link>${entry.link}</link><pubDate>${date}</pubDate>
      <guid isPermaLink="false">foreverchanges-${anchor}</guid>
    </item></channel></rss>`
  const [record] = readFeed(xml)
  assert.equal(record.title, 'Хотфикс <Классы> & таланты </item> ✨')
  assert.equal(record.link, entry.link)
  assert.throws(() => readFeed(xml.replace('/ru/', '/other/')), /Unexpected ForeverChanges RSS item/)
  assert.throws(() => readFeed(xml.replace('https://foreverchanges.pro/', 'https://user@foreverchanges.pro/')),
    /Unexpected ForeverChanges RSS item/)
})

test('reads item-level RSS fields independently of nested extension metadata and instructions', () => {
  const hidden = `<item><title>Невидимая правка</title><link>${SITE}${NOTES}#hidden</link>
    <pubDate>${date}</pubDate><guid>foreverchanges-hidden</guid></item>`
  const used = `<item><title>Правка</title><guid>foreverchanges-${anchor}</guid>
    <link>${entry.link}</link><pubDate>${date}</pubDate>
    <ext:translation><title>Alternate title</title><guid>translation-id</guid></ext:translation>
  </item>`
  const issues = []
  const rows = readFeed(`<rss xmlns:ext="https://example.test"><channel>
    <?example ${hidden}?>${used}
  </channel></rss>`, { onIssue: issue => issues.push(issue) })
  assert.deepEqual(rows.map(({ anchor, title }) => [anchor, title]), [[anchor, 'Правка']])
  assert.deepEqual(issues, [])
})

test('only reads direct channel items and preserves an item with nested extension rows', () => {
  const item = (id, fields = '') => `<item><title>Правка</title>
    <link>${SITE}${NOTES}#${id}</link><pubDate>${date}</pubDate>
    <guid>foreverchanges-${id}</guid>${fields}</item>`
  const rows = readFeed(`<rss><channel>
    <ext:history>${item('extension')}</ext:history>
    ${item('outer', `<ext:history>${item('nested')}</ext:history>`)}
    ${item('latest')}
  </channel>${item('outside')}</rss>`)
  assert.deepEqual(rows.map(row => row.anchor), ['latest', 'outer'])
})

test('rejects concatenated feeds or a second RSS channel', () => {
  const item = `<item><title>Правка</title><link>${entry.link}</link>
    <pubDate>${date}</pubDate><guid>foreverchanges-${anchor}</guid></item>`
  const channel = `<channel>${item}</channel>`
  for (const xml of [`<rss>${channel}</rss><rss>${channel}</rss>`, `<rss>${channel}${channel}</rss>`]) {
    assert.throws(() => readFeed(xml), /Invalid ForeverChanges RSS structure/)
  }
})

test('quarantines an unclosed item inside an extension and resumes at the next channel item', () => {
  const item = (id, fields = '') => `<item><title>Правка</title>
    <link>${SITE}${NOTES}#${id}</link><pubDate>${date}</pubDate>
    <guid>foreverchanges-${id}</guid>${fields}</item>`
  const quarantined = []
  const rows = readFeed(`<rss><channel>${item('broken', '<ext:history><item></ext:history>')}
    ${item('healthy')}</channel></rss>`, { onQuarantine: id => quarantined.push(id) })
  assert.deepEqual(rows.map(row => row.anchor), ['healthy'])
  assert.deepEqual(quarantined, ['foreverchanges-broken'])
})

test('an extension cannot supply a missing canonical field and scalar markup is rejected', () => {
  const item = (id, fields) => `<item><guid>foreverchanges-${id}</guid>
    <link>${SITE}${NOTES}#${id}</link>${fields}</item>`
  const correct = `<title>Правка</title><pubDate>${date}</pubDate>`
  const quarantined = []
  const rows = readFeed(`<rss xmlns:ext="https://example.test"><channel>
    ${item('nested', `<title>Правка</title><ext:meta><pubDate>${date}</pubDate></ext:meta>`)}
    ${item('markup', `<title>Правка <strong>V2</strong></title><pubDate>${date}</pubDate>`)}
    ${item('normal', correct)}
  </channel></rss>`, { onQuarantine: id => quarantined.push(id) })
  assert.deepEqual(rows.map(row => row.anchor), ['normal'])
  assert.deepEqual(quarantined, ['foreverchanges-nested', 'foreverchanges-markup'])
})

test('truncated RSS comments and CDATA cannot turn their text into items', () => {
  const valid = `<item><title>Правка</title><link>${entry.link}</link>
    <pubDate>${date}</pubDate><guid>foreverchanges-${anchor}</guid></item>`
  const hidden = valid.replaceAll(anchor, 'hidden')
  for (const opening of ['<!--', '<![CDATA[']) {
    const rows = readFeed(`<rss><channel>${valid}${opening} ${hidden}`)
    assert.deepEqual(rows.map(row => row.anchor), [anchor])
  }
})

test('quarantines invalid and conflicting RSS items without losing other patches', () => {
  const item = (id, title, path = NOTES) =>
    `<item><title>${title}</title><link>${SITE}${path}#${id}</link>
      <pubDate>${date}</pubDate><guid>foreverchanges-${id}</guid></item>`
  const good = item('good', 'Исправление')
  const conflict = item('conflict', 'Первая версия')
  const bad = item('bad', 'Неподдерживаемая ссылка', '/post')
  const issues = []
  const quarantined = []
  const entries = readFeed(`<rss><channel>${good}${good}${conflict}${bad}${
    item('conflict', 'Вторая версия')}${item('bad', 'Другая версия')}
    ${item('latest', 'Ещё исправление')}</channel></rss>`, {
    onIssue: issue => issues.push(issue),
    onQuarantine: guid => quarantined.push(guid),
  })
  assert.deepEqual(entries.map(row => row.anchor), ['latest', 'good'])
  assert.deepEqual(issues, [
    { ordinal: 4, reason: 'invalid-item' },
    { ordinal: 5, reason: 'conflicting-guid' },
  ])
  assert.deepEqual(quarantined, ['foreverchanges-bad', 'foreverchanges-conflict'])
})

test('quarantines conflicting required fields inside one RSS item', () => {
  const item = (id, fields = '') => `<item><title>Правка</title>
    <link>${SITE}${NOTES}#${id}</link><pubDate>${date}</pubDate>
    <guid>foreverchanges-${id}</guid>${fields}</item>`
  const issues = []
  const quarantined = []
  const rows = readFeed(`<rss><channel>
    ${item('ambiguous', '<title>Иная правка</title>')}
    ${item('duplicate-link', `<link>${SITE}${NOTES}/page/2#duplicate-link</link>`)}
    ${item('two-ids', '<guid>foreverchanges-other-id</guid>')}
    ${item('normal', '<title>Правка</title>')}
  </channel></rss>`, {
    onIssue: issue => issues.push(issue),
    onQuarantine: id => quarantined.push(id),
  })
  assert.deepEqual(rows.map(row => row.anchor), ['normal'])
  assert.deepEqual(issues, [1, 2, 3].map(ordinal => ({ ordinal, reason: 'conflicting-fields' })))
  assert.deepEqual(quarantined, [
    'foreverchanges-ambiguous', 'foreverchanges-duplicate-link',
    'foreverchanges-two-ids', 'foreverchanges-other-id',
  ])
})

test('bounds feed diagnostics and rejects the feed if there are no usable rows', () => {
  const blanks = Array.from({ length: 30 }, (_, index) =>
    `<item><title>Строка без ссылки</title><guid>foreverchanges-test-${index}</guid></item>`)
  const issues = []
  const quarantined = []
  assert.throws(() => readFeed(`<rss><channel>${blanks.join('')}</channel></rss>`, {
    onIssue: issue => issues.push(issue),
    onQuarantine: guid => quarantined.push(guid),
  }), /no usable entries/)
  assert.equal(issues.length, 10)
  assert.deepEqual(issues.at(-1), { ordinal: 10, reason: 'invalid-link' })
  assert.equal(new Set(quarantined).size, 30)
  assert.equal(quarantined.at(-1), 'foreverchanges-test-29')
})

test('retains build intro, live class fixes, folded spec lines and client item notes', () => {
  const result = article(`
    <p>В сборке есть одно общее изменение.</p>
    <div class="pn-points">
      <p>Что говорит <a href="https://us.forums.blizzard.com/en/wow/t/1234/5">список изменений Blizzard</a>:</p>
      <section data-class="warrior">
        <h3><img src="/icon/classicon_warrior.jpg">Воин</h3>
        <ul class="pn-live-lines"><li><svg><title>Метка</title></svg>Ярость снижена на 7%.</li></ul>
      </section>
    </div>
    <div class="bt-notes pn-notes">
      <div class="pn-folds">
        <details class="bt-note-class pn-fold" data-class="warrior">
          <summary><img src="/icon/classicon_warrior.jpg"><span>Воин</span><small>1 изменение</small></summary>
          <h4 class="pn-spec">Защита</h4>
          <ul class="pn-lines"><li><span>Защита усилена.</span><small> Только со щитом.</small></li></ul>
        </details>
      </div>
      <details class="bt-note-class bt-note-items" id="items">
        <summary><img src="/icon/inv_misc_bag_08.jpg"><span>Предметы</span><small>1 новый</small></summary>
        <div class="bt-note-body">
          <p>В файлах один новый предмет.</p>
          <section><h4>Оружие</h4><ul><li><a href="/ru/item/123">Новый меч</a></li></ul></section>
        </div>
      </details>
    </div>`)
  assert.deepEqual(result.sections.map(({ title, lines }) => [title, lines]), [
    ['Обновление', ['В сборке есть одно общее изменение.']],
    ['Воин', ['Ярость снижена на 7%.', 'Данные игры · Защита: Защита усилена. Только со щитом.']],
    ['Предметы', ['Данные игры · В файлах один новый предмет.', 'Данные игры · Оружие: Новый меч']],
  ])
  assert.deepEqual(result.official, ['https://us.forums.blizzard.com/en/wow/t/1234/5'])
})

test('preserves nested changes, inline text and entities, using a local game icon fallback', () => {
  const result = article(`<!-- fake </li> -->
    <section data-class='mage'><h3>Маг</h3>
      <ul><li>Время <b>10</b>% &amp; расход &bogus; &constructor; &#x1f9d9;
        <div><ol><li>Дочернее изменение.</li></ol></div>
      </li></ul>
    </section>`)
  assert.deepEqual(result.sections[0].lines, [
    'Время 10% & расход &bogus; &constructor; 🧙', 'Дочернее изменение.',
  ])
  assert.equal(result.sections[0].icon, SITE + '/icon/classicon_mage.jpg')
})

test('indexes only article markup and parses attributes without reading their values as keys', () => {
  const example = `<li title="change id=hidden omitted" id="${anchor}">
    <!-- explanatory markup --><div class="bt-build-id"></div>
    <div title='change class="other"' class="bt-build-body">
      <script>const misleadingEnd = "</li>"</script>
      <style>p::before { content: '</li>'; }</style>
      <p>Правка.</p>
    </div></li>`
  const hidden = `<li id="hidden"><div class="bt-build-id"></div></li>`
  const html = `<!-- ${hidden} --><script>const text = '${hidden}'</script>
    <template><template>${hidden}</template>${hidden}</template><ol>${example}</ol>`
  const indexed = articleIndex(html)
  assert.deepEqual([...indexed.keys()], [anchor])
  assert.equal(extractArticle(html, indexed.get(anchor)), example)
  assert.deepEqual(readArticle(example).sections[0].lines, ['Правка.'])
})

test('raw-text regions stay inert when HTML ends before their closing tag', () => {
  const makeCard = id => `<li id="${id}"><div class="bt-build-id"></div>
    <div class="bt-build-body"><p>Правка.</p></div></li>`
  const valid = makeCard(anchor)
  const hidden = makeCard('hidden')
  for (const opening of ['<script>', '<style>', '<!--']) {
    const offsets = articleIndex(valid + opening + hidden)
    assert.deepEqual([...offsets.keys()], [anchor])
  }
  assert.deepEqual([...articleIndex(`<script-widgets>${valid}</script-widgets>`).keys()], [anchor])
})

test('HTML title or textarea text cannot fabricate visible patch metadata', () => {
  const makeCard = id => `<li id="${id}"><div class="bt-build-id"></div>
    <div class="bt-build-body"><p>Правка.</p></div></li>`
  const valid = makeCard(anchor)
  const hidden = makeCard('hidden')
  const page = `<title>${hidden}</title><textarea>${hidden}</textarea><svg><title /></svg>${valid}`
  const index = articleIndex(page)
  assert.deepEqual([...index.keys()], [anchor])
  assert.equal(extractArticle(page, index.get(anchor)), valid)
  assert.throws(() => article('<p>Изменили талант</p><textarea>Важное примечание</textarea>'),
    /Patch contains unsupported text input/)
})

test('an unfinished unquoted tag cannot hide the following valid patch', () => {
  const patch = `<li id="${anchor}" title="quoted < value"><div class="bt-build-id"></div>
    <div class="bt-build-body"><p>Правка.</p></div></li>`
  const html = '<div data-unfinished ' + patch
  const offsets = articleIndex(html)
  assert.deepEqual([...offsets.keys()], [anchor])
  assert.equal(extractArticle(html, offsets.get(anchor)), patch)
})

test('preserves direct changes and provenance of unwrapped client notes', () => {
  const report = article(`Первая правка. <section data-topic="general"><h3>Раздел</h3>
    Вторая правка. <p>Третья правка.</p></section>
    <div class="bt-notes"><p>Примечание клиента.</p>Четвёртая правка.</div>`)
  assert.deepEqual(report.sections.map(section => section.lines), [
    ['Первая правка.', 'Данные игры · Примечание клиента.', 'Данные игры · Четвёртая правка.'],
    ['Вторая правка.', 'Третья правка.'],
  ])
})

test('applies heading-only wrappers to following rows but keeps complete nested specs scoped', () => {
  const { sections } = article(`<section data-class="mage"><h3>Маг</h3>
    <div><h4>Огонь</h4></div>
    <ul><li>Урон +5%.</li></ul>
    <div><h4>Лёд</h4><ul><li>Урон +2%.</li></ul></div>
    <ul><li>Радиус +1 м.</li></ul>
    <div><div><h4>Тайная магия</h4></div></div>
    <ul><li>Время −1 с.</li></ul>
  </section>`)
  assert.deepEqual(sections[0].lines, [
    'Огонь: Урон +5%.', 'Лёд: Урон +2%.', 'Огонь: Радиус +1 м.', 'Тайная магия: Время −1 с.',
  ])
})

test('reads full class notes beside a linked class overview without copying the overview', () => {
  const preview = `<figure class="pn-cc-thumb">
    <a href="/patch-notes/class-changes/${anchor}"><span class="pn-cc-zoom" aria-hidden="true">
      <div class="pn-cc"><section class="pn-cc-class"><h3>Маг</h3>
        <ul><li>Сводка · 20% → 25%</li></ul></section></div></span></a>
    <figcaption><a href="/patch-notes/class-changes/${anchor}">Изменения классов с первого взгляда</a></figcaption>
  </figure>`
  const notes = `<p>Все изменения уже в игре.</p><section data-class="mage"><h3>Маг</h3>
    <ul><li>Урон увеличен с 20% до 25%.</li></ul></section>`
  const report = article(`<div>${preview}${notes}</div>`)
  assert.deepEqual(report.sections.map(({ title, lines }) => [title, lines]), [
    ['Обновление', ['Все изменения уже в игре.']],
    ['Маг', ['Урон увеличен с 20% до 25%.']],
  ])
  assert.throws(() => article(`${preview}<p>Обновление.</p>`), /missing its full class notes/)
  assert.throws(() => article(`${preview.replaceAll('/patch-notes/class-changes/', '/other/')} ${notes}`),
    /unsupported content/)
})

test('fails on unrecognized patch content mixed with otherwise valid changes', () => {
  assert.throws(() => article(`
    <section data-topic="items"><h3>Предметы</h3><ul><li>Одна правка.</li></ul>
      <table><tr><td>Новая форма данных.</td></tr></table>
    </section>`), /unsupported content/)
  assert.throws(() => article('<p>Изменения. <b>Текст</p>'), /Unbalanced/)
  assert.throws(() => article('<p>Основная правка.</p><div class="bt-build-body"><p>Вторая правка.</p></div>'),
    /multiple candidate bodies/)
  assert.throws(() => articleIndex(`
    <li id="${anchor}"><div class="bt-build-id"></div></li>
    <li id="${anchor}"><div class="bt-build-id"></div></li>`), /duplicate/)
})

test('ignores the known class infographic and retains the actual patch changes', () => {
  const url = '/patch-notes/class-changes/hotfix-2026-12-04'
  const thumbnail = `<figure class="pn-cc-thumb"><a href="${url}" aria-label="Изменения классов с первого взгляда">
    <span class="pn-cc-zoom" aria-hidden="true"><div class="pn-cc">
      <section class="pn-cc-class"><h3>Паладин</h3><ul><li>Сводка с процентами.</li></ul></section>
    </div></span></a><figcaption><a href="${url}">Изменения классов с первого взгляда</a></figcaption></figure>`
  const actualChanges = `<section data-class="paladin"><h3>Паладин</h3>
    <ul><li>Поглощение выросло с 50% до 100%.</li></ul></section>`
  const result = article(`<div class="pn-points">${thumbnail}${actualChanges}</div>`)
  assert.deepEqual(result.sections.map(section => section.lines), [['Поглощение выросло с 50% до 100%.']])
  assert.throws(() => article(`<div class="pn-points">${thumbnail.replace('</figcaption>', ' Уникальная правка.</figcaption>')}${actualChanges}</div>`),
    /unsupported content/)
  assert.throws(() => article(`<div class="pn-points"><figure><p>Уникальная правка.</p></figure>${actualChanges}</div>`),
    /unsupported content/)
})

test('marks a direct official source only when linked from its explicit preamble', () => {
  const official = 'https://us.forums.blizzard.com/en/wow/t/2403040/22'
  const reference = 'https://us.forums.blizzard.com/en/wow/t/2403040/21'
  const topic = 'https://us.forums.blizzard.com/en/wow/t/2403040'
  const raw = `<p>Что говорит <a href="${official}">список изменений Blizzard</a>:</p>
    <p>Прежний <a href="${reference}">хотфикс</a> и <a href="${topic}">ветка форума</a>.</p>
    <section data-class="priest"><h3>Жрец</h3><ul>
      <li>В заметках 25%. В игровых данных 35%.</li></ul></section>`
  const parsed = article(raw)
  assert.deepEqual(parsed.official, [official, reference, topic])
  assert.deepEqual(parsed.officialCoverage, [official])
  const [message] = formatPatch(entry, parsed, 6500)
  assert.match(message.embeds[0].title, /Хотфикс Blizzard 1 декабря$/)
  assert.match(message.embeds[0].description, /\[ForeverChanges\].+\[Blizzard\]/)
  assert.match(message.embeds.map(card => card.description).join('\n'), /В заметках 25%\. В игровых данных 35%\./)
  const asReference = article(raw.replace('Что говорит ', 'См. также '))
  assert.deepEqual(asReference.officialCoverage, [])
  assert.equal(asReference.provenance, undefined)
  assert.equal(formatPatch(entry, asReference)[0].embeds[0].title, 'WoW Forever · Хотфикс 1 декабря')
  assert.deepEqual(article(raw.replace(official, topic)).officialCoverage, [])
})

test('distinguishes a game-data snapshot, client build and directly published Blizzard hotfix', () => {
  const snapshot = article(`<p>Хотфиксы к клиенту от 9 декабря, в копии хотфиксов игровых миров, которую Raidbots сделал к 00:53 UTC 10 декабря.</p>`)
  assert.equal(formatPatch(entry, snapshot)[0].embeds[0].title, 'WoW Forever · Изменения из игровых данных 1 декабря')
  const build = { ...entry, title: 'Сборка 1.60.1.71346, 9 декабря 2026 г.' }
  assert.equal(formatPatch(build, snapshot)[0].embeds[0].title, 'WoW Forever · Сборка 1.60.1.71346 9 декабря')
  const link = 'https://us.forums.blizzard.com/en/wow/t/2403040/23'
  const [message] = formatPatch({ ...entry, link, title: 'Хотфикс Blizzard 10 декабря' }, {
    sections: snapshot.sections,
    official: [link],
    officialCoverage: [link],
    provenance: 'official',
  })
  assert.equal(message.embeds[0].title, 'WoW Forever · Хотфикс Blizzard 10 декабря')
  assert.equal((message.embeds[0].description.match(/\[Blizzard\]/g) ?? []).length, 1)
  assert.doesNotMatch(message.embeds[0].description, /ForeverChanges/)
})

test('numbers every part and reserves space for the first header and its sources', () => {
  const official = 'https://us.forums.blizzard.com/en/wow/t/2403040/23'
  const sections = [
    { key: 'general', title: 'Обновление', lines: ['Патч уже вышел.'] },
    ...Array.from({ length: 14 }, (_, index) => ({
      key: 'priest', title: `Класс ${index + 1}`, icon: SITE + '/icon/classicon_priest.jpg',
      lines: [`Изменение ${index + 1}: ${'я'.repeat(1400)}`],
    })),
  ]
  for (const limit of [Infinity, 6500]) {
    const pages = formatPatch(entry, { sections, official: [official] }, limit)
    assert.ok(pages.length > 1)
    assert.match(pages[0].embeds[0].description, /Патч уже вышел\./)
    assert.match(pages[0].embeds[0].description, /\[ForeverChanges\].+\[Blizzard\]/)
    pages.forEach(({ embeds, ...metadata }, index) => {
      assert.equal(embeds[0].title, `WoW Forever · Хотфикс 1 декабря · ${index + 1}/${pages.length}`)
      assert.ok(embeds.length <= 10)
      assert.ok(embeds.reduce((sum, embed) => sum + (embed.title?.length ?? 0) +
        (embed.description?.length ?? 0) + (embed.author?.name.length ?? 0), 0) <= 6000)
      assert.ok(Buffer.byteLength(JSON.stringify({ embeds, ...metadata })) <= limit)
    })
    assert.equal(pages.flatMap(page => page.embeds).filter(embed => embed.author).length, 14)
  }
})

test('leaves scope-limiting phrases unchanged and packs long source URLs intact', () => {
  const blizzard = 'https://us.forums.blizzard.com/en/wow/t/path(works)/' + 'a'.repeat(1550)
  const line = 'Противники в подземельях более низкого уровня не изменены.'
  const sections = [{ title: 'Подземелья', key: 'dungeons', lines: [line, 'Подробности. '.repeat(240)] }]
  const messages = formatPatch(entry, { sections, official: [blizzard] }, 6500)
  const descriptions = messages.flatMap(message => message.embeds).map(embed => embed.description)
  assert.ok(descriptions.some(description => description?.includes(line)))
  assert.ok(descriptions.includes(`[Blizzard](${blizzard.replace('(works)', '%28works%29')})`))
  const combined = descriptions.join('\n')
  assert.ok(combined.indexOf('[ForeverChanges]') < combined.indexOf('[Blizzard]'))
})

test('bounds links after Markdown-escaping and keeps the primary source and patch text', () => {
  const expanded = 'https://us.forums.blizzard.com/en/wow/' + '('.repeat(1900)
  const report = article(`<p>Важное изменение. <a href="${expanded}">Ссылка</a></p>`)
  assert.deepEqual(report.official, [])
  const transport = formatPatch(entry, { ...report, official: [expanded] }, 6500)
  const descriptions = transport.flatMap(message => message.embeds).map(embed => embed.description).join('\n')
  assert.match(descriptions, /Важное изменение/)
  assert.match(descriptions, /ForeverChanges/)
  assert.doesNotMatch(descriptions, /Blizzard/)
  assert.ok(transport.every(payload => Buffer.byteLength(JSON.stringify(payload)) <= 6500))
})

test('caps title and author safely, keeping divided markup and payloads valid', () => {
  const pages = formatPatch({ ...entry, title: '⚔️*'.repeat(150) }, {
    sections: [{ title: '🧙'.repeat(200), key: 'constructor', icon: SITE + '/icon/classicon_mage.jpg',
      lines: [`${'x'.repeat(1547)}*🧙${'я'.repeat(3800)}`] }],
    official: [],
  }, 6500)
  assert.ok(pages.length > 1)
  for (const payload of pages) {
    assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= 6500)
    assert.ok(payload.embeds.length <= 10)
    for (const card of payload.embeds) {
      assert.ok((card.title?.length ?? 0) <= 256)
      assert.ok((card.author?.name.length ?? 0) <= 256)
      assert.ok((card.description?.length ?? 0) <= 4096)
      assert.ok(card.description?.isWellFormed() ?? true)
      assert.ok(card.author?.name.isWellFormed() ?? true)
      assert.ok(card.title?.isWellFormed() ?? true)
      assert.equal(typeof card.color, 'number')
    }
  }
  const firstClassCard = pages[0].embeds.find(card => card.author)
  assert.doesNotMatch(firstClassCard.description, /\\$/)
})

test('removes invisible controls before compact delivery and preserves whitespace and Unicode symbols', () => {
  const control = '\u0001'
  const report = article(`<section data-class="mage"><h3>Маг</h3><ul>
    <li>Расход${'&#1;'.repeat(1600)}&#9;меньше&#133;на 5% 🧙.</li>
  </ul></section>`)
  assert.deepEqual(report.sections[0].lines, ['Расход меньше на 5% 🧙.'])
  // Already-saved snapshots from an earlier version may still contain controls.
  report.sections[0].lines.push('Время ' + control.repeat(1600) + 'меньше.')
  const payloads = formatPatch(entry, report, 6500)
  const descriptions = payloads.flatMap(payload => payload.embeds).map(card => card.description).join('\n')
  assert.match(descriptions, /Время меньше\./)
  assert.ok(!descriptions.includes(control))
  assert.ok(payloads.every(payload => Buffer.byteLength(JSON.stringify(payload)) <= 6500))
})

test('Russian punctuation, narrow spaces, and typographical signs render as text in class notes', () => {
  const parsed = article('<section data-class="mage"><h3>Маг</h3><ul><li>&laquo;Огонь&raquo; &mdash; &minus;15&thinsp;%, 1&ndash;2&nbsp;сек. &times; 3&hellip;</li></ul></section>')
  assert.equal(parsed.sections[0].lines[0], '«Огонь» — −15%, 1–2 сек. × 3…')
})

test('lead with the change, distinguishing discovery from rollout without replaying capture details', () => {
  const preamble = 'Хотфикс к клиенту от 9 декабря, впервые замеченный в копии хотфиксов игровых миров, которую Raidbots сделал в 17:37 UTC 11 декабря.'
  const patch = article('<p>' + preamble + ' Blizzard не публиковала к нему заметок. Усилены щиты.</p>')
  const text = formatPatch(entry, patch)[0].embeds[0].description
  assert.match(text, /Усилены щиты\.\n\nЗамечено 11 декабря\. Заметок Blizzard нет\./u)
  assert.doesNotMatch(text, /Raidbots|клиент|снимок|UTC|9 декабря/iu)
  const dated = formatPatch({ ...entry, title: 'Хотфикс, 11 декабря 2026 г.' }, patch)[0].embeds[0]
  assert.match(dated.description, /Усилены щиты\.\n\nЗаметок Blizzard нет\./u)
  assert.doesNotMatch(dated.description, /Замечено|Raidbots|Снимок|UTC/u)
  const other = article('<p>' + preamble + ' Другой контекст.</p>')
  assert.ok(formatPatch(entry, other)[0].embeds[0].description.includes(preamble + ' Другой контекст.'))
})

test('a spell card uses the exact linked ability, one direction mark and the original unchanged rank', () => {
  const icon = '<:wow_aaaaaaaaaaaaaaaaaaaaaaaa:223456789012345678>'
  const parsed = article(`<p>Хотфикс к клиенту от 9 декабря, впервые замеченный в копии хотфиксов игровых миров, которую Raidbots сделал в 17:37 UTC 11 декабря.</p>
    <details data-class="priest"><summary>Жрец</summary><h4>Послушание</h4><ul><li>
      <a class="pn-live-spell" href="/ru/spellbook/priest#s=priest-power-word-shield" data-spell="priest-power-word-shield"><img src="/icon/spell_holy_powerwordshield.jpg">Слово силы: Щит</a>: Поглощает больше урона на рангах 1–9: 62 ед. вместо 48 на 1-м ранге и 822 вместо 769 на 9-м. 10-й ранг по-прежнему поглощает 928 ед.
    </li></ul></details>`)
  for (const emojis of [new Map([['spell_holy_powerwordshield', icon]]), new Map()]) {
    const [header, priest] = formatPatch(entry, parsed, Infinity, true, emojis)[0].embeds
    assert.match(header.description, /По данным игры/u)
    const name = emojis.size ? icon + '\u00a0Слово силы: Щит' : 'Слово силы: Щит'
    assert.equal(priest.description, [
      '🟢 **' + name + '** · Послушание', 'Поглощение урона',
      'Ранг 1 — 48 → **62** (+29,17%)', 'Ранг 9 — 769 → **822** (+6,89%)',
      'Ранг 10 — 928 без изменений', 'Нет сравнения для рангов 2–8.',
    ].join('\n'))
  }
})

test('a singular client snapshot keeps the status and individual rank changes inside Discord limits', () => {
  const snapshot = article(`<p>Хотфикс к клиенту от 9 декабря, впервые замеченный в копии хотфиксов игровых миров, которую Raidbots сделал в 17:37 UTC 11 декабря.</p>
    <section data-class="mage"><h3>Маг</h3><ul><li>Ледяная преграда: Поглощает больше урона на рангах 1–3: 591 ед. вместо 493 на 1-м ранге и 838 вместо 762 на 3-м. 4-й ранг без изменений.</li></ul></section>`)
  assert.equal(snapshot.provenance, 'game-data')
  const mage = snapshot.sections.find(s => s.key === 'mage')
  mage.lines = Array(30).fill(mage.lines[0])
  for (const limit of [Infinity, 6500]) {
    const payloads = formatPatch(entry, snapshot, limit, true)
    assert.match(payloads[0].embeds[0].description, /^⚪ По данным игры/u)
    for (const payload of payloads) {
      assert.ok(payload.embeds.length <= 10)
      assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= limit)
      assert.ok(payload.embeds.every(e => (e.description?.length ?? 0) <= 4096))
    }
    const text = payloads.flatMap(p => p.embeds.map(e => e.description)).join('\n')
    assert.equal(text.split('🟢 Ранг 1 — 493 → **591** ед. (+19,88%)').length - 1, 30)
    assert.equal(text.split('4-й ранг без изменений.').length - 1, 30)
    assert.doesNotMatch(text, /Ранг 2/u)
  }
})

test('older cache leads keep a different observation date and all rollout conditions', () => {
  for (const time of ['в 03:29 UTC', 'между 20:47 и 20:54 UTC']) {
    const lead = 'Хотфиксы к клиенту от 20 ноября, впервые замеченные 22 ноября ' + time +
      ' в кэшах, которые присылают игровые миры. Blizzard не публиковала к ним заметок.'
    const patch = article('<p>' + lead + ' После перезапуска серверов изменится стоимость.</p>')
    const text = formatPatch({ ...entry, title: 'Хотфикс, 21 ноября 2026 г.' }, patch)[0].embeds[0].description
    assert.match(text, /После перезапуска серверов изменится стоимость\.\n\nЗамечено 22 ноября\. Заметок Blizzard нет\./u)
    assert.doesNotMatch(text, /в кэшах|UTC/u)
  }
})

test('localized technical build preserves comparison date, build and scope; extra caveats prevent substitution', () => {
  const fact = "A technical build: its game data is the same as the 2026-11-02 build's (1.60.1.70753). Talents, spells and items did not change."
  const text = tail => formatPatch(entry, article('<p>' + fact + tail + '</p>'))[0].embeds[0].description
  assert.match(text(''), /Техническая сборка.*1\.60\.1\.70753.*02\.11\.2026.*Таланты, заклинания и предметы не изменились\./u)
  assert.ok(text(' Only on PTR.').includes('Only on PTR.'))
})

test('shortens only a known complete shield summary, retaining revised facts and conditions', () => {
  const snapshot = 'Хотфикс к клиенту от 9 декабря, впервые замеченный в копии хотфиксов игровых миров, которую Raidbots сделал в 17:37 UTC 11 декабря. Blizzard не публиковала к нему заметок.'
  const body = 'Слово силы: Щит, Щит маны, Защита от огня, Защита от магии льда, Ледяная преграда и Похищение жизни стали сильнее на низших рангах. Высший ранг каждого заклинания не изменился.'
  const text = tail => formatPatch(entry, article('<p>' + snapshot + ' ' + body + tail + '</p>'))[0].embeds[0].description
  assert.match(text(''), /Усилили пять щитов и «Похищение жизни» на младших рангах\. Максимальные ранги не изменились\./u)
  assert.doesNotMatch(text(''), /\*\*Обновление\*\*/u)
  assert.ok(text(' Только на PTR.').includes(body + ' Только на PTR.'))
})

test('talent change tags cannot run into the name of the ability or the next word', () => {
  const block = article('<details data-class="mage"><summary>Маг</summary><ul>' +
    '<li><a>Сила мысли</a><small class="note pn-shape">перемещено</small>: Ряд 2.</li>' +
    '<li>Frost<small class="pn-shape">новый талант</small>: Бонус.</li>' +
    '<li>Щит<small class="pn-shape">убрано</small>: Больше не изучается.</li>' +
    '<li>Длительность 2<small>0</small> сек.</li></ul></details>')
  assert.deepEqual(block.sections[0].lines, [
    'Данные игры · Сила мысли (перемещено): Ряд 2.',
    'Данные игры · Frost (новый талант): Бонус.',
    'Данные игры · Щит (убрано): Больше не изучается.',
    'Данные игры · Длительность 20 сек.',
  ])
})

test('keep build details, avoiding redundant item cards and repeated technical prose', () => {
  const text = 'Клиент от 1 декабря, прочитанный из его файлов: Blizzard не публиковала к нему заметок. Он записывает в сам клиент серверные хотфиксы от 17 ноября, и ни один талант, классовое заклинание, расовая способность или предмет не изменились.'
  const input = tail => article('<p>' + text + ' Условие осталось.</p><details data-class="items"><summary>Предметы</summary><p>Ни один предмет не изменился.' + tail + '</p></details>')
  const build = { ...entry, title: 'Сборка 1.60.1.71037, 1 декабря 2026 г.' }
  const [first] = formatPatch(build, input(''))
  assert.match(first.embeds[0].description, /серверные хотфиксы от 17 ноября/u)
  assert.match(first.embeds[0].description, /Условие осталось/u)
  assert.doesNotMatch(first.embeds[0].description, /прочитанный|Ни один предмет|Срок не указан/u)
  assert.match(formatPatch(build, input(' Важная деталь.'))[0].embeds.map(e => e.description).join('\n'), /Важная деталь/u)
})

test('a technical reissue cannot grow extra Discord messages from an unrelated item index', () => {
  for (const [day, build, suffix] of [[5, '71309', 'изменились'], [9, '71346', 'отличается от хотфиксов, которые уже есть на сайте']]) {
    const text = 'Клиент от ' + day + ' декабря, прочитанный из его файлов: Blizzard не публиковала к нему заметок. Он записывает в сам клиент серверные хотфиксы, и ни один талант, классовое заклинание, расовая способность или предмет не ' + suffix + '.'
    const story = article('<p>' + text + '</p><details data-class="items"><summary>Предметы</summary>' +
      '<p>Ни один предмет не изменился.</p><section><h4>Новые предметы</h4><ul><li>Посох</li></ul></section>' +
      '<section><h4>Измененное оружие и доспехи</h4><ul>' + '<li>Наплечники</li>'.repeat(44) + '</ul></section>' +
      '<section><h4>Измененные расходуемые и прочие предметы</h4><ul>' + '<li>Камень здоровья</li>'.repeat(133) + '</ul></section>' +
      '<p>Ещё у 7 предметов изменилась только цена продажи.</p></details>')
    const original = structuredClone(story)
    for (const limit of [Infinity, 6500]) {
      const cards = formatPatch({ ...entry, title: 'Сборка 1.60.1.' + build + ', ' + day + ' декабря 2026 г.' }, story, limit, true)
      assert.equal(cards.length, 1)
      assert.equal(cards[0].embeds.length, 1)
      assert.match(cards[0].embeds[0].description, /серверные хотфиксы.*Новых правок/u)
      assert.ok(cards[0].embeds[0].description.includes(entry.link))
      assert.doesNotMatch(JSON.stringify(cards), /Камень здоровья|Посох|Наплечники|цена продажи/u)
    }
    assert.deepEqual(story, original)
  }
})

test('large genuine item lists are counted without hiding actual patch mechanics', () => {
  const story = article('<details data-class="items"><summary>Предметы</summary>' +
    '<p>Эликсир действует 60 минут.</p><section><h4>Измененное оружие и доспехи</h4><ul>' +
    '<li>Наплечники</li>'.repeat(44) + '<li>Бонус к силе увеличен с 10 до 15</li></ul></section><p>Ещё у 7 предметов изменилась только цена продажи.</p></details>')
  const text = JSON.stringify(formatPatch(entry, story))
  assert.match(text, /оружие и доспехи — 44/u)
  assert.ok(text.includes('Бонус к силе увеличен 10 → **15** (+50%)'))
  assert.match(text, /Эликсир действует 60 минут/u)
  assert.match(text, /цена продажи/u)
  assert.doesNotMatch(text, /Наплечники/u)
})

test('retain the exact qualifying detail in a one-change cache announcement', () => {
  const source = 'Хотфиксы к клиенту от 17 ноября, впервые замеченные 18 ноября между 20:47 и 20:54 UTC в кэшах, которые присылают игровые миры. Blizzard не публиковала к ним заметок. '
  const story = 'Предмет выпадает каждому участнику группы'
  const note = '<section data-topic="quests"><h3>Задания</h3><ul><li>' + story + ', у которого есть задание.</li></ul></section>'
  const one = article('<p>' + source + story + '.</p>' + note)
  const before = structuredClone(one)
  const [message] = formatPatch(entry, one)
  assert.match(message.embeds[0].description, /каждому участнику группы, у которого есть задание/u)
  assert.equal(message.embeds.map(e => e.description).join('\n').split(story).length, 2)
  assert.deepEqual(one, before)
})

test('show provenance once per homogeneous class card and preserve mixed source attribution', () => {
  const card = lines => formatPatch(entry, { official: [], sections: [
    { key: 'mage', title: 'Маг', icon: SITE + '/icon/classicon_mage.jpg', lines },
  ] })[0].embeds[1]
  const data = ['Данные игры · Магия.', 'Данные игры · Огонь.']
  const all = card(data)
  assert.match(all.author.name, /Маг · Данные игры/u)
  assert.doesNotMatch(all.description, /Данные игры/u)
  const mixed = card([...data, 'Уточнение Blizzard.'])
  assert.equal(mixed.author.name, 'Маг')
  assert.match(mixed.description, /Данные игры · Магия/u)
})

test('archive labels, server dates and external calls to action stay separate from the facts', () => {
  const report = article('<p>Все эти изменения уже в игре. Опробуй их в наших калькуляторах талантов: Друид, Охотник и Шаман.</p>' +
    '<details data-class="mage"><summary>Маг</summary><ul><li>Урон повышен.<small class="pn-found">Этого нет в заметках Blizzard, найдено в игре.</small></li></ul></details>')
  const [message] = formatPatch(entry, report)
  assert.doesNotMatch(message.embeds[0].description, /калькуляторах|Все эти изменения/u)
  assert.match(message.embeds[0].description, /Уже в игре/u)
  assert.match(message.embeds[1].description, /повышен\. Этого нет/u)
  const date = { ...entry, title: 'Объявлено на 10 ноября, 6 ноября 2026 г.' }
  assert.match(formatPatch(date, report)[0].embeds[0].title, /Анонс от 6 ноября · изменения на 10 ноября/u)
})

test('keep long appended data lists distinct from the original notes without repeating a label per item', () => {
  const section = {key:'items', title:'Предметы', lines:['Официальное описание.',
    ...Array.from({ length: 15 }, (_, i) => 'Данные игры · Предмет ' + (i + 1) + '.')] }
  const text = formatPatch(entry, { official: [], sections: [section] })[0].embeds.map(e => e.description).join('\n')
  assert.match(text, /Предметы\*\*\n• Официальное описание\.\n\n\*\*Предметы · Данные игры\*\*\n• Предмет 1\./u)
  assert.equal(text.match(/Данные игры/gu).length, 1)
  assert.match(text, /Предмет 15\./u)
})

test('distinguish a recipe table placeholder from actual item rows', () => {
  const body = '<details class="pn-recipes"><summary><h3>Рецепты с новыми реагентами (191)</h3></summary>' +
    '<p class="pn-recipes-note">Все рецепты, у которых изменились реагенты, по данным игры: каждый реагент с количеством, а где оно изменилось, было → стало.</p>'
  const text = detail => formatPatch(entry, article(body + detail + '</details>'))[0].embeds.map(e => e.description).join('\n')
  assert.match(text(''), /191.+\n.*ForeverChanges/u)
  assert.doesNotMatch(text(''), /каждый реагент с количеством/u)
  assert.match(text('<p>На зелье нужно 2 травы.</p>'), /На зелье нужно 2 травы/u)
})
