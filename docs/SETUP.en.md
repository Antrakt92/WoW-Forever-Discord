# Host the feeds for your guild

[Русский](SETUP.ru.md) · [Overview](../README.md)

This project posts **Russian** summaries and patch notes. With Node.js 24, run `node --test "scripts/forever-*/*.test.mjs"` from the repository root. This checks the source tree and skips any deployment copy under `local/`. The optional `node scripts/check-sources.mjs` reads public feeds and spellbooks without contacting Discord or Workers AI.

For deployment, prepare a Discord application, access to manage your guild and channels, Cloudflare Workers with Durable Objects and Workers AI, and an authenticated Wrangler CLI. Check your account limits before scheduling jobs.

## 1. Prepare Discord

Create two text channels for news and patches and a private channel for staff alerts. Let members read the feeds. You can make them read-only for ordinary members.

Create one incoming webhook per channel. Treat webhook URLs as secrets. Install the bot in your guild. If guild protection rejects new apps, have the owner install it. Grant **View Channel**, **Send Messages**, **Embed Links** and **Read Message History** in the two feed channels. The bot does not need Administrator.

## 2. Configure a deployment copy

1. Copy the complete `scripts` tree to the ignored `local/scripts` directory. Keep all sibling modules together, including command definitions. When updating, merge source changes into this copy and recheck your local IDs, emoji mappings and `wrangler.toml` files before deployment.
2. In both `forever-patch-feed` and `forever-news-feed`, copy `wrangler.example.toml` to `wrangler.toml`. Pick unique service names. Leave `crons = []` during setup. Keep the patch Worker private. To serve a public RSS feed, configure an HTTPS address for the news Worker and use `/rss.xml`.
3. Replace all placeholder IDs in the deployment copy.

| File or service | Settings |
| --- | --- |
| `forever-spell-icons/publisher.mjs` | Set `guild`, `application`, `newsChannel` and `patchChannel` to match the server, bot and channels below. |
| Patches | Set `DISCORD_GUILD_ID`, `DISCORD_BOT_ID`, `DISCORD_CHANNEL_ID` for patches and `DISCORD_NEWS_CHANNEL_ID` for news. Use the same guild in `DISCORD_ALERT_GUILD_ID` and the private staff channel in `DISCORD_ALERT_CHANNEL_ID`. |
| News | Set `DISCORD_CHANNEL_ID` to the news channel. Point the `NEWS_PUBLISHER` service binding at the private patch Worker. |
| Both | Set `PUBLISH_SINCE` in UTC. Set `DISCORD_PUBLISH_SINCE` for news. Check `BLIZZARD_PUBLISH_SINCE`, `BLIZZARD_STANDALONE_SINCE` and `PATCH_EDITORIAL_SINCE` for patches. Replace the sample dates before enabling schedules to avoid importing an archive. |

Leave `DISCORD_BOT_FROM = ""` for webhook delivery. The template also leaves `PATCH_SPELL_ICONS_SINCE = ""` to disable static webhook emojis. To use them, replace the three examples in `spellEmojis` in `forever-patch-feed/format.mjs` and set this cutoff in UTC. The bot uses its own application emoji inventory independently of this cutoff.

## 3. Store secrets and start the feeds

Use Cloudflare secrets through Wrangler's hidden prompt or the dashboard. Keep values out of source, TOML files and command arguments.

| Worker | Secrets |
| --- | --- |
| Private patch service | `DISCORD_WEBHOOK` for patches, `DISCORD_ALERT_WEBHOOK` for staff, `DISCORD_BOT_TOKEN` |
| News | `DISCORD_NEWS_WEBHOOK` |
| Interactions | None. The signature verification key is public. |

In each feed directory under `local/scripts`, run `wrangler deploy --dry-run --env=` with your local `wrangler.toml`. Configure secrets for the selected service name and deploy with `wrangler deploy --env=`. Deploy patches first, then news. Double-check destinations and cutoffs. Use isolated state, webhooks and environments for tests. Do not repoint an existing delivery queue at another channel.

