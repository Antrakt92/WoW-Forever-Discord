const classes = [
  ['warrior', 'Воин'], ['paladin', 'Паладин'], ['hunter', 'Охотник'],
  ['rogue', 'Разбойник'], ['priest', 'Жрец'], ['shaman', 'Шаман'],
  ['mage', 'Маг'], ['warlock', 'Чернокнижник'], ['druid', 'Друид'],
]
export const classLabels = new Map(classes)
const names = new Map(classes.flatMap(([value, name]) => [[name.toLowerCase(), value], [value, value]]))
const command = (name, description, options = []) => ({ type: 1, name, description, options })

// Register individually in the target guild. Never bulk-replace unrelated commands.
export const commands = [
  command('новости', 'Последние новости WoW Forever на русском'),
  command('патч', 'Последний патч и ссылка на публикацию'),
  command('баланс', 'Что изменилось у вашего класса', [{
    type: 3, name: 'класс', description: 'Выберите класс', required: true,
    choices: classes.map(([value, name]) => ({ name, value })),
  }]),
  command('баффы', 'Какие способности усилили'),
  command('нерфы', 'Какие способности ослабили'),
  command('подписки', 'Получать изменения классов в личку. Новый список заменит старый', [{
    type: 3, name: 'классы', description: 'Классы через запятую, например маг, воин. Чтобы отключить личные сообщения, введите выкл',
    required: true, min_length: 1, max_length: 150,
  }]),
  { ...command('статус', 'Состояние рассылок для офицеров'), default_member_permissions: '0' },
]

export function parseCommand(data) {
  const definition = commands.find(entry => entry.name === data?.name)
  if (!definition || data.type !== 1) return
  const options = data.options === undefined ? [] : data.options
  if (!Array.isArray(options) || options.length !== definition.options.length) return
  const [option] = options
  if (!options.length) return { command: definition.name, classes: [] }
  const [schema] = definition.options
  if (option?.name !== schema.name || option.type !== schema.type || typeof option.value !== 'string') return
  const value = option.value
  if (definition.name === 'баланс') {
    if (!schema.choices.some(choice => choice.value === value)) return
    return { command: definition.name, classes: [value] }
  }
  if (value.length > schema.max_length) return
  const input = value.trim().toLowerCase()
  if (['выкл', 'отписаться', 'off'].includes(input)) return { command: definition.name, classes: [] }
  const selected = input.split(/[,;\s]+/u).map(part => names.get(part))
  if (selected.includes(undefined)) return
  return { command: definition.name, classes: [...new Set(selected)] }
}
