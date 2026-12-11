# Host the feeds for your guild

[Русский](SETUP.ru.md) · [Overview](../README.md)

This project posts **Russian** summaries and patch notes. Run `node --test` using Node.js 24 from the repository root for offline checks. The optional `node scripts/check-sources.mjs` reads public feeds and spellbooks without contacting Discord or Workers AI.

For deployment, prepare a Discord application, access to manage your guild and channels, Cloudflare Workers with Durable Objects and Workers AI, and an authenticated Wrangler CLI. Check your account limits before scheduling jobs.

## 1. Prepare Discord

Create two text channels for news and patches and a private channel for staff alerts. Let members read the feeds. You can make them read-only for ordinary members.

Create one incoming webhook per channel. Treat webhook URLs as secrets. Install the bot in your guild. If guild protection rejects new apps, have the owner install it. Grant **View Channel**, **Send Messages**, **Embed Links** and **Read Message History** in the two feed channels. The bot does not need Administrator.

## 2. Configure a deployment copy

1. Copy the complete `scripts` tree to the ignored `local/scripts` directory. Keep all sibling modules together, including command definitions. Refresh this copy when updating the project.
2. In both `forever-patch-feed` and `forever-news-feed`, copy `wrangler.example.toml` to `wrangler.toml`. Pick unique service names. Leave `crons = []` during setup. Keep the patch Worker private. To serve a public RSS feed, configure an HTTPS address for the news Worker and use `/rss.xml`.
3. Replace all placeholder IDs in the deployment copy.

| File or service | Settings |
| --- | --- |
| `forever-spell-icons/publisher.mjs` | Set `guild`, `application`, `newsChannel` and `patchChannel` to match the server, bot and channels below. |
| Patches | Set `DISCORD_GUILD_ID`, `DISCORD_BOT_ID`, `DISCORD_CHANNEL_ID` for patches and `DISCORD_NEWS_CHANNEL_ID` for news. Use the same guild in `DISCORD_ALERT_GUILD_ID` and the private staff channel in `DISCORD_ALERT_CHANNEL_ID`. |
| News | Set `DISCORD_CHANNEL_ID` to the news channel. Point the `NEWS_PUBLISHER` service binding at the private patch Worker. |
| Both | Set `PUBLISH_SINCE` in UTC. Set `DISCORD_PUBLISH_SINCE` for news. Check `BLIZZARD_PUBLISH_SINCE`, `BLIZZARD_STANDALONE_SINCE` and `PATCH_EDITORIAL_SINCE` for patches. Replace the sample dates before enabling schedules to avoid importing an archive. |

For webhook delivery, keep `DISCORD_BOT_FROM = ""` and set `PATCH_SPELL_ICONS_SINCE = ""`. Before enabling fallback webhook emojis, replace the three example entries in `spellEmojis` in `forever-patch-feed/format.mjs`. The bot uses its own application emoji inventory.

## 3. Store secrets and start the feeds

Use Cloudflare secrets through Wrangler's hidden prompt or the dashboard. Keep values out of source, TOML files and command arguments.

| Worker | Secrets |
| --- | --- |
| Private patch service | `DISCORD_WEBHOOK` for patches, `DISCORD_ALERT_WEBHOOK` for staff, `DISCORD_BOT_TOKEN` |
| News | `DISCORD_NEWS_WEBHOOK` |
| Interactions | None. The signature verification key is public. |

Run `wrangler deploy --dry-run --env=` in each service directory. Configure secrets for the selected service name and deploy with `wrangler deploy --env=`. Deploy patches first, then news. Double-check destinations and cutoffs. Use isolated state, webhooks and environments for tests. Do not repoint an existing delivery queue at another channel.

Stop any previous publishers for the same feeds. Under `[triggers]`, set `crons = ["*/15 * * * *"]` for patches and `crons = ["*/5 * * * *"]` for news. Redeploy. Check scheduled runs in Observability and verify the first real post and the next cycle for duplicates.

For bot delivery, verify the bot identity and access in both channels before setting the UTC `DISCORD_BOT_FROM` cutover in the private Worker. Redeploy it. Keep the old webhooks for updates and reconciliation of existing posts.

## 4. Optional commands and subscriptions

Set `GUILD_CATALOG = "true"` on both services. The catalog uses confirmed posts. In `forever-interactions`, copy the example TOML as above. Point `PUBLISHER` at the private patch Worker. Configure the same `DISCORD_BOT_ID`, `DISCORD_GUILD_ID` and `DISCORD_ALERT_CHANNEL_ID`. Set `DISCORD_PUBLIC_KEY` to the application's 64-character hex public key from Discord General Information. Set `DISCORD_CHANNEL_IDS` to the comma-separated news and patch channel IDs and `DISCORD_OFFICER_ROLE_IDS` to the allowed staff role IDs.

Expose only this command Worker at a dedicated HTTPS address. Deploy it and set the Discord Interactions Endpoint URL to its `/interactions` path. Confirm the signed PING succeeds. If the application already handles other interactions, integrate the handlers before replacing its endpoint.

Register each object exported by [commands.mjs](../scripts/forever-interactions/commands.mjs) individually via [Discord's guild commands API](https://docs.discord.com/developers/interactions/application-commands). Use a trusted administrative process and the app's bot authorization. Inspect existing commands first to avoid replacing names you already use. Grant the staff role access to `/статус` under Server Settings → Integrations. The handler also requires the staff channel and an officer role.

| Command | Result |
| --- | --- |
| `/новости` or `/патч` | Recent news or the latest patch |
| `/баланс` | Recent patches for one class |
| `/баффы` or `/нерфы` | Patches with identified buffs or nerfs |
| `/подписки классы:mage, hunter` | Replace your class selection and opt into direct messages |
| `/подписки классы:off` | Stop direct messages |
| `/статус` | Staff-only check of feed timestamps |

Direct messages default to off. To enable them, set `DISCORD_DMS_ENABLED = "true"` on the patch Worker. Members must opt in and permit DMs. The service stores user IDs, selections, timestamps and delivery state. Unsubscribing retains the last interaction ID under the user's key so replaying an old request cannot restore the subscription.

For a one-time read-only check, set `DISCORD_BOT_PROBE` on the private service to a fresh label (1–40 lowercase ASCII letters, digits or hyphens). Check the `Bot preflight` log. A 200 confirms channel visibility only. Verify posting separately. Subscriptions require an active `DISCORD_BOT_FROM`. After a successful check, alarms process up to two recipients at a time with a minimum ten-second delay between batches.

## 5. Troubleshooting

If Discord may have accepted a post, check the channel before retrying. Follow the [news delivery guide](../scripts/forever-news-feed/README.md) or [patch recovery guide in Russian](../scripts/forever-patch-feed/README.md). Pause a feed by restoring an empty cron list and redeploying that Worker. Preserve state and receipts.

To pause DMs as well, set `DISCORD_DMS_ENABLED = "false"` and redeploy the private service. Pending alarms can otherwise continue for up to 30 minutes after the last successful check.