If migrating news from BotGG, follow the [handover steps](../scripts/forever-news-feed/README.md#moving-from-botgg-to-direct-discord-delivery) first. Stop previous publishers before enabling direct delivery. Under `[triggers]`, set `crons = ["*/15 * * * *"]` for patches and `crons = ["*/5 * * * *"]` for news. Redeploy. Check scheduled runs in Observability and verify the first real post and the next cycle for duplicates.

Before switching to the bot, verify its identity and access in both channels. For a one-time check, keep `GUILD_CATALOG = "true"` on the private patch Worker, set `DISCORD_BOT_PROBE` to a fresh label (1–40 lowercase ASCII letters, digits or hyphens) and redeploy. The probe reads Discord metadata after a successful patch sync. **The scheduled cycle can still publish posts and alerts.** Check the `Bot preflight` log. A 200 for a channel confirms visibility. Verify posting permissions separately.

Set `DISCORD_BOT_FROM` in UTC on the private Worker and redeploy. The cutoff applies to source dates. Older queued items still use the webhook. Moving the cutoff into the future switches new posts back to the webhook while both feeds keep running. Keep the old webhooks for updates and reconciliation.

## 4. Optional commands and subscriptions

Set `GUILD_CATALOG = "true"` on both services. The catalog uses confirmed posts. In `local/scripts/forever-interactions`, copy the example TOML as above and choose a unique Worker name. Point `PUBLISHER` at the private patch Worker. Configure the same `DISCORD_BOT_ID`, `DISCORD_GUILD_ID` and `DISCORD_ALERT_CHANNEL_ID`. Set `DISCORD_PUBLIC_KEY` to the application's 64-character hex public key from Discord General Information. Set `DISCORD_CHANNEL_IDS` to the comma-separated news and patch channel IDs and `DISCORD_OFFICER_ROLE_IDS` to the allowed staff role IDs.

Expose the command Worker at its own HTTPS address. Keep the patch Worker private. If the application already handles other interactions, integrate the handlers before replacing its endpoint. Deploy the command Worker and set the Discord Interactions Endpoint URL to `/interactions` on this host, without a trailing slash or query string. Confirm the signed PING succeeds.

Register the objects in the `commands` array from [commands.mjs](../scripts/forever-interactions/commands.mjs) individually via [Discord's guild commands API](https://docs.discord.com/developers/interactions/application-commands). Use a trusted administrative process and the app's bot authorization. Inspect existing commands first to avoid replacing names you already use. Check the registered list after the update. Grant the staff role access to `/статус` under Server Settings → Integrations. The handler also requires the staff channel and an officer role.

| Command | Result |
| --- | --- |
| `/новости` or `/патч` | Recent news or the latest patch |
| `/баланс` | Recent patches for one class |
| `/баффы` or `/нерфы` | Patches with identified buffs or nerfs |
| `/подписки классы:mage, hunter` | Replace your class selection and opt into direct messages |
| `/подписки классы:off` | Stop direct messages |
| `/статус` | Staff-only check of feed timestamps |

Direct messages default to off. Wait until `DISCORD_BOT_FROM` has taken effect. Set `DISCORD_DMS_ENABLED = "true"` on the patch Worker and redeploy. Members must opt in and permit DMs. The service stores user IDs, selections, timestamps and delivery state. Unsubscribing retains the last interaction ID under the user's key so replaying an old request cannot restore the subscription.

A successful patch sync schedules a subscription check when DMs are active. Each alarm handles up to two recipients. Subsequent batches wait at least ten seconds. Setting `DISCORD_BOT_PROBE` alone does not start delivery.

## 5. Troubleshooting

If Discord may have accepted a post, check the channel before retrying. Follow the [news delivery guide](../scripts/forever-news-feed/README.md) or [patch recovery guide in Russian](../scripts/forever-patch-feed/README.md). Pause a feed by restoring an empty cron list and redeploying that Worker. Preserve state and receipts.

To pause DMs as well, set `DISCORD_DMS_ENABLED = "false"` and redeploy the private service. Pending alarms can otherwise continue for up to 30 minutes after the last successful patch sync.

## Optional two-pass review for both feeds

Keep schedules off during setup. Deploy the private patch service first without the editor binding. Deploy news using `entry.mjs`, then bind the patch service to its named `NewsEditor` entrypoint as `NEWS_EDITOR`. Use the actual news service name. Keep the public default entrypoint for RSS only. The example templates leave paid review disabled.

With a funded API key in the news Worker secret `OPENAI_API_KEY`, set `NEWS_AI_PROVIDER = "sol"` and `AI_EDITOR = "true"` there. Set `EDITORIAL_V2_SINCE` in both production vars to the same future UTC timestamp. Check each deployment and the news RSS header `X-Feed-Editorial-Since` before enabling schedules. Both feeds share one local rolling allowance of USD 5 across 32 UTC dates. This estimate does not cap the API account. An exhausted allowance delays delivery.

For eligible articles a second call sees the rendered draft and source. Unverified drafts stay pending. Changed news within the edit window can update the original message. Existing patches establish a baseline on first scan. Subsequent changes use the same receipt. Large patches may take several polls. Private replay never delivers messages but model calls consume budget. For rollback restore the previous patch deployment first, then news, preserving both stores.

## Final Discord review

After setting up both editorial passes, set `FINAL_REVIEW_SINCE` in both production Workers to the same future UTC timestamp at or after `EDITORIAL_V2_SINCE`. Deploy news first. Leave preview disabled. The cutoff applies to source dates. To disable only the extra pass remove this variable on patches first, then news.

Ordinary news keeps two passes. Balance stories and patch messages also receive a final check of the rendered text, icon names and layout metadata. This is a structured preview, not a screenshot. Multi-message patches require an additional cross-check before the first send. Oversized evidence uses excerpts. Wording edits require reapproval, and rejected or unavailable reviews delay delivery. The same API allowance applies. Approvals are cached for two days. News source evidence expires after 14 days. Expired entries are swept on subsequent cycles.
