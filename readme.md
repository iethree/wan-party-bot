# Wan Party Discord Bot

You have chosen, or been chosen, to relocate to one of our finest remaining codebases. I thought so much of WAN Party Bot that I elected to establish my Administration here, in this repo so thoughtfully provided by Our Benefactors. I have been proud to call WAN Party Bot my home. And so, whether you are here to stay, or passing through on your way to parts unknown, welcome to WAN Party Bot. It's safer here.

- just for fun Discord bot to do fun things just for fun
- anything pushed to `master` gets deployed

## Forthcoming Features

- ability to update crontab

- rewritten in Rust (the original Python implementation has been removed)

## Running locally

The bot is a Rust/`serenity` application. Two binaries mirror the two original
Python entrypoints:

- `wan-party-bot` — the bot itself (was `main.py`)
- `trigger_poll` — post the weekly games poll once, then exit (was `trigger_poll.py`; not scheduled)

```zsh
# build
cargo zigbuild --release --target x86_64-unknown-linux-musl

# run the bot (reads ANTHROPIC_API_KEY / JEV_API_KEY / GIPHY_TOKEN from the
# environment too)
DISCORD_TOKEN=TOKEN_HERE cargo run --release --bin wan-party-bot

# post the weekly poll and exit
DISCORD_TOKEN=TOKEN_HERE cargo run --release --bin trigger_poll
```

It still reads the `data/`, `corpora/`, and `wanparty.db` files by relative path,
so run it from the repo root.

## Deploy

Push to `master`. GitHub Actions (`.github/workflows/deploy.yml`) builds both
binaries with `build.sh`, copies them to the server, and runs `scripts/deploy.sh`
there: back up the db, reset to `origin/master`, swap the binaries in, restart
`partybot`. Binaries aren't committed — `dist/` is gitignored.

## Commands

The reply-based text commands also exist as real Discord commands
(`src/app_commands.rs`). Slash commands can't be replies, so those are
right-click commands: message → Apps → Quote / Comeback / Respond as… / TL;DR /
Find xkcd, and user → Apps → Recap. `/xkcd search:` and `/recap user:` are slash
commands. Typing `/quote`, `/comeback`, `/as`, `/tldr`, `/recap` or `/xkcd` as a
reply still works.

## Weekly games poll

The poll's games are managed in a small web UI, a Cloudflare Worker in
`worker/` with its data in D1. Drag games between the poll (max 10) and the
backlog, drag to reorder the poll, and add, rename, delete or set emojis. Emojis
can be a unicode emoji, a `:shortcode:`, or a server emoji name. The page asks
for a password (HTTP basic auth, any username).

The bot fetches the games from the Worker's `GET /api/poll` when it posts the
poll, so it needs two more environment variables next to `DISCORD_TOKEN`:

- `POLL_API_URL`: the Worker's URL, e.g. `https://wan-party-polls.<account>.workers.dev`
- `POLL_API_TOKEN`: the Worker's `BOT_API_TOKEN` secret

Post the poll with `/game_poll`; nothing posts it on a schedule.

### Setting up the Worker

```zsh
cd worker
npm install
npx wrangler d1 create wan-party-polls       # put the printed id in wrangler.toml
npx wrangler d1 migrations apply wan-party-polls --remote
npx wrangler secret put ADMIN_PASSWORD       # the web UI's password
npx wrangler secret put BOT_API_TOKEN        # any long random string; the bot's POLL_API_TOKEN
# optional: validate and show the server's custom emoji
npx wrangler secret put DISCORD_TOKEN        # the bot's token
npx wrangler secret put GUILD_ID             # the server's id
npx wrangler deploy
```

Load the games, either from the bot's old `poll_options` table:

```zsh
sqlite3 wanparty.db ".mode insert poll_options" \
  "SELECT id, name, emoji, active, position FROM poll_options;" > poll_options.sql
npx wrangler d1 execute wan-party-polls --remote --file poll_options.sql
```

or, for a fresh start, from the old default list: `npm run db:seed`.

After that, pushes to `master` that touch `worker/` deploy it via
`.github/workflows/worker.yml` (repo secrets `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`) and leave the bot alone.

Locally: put `ADMIN_PASSWORD=...` and `BOT_API_TOKEN=...` in `worker/.dev.vars`,
then `npx wrangler d1 migrations apply wan-party-polls --local`,
`npx wrangler d1 execute wan-party-polls --local --file seed.sql` and `npm run dev`.

## AI routing

When someone @-mentions the bot, TypeSafe's Jev (`src/jev.rs`) gets the message
first and decides two things in one call: is this a yes/no question, and if so is
the answer yes. It sees the message, whatever is being replied to, and the same
long-term memory digest Claude gets, so it can answer a question that turns on who
someone is. A confident yes/no question is answered on the spot; everything
else goes to Claude (`src/chat.rs`) as before. Without `JEV_API_KEY` — or on
any Jev failure — every message falls through to Claude, so the bot keeps working.

The random emoji reaction (7% of messages) is Jev's too: it picks from the 200
most-used emoji (`src/top_emoji.rs`) and only reacts when its top pick gets at
least 10% of the probability. Otherwise, or without `JEV_API_KEY`, no reaction.

Claude failures react with each feature's usual shrug emoji, except billing
failures (out of credits, dead card), which react 💰.
