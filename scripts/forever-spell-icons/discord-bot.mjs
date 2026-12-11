const api = 'https://discord.com/api/v10'
const validId = /^\d{17,20}$/

export function discordBot(env, channelId) {
  if (!env.DISCORD_BOT_FROM) return undefined
  const from = Date.parse(env.DISCORD_BOT_FROM)
  const id = env.DISCORD_BOT_ID
  const remote = Boolean(env.NEWS_PUBLISHER)
  const token = env.DISCORD_BOT_TOKEN
  const guildId = env.DISCORD_GUILD_ID
  if (!Number.isFinite(from) || !validId.test(id ?? '') || !validId.test(guildId ?? '') ||
      !validId.test(channelId ?? '') || !remote && (typeof token !== 'string' || !token)) {
    throw new Error('Invalid Discord bot delivery configuration')
  }
  const channelUrl = `${api}/channels/${channelId}`
  return {
    id, from, guildId, channelId, channelUrl, identityUrl: api + '/users/@me',
    auth: remote ? undefined : { Authorization: 'Bot ' + token },
  }
}

export function messageAuthor(message) {
  return message?.webhook_id ?? (message?.author?.bot === true ? message.author.id : undefined)
}

export function publicationEndpoints(webhook, bot) {
  return bot ? {
    target: bot.channelUrl, send: bot.channelUrl + '/messages',
    message: id => bot.channelUrl + '/messages/' + id, headers: bot.auth,
  } : {
    target: webhook, send: webhook + '?wait=true',
    message: id => webhook + '/messages/' + id, headers: undefined,
  }
}

export function destinationVerified(metadata, expected) {
  return expected.bot
    ? metadata?.id === expected.channelId && metadata.guild_id === expected.bot.guildId && [0, 5].includes(metadata.type)
    : metadata?.id === expected.hookId && metadata.channel_id === expected.channelId &&
      (!expected.guildId || metadata.guild_id === expected.guildId)
}
