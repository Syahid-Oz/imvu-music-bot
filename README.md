# IMVU Room Assistant

A self-hosted IMVU room bot: it joins a room as its own IMVU account, greets visitors,
chats through a configurable AI provider, runs a real music engine, and can put that
music on the room's radio so visitors hear it.

Built with Node.js 22+, TypeScript, `@imvu/client` + `@imvu/bot`, Express, WebSocket,
SQLite, FFmpeg and yt-dlp. Includes a dark web dashboard and Docker deployment.

---

## Start here: what IMVU actually allows

Read [docs/IMVU-FEASIBILITY.md](docs/IMVU-FEASIBILITY.md) before you expect avatar
movement. In short:

| Feature | Status | Why |
| --- | --- | --- |
| Account signs in and joins a classic room | **Works** | `@imvu/client` session + chat join |
| Chat messages, join/leave detection | **Works** | Chat session events |
| Room presence visible to visitors | **Works** | Joined accounts appear in the room chat |
| Visitors hear the bot's music | **Works, via the room radio** | `Room.radio()` → `setStation()` + `start()`; MP3 only, public HTTPS stream required |
| Avatar X/Y/Z position or rotation | **Not supported** | IMVU exposes no avatar positioning to third-party clients. Presets are saved only. |
| Changing worn outfit / products | **Not supported** | The API can read the look, not write it |
| Rendering or steering the 3D avatar body | **Not supported** | The IMVU client renders avatars, not bots |

The bot never reports that it moved the avatar. Music status reports separate radio,
stream and listener states; it does not claim that a visitor can hear audio, because
IMVU cannot prove that.

---

## Features

- **IMVU connection** — cookie session reuse, automatic login, paced room join,
  keepalives, automatic rejoin, watchdog reconnect with backoff, boot detection,
  manual room leave that does not reconnect automatically.
- **Welcome system** — templates per language, random choice, visitor names, returning
  visitor detection, greeting cooldown, optional AI-written greetings, enable/disable.
- **AI chat** — OpenAI-compatible and Ollama providers, configurable model, system
  prompt, temperature, context window, chattiness, per-user cooldown, per-minute rate
  limit, duplicate suppression, ignore rules so it does not answer every line. Private
  and group IMs get the same AI with per-visitor memory stored in SQLite.
- **Music engine** — yt-dlp + FFmpeg pipeline, MP3 broadcast, queue, pause/resume,
  skip, previous, volume, shuffle, repeat, progress, playlists, restart recovery.
- **IMVU room radio integration** — pushes the bot's public MP3 stream to the room's
  `web_radio` and turns it On Air. Separate "local mode" for engine-only playback.
- **Dashboard** — 16 pages, dark UI, live status over WebSocket, session auth, CSRF,
  login throttling, structured logs, visitor profiles, IM inbox, AI memory editor and
  system diagnostics.
- **Commands** — `!help`, `!play`, `!skip`, `!volume`, `!here`, `!userinfo`, `!radio`
  and more, in room chat and private IMs, with room-role permissions you can change in
  the dashboard.
- **Reliability** — SQLite WAL, encrypted AI key, persistent playback state, graceful
  shutdown, Docker healthcheck, JSON logs in the console plus a searchable DB log.

---

## Requirements

- Node.js **22 or newer**
- **FFmpeg** and **yt-dlp** on `PATH` (or set `FFMPEG_PATH` / `YTDLP_PATH`)
- An IMVU account for the bot (not your personal account)
- For room radio: a **public HTTPS URL** that reaches the stream port

Local check:

```bash
node -v
ffmpeg -version
yt-dlp --version
```

Install the tools if missing:

```bash
# Debian / Ubuntu
sudo apt-get install -y ffmpeg python3-pip
python3 -m pip install --user -U yt-dlp

# macOS
brew install ffmpeg yt-dlp
```

---

## Quick start

```bash
git clone <your-repo> imvu-room-assistant
cd imvu-room-assistant
npm install
cp .env.example .env
```

Edit `.env`:

```ini
SESSION_SECRET=<long random string>
ADMIN_PASSWORD=<dashboard password>
IMVU_USERNAME=<bot account username>
IMVU_PASSWORD=<bot account password>
IMVU_ROOM_ID=12345678-1
IMVU_OWNER_ID=<your IMVU user id>
BOT_NAME=Aria
AI_ENABLED=true
AI_PROVIDER=openai
AI_API_KEY=sk-...
AI_MODEL=gpt-4o-mini
MUSIC_PUBLIC_STREAM_URL=https://bot.example.com
```

Run:

```bash
npm run dev      # development, auto-reload
# or
npm run build && npm start
```

Open `http://localhost:3000` and sign in. The dashboard works even while the IMVU
connection is down, so you can fix settings first.

### Get the room id

Open the room in the IMVU client or on imvu.com. The room URL contains an id such as
`12345678-1`. Enter it on **IMVU Connection** or in `IMVU_ROOM_ID`.

### Check the IMVU connection first

Run this before you trust the bot. It logs in with your real account, joins the room,
prints the account, room and radio status, sends one test message and exits:

```bash
npm run check-imvu
```

Use a classic room with chat. A live (audience) room has no classic chat, so the join
fails. The script only reads the radio and never changes the station.

---

## Music that visitors can actually hear

IMVU does **not** accept an audio push from a bot. The supported mechanism is the room
radio (`web_radio`): the room owner or a moderator sets an MP3 stream URL and turns it
On Air. Every visitor's client then plays that stream.

This project does exactly that:

1. FFmpeg/yt-dlp decode the track and encode **MP3 128 kbps**.
2. `Mp3StreamServer` serves it at `/stream/<MUSIC_STREAM_TOKEN>.mp3` on port `3001`.
3. The bot calls `room.radio().setStation(url)` and `radio.start()` (needs owner or
   moderator rights on the bot account).
4. The dashboard reports radio configured, radio playing, stream health and listener
   connection separately. It never claims confirmed audibility, because a connected
   stream cannot prove that a visitor has unmuted IMVU audio.

### Put the stream behind HTTPS

IMVU's web/desktop clients require HTTPS. Example Caddy reverse proxy:

```caddyfile
bot.example.com {
    handle /stream/* {
        reverse_proxy 127.0.0.1:3001
    }
    handle {
        reverse_proxy 127.0.0.1:3000
    }
}
```

Then set:

```ini
PUBLIC_BASE_URL=https://bot.example.com
MUSIC_PUBLIC_STREAM_URL=https://bot.example.com
TRUST_PROXY=1
```

`MUSIC_PUBLIC_STREAM_URL` may be a base URL (`https://bot.example.com`) or the full
stream URL ending in `.mp3`.

If you do not have a public HTTPS URL yet, use **Local mode**. Playback still runs and
the dashboard shows progress, but it clearly reports that IMVU visitors cannot hear it.

### Supported inputs

- YouTube URLs and search terms (`!play daft punk one more time`)
- Direct audio URLs (`.mp3`, `.m4a`, `.aac`, `.ogg`, `.wav`, `.flac`)
- Radio/stream URLs (`.m3u8`, `.pls`, Icecast-style URLs)
- Local files on the server (`/app/music/song.mp3` when using Docker)

YouTube and search need `yt-dlp`. If `YTDLP_PATH` does not point to a file and no
`yt-dlp` is on `PATH`, the bot downloads the stand-alone binary to `data/bin` on
the first request. Set `YTDLP_AUTO_INSTALL=false` to disable that. This is how the
Wispbyte setup works without SSH. When YouTube blocks the server with its "confirm
you're not a bot" page, the bot repeats the search on SoundCloud. Set
`YTDLP_COOKIES_FILE` to a `cookies.txt` file to use YouTube links themselves.

---

## AI assistant

Two provider modes, switchable in the dashboard:

**OpenAI-compatible** (`AI_PROVIDER=openai`)

```ini
AI_BASE_URL=https://api.openai.com/v1
AI_API_KEY=sk-...
AI_MODEL=gpt-4o-mini
```

Works with OpenAI, OpenRouter, Groq, LM Studio, vLLM or any endpoint that implements
`POST /chat/completions`. A key is optional when the base URL is localhost.

**Ollama** (`AI_PROVIDER=ollama`)

```bash
ollama pull llama3.2
```

```ini
AI_PROVIDER=ollama
AI_BASE_URL=http://127.0.0.1:11434
AI_MODEL=llama3.2
```

For Docker: `docker compose --profile ollama up -d` and set
`AI_BASE_URL=http://ollama:11434`.

### When the AI replies

The bot does not answer everything:

- Mentions of `BOT_NAME` (or `bot`) and whispers always get a reply, within limits.
- Questions and greetings get a reply probabilistically, controlled by `AI_CHATTINESS`.
- Plain statements are ignored and only stored as context.
- Per-user cooldown, a 1.5 s gap between bot lines, and a per-minute cap prevent spam.
- Replies are checked against recent lines and regenerated once if duplicated.

The AI API key is stored **AES-256-GCM encrypted** in SQLite, derived from
`SESSION_SECRET`. It is never returned to the browser — only a masked hint.

---

## Dashboard

| Page | Purpose |
| --- | --- |
| Overview | Connection, room, AI, music, listeners, visitors, uptime, recent activity |
| IMVU Connection | Account, room join/leave, reconnect, send message, radio, capability report |
| Avatar Management | Real presence vs. unsupported 3D control and outfit changes |
| Position Manager | Save/list/delete presets, explicit "cannot apply" behaviour |
| Welcome System | Behaviour, cooldown, language, templates |
| AI Assistant | Provider, key, model, temperature, chattiness, prompt, test, stats |
| Music Player | Now playing, progress, controls, volume, stream URLs, radio push |
| Music Queue | Upcoming tracks, playlists |
| Room Settings | Identity, room, command permissions per role |
| Visitor Management | Profiles, current presence, first/last visit and event history |
| Inbox & Conversations | Private/group IM threads, read history, send a reply |
| AI Memory | Per-visitor memory entries, forget one visitor or clear all |
| System Diagnostics | Health checks, runtime, SQLite, capability report and last errors |
| Logs | Filter by level and scope, auto-refresh |
| Configuration | Runtime info, security state, password hash generator, maintenance |

Security: `express-session`-style cookie sessions backed by SQLite, HttpOnly +
SameSite=Lax (+Secure in production), CSRF token required on every mutating request,
scrypt password hashes, login throttling (8 attempts / 15 min), CSP and
`X-Frame-Options: DENY`.

Generate a password hash instead of a plain password:

```bash
npm run hash-password -- "your-strong-password"
# put the output in ADMIN_PASSWORD_HASH and leave ADMIN_PASSWORD empty
```

---

## Room commands

Default prefix `!`. Roles: `everyone < moderator < owner < admin`. Change them on
**Room Settings → Command permissions**.

| Command | Default role | What it does |
| --- | --- | --- |
| `!help` | everyone | Commands you can use |
| `!about` | everyone | About the bot |
| `!status` | everyone | Connection, AI and music summary |
| `!welcome` | everyone | Welcome system status |
| `!here` | everyone | Who is in the room |
| `!userinfo <name>` | everyone | Seat, user id and join time for a visitor |
| `!queue` | everyone | First queued tracks |
| `!nowplaying` | everyone | Current track and position |
| `!play <song\|url>` | moderator | Resolve and queue |
| `!pause` / `!resume` | moderator | Pause / resume |
| `!skip` / `!stop` | moderator | Skip / stop and clear |
| `!volume <0-200>` | moderator | Change volume |
| `!shuffle` / `!repeat` | moderator | Queue shuffle / repeat cycle |
| `!ai on\|off` | owner | Toggle AI chat |
| `!radio [status\|on\|off]` | owner | Read or control the IMVU room radio |
| `!position` | owner | Show saved presets + API limitation |
| `!setposition <x> <y> <z> <rot> [name]` | owner | Save a preset; never moves the avatar |
| `!resetposition` | owner | Explains that IMVU has no position reset |

`owner` means the room owner **and** bot admins (`IMVU_OWNER_ID` plus the bot account).
Regular visitors only get `everyone` commands unless you change the permissions. The
same commands answer private and group IMs. IMVU sends no room roles in an IM, so a
one-to-one IM lets any visitor use commands that need `everyone` or `moderator` (for
example `!play` and `!skip`). Owner and admin commands stay protected there. Group IMs
and room chat use the normal role hierarchy.

---

## Configuration reference

All values can also be changed live in the dashboard, where the database overrides the
environment defaults.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Dashboard bind |
| `PUBLIC_BASE_URL` | — | Public dashboard/stream origin |
| `DATA_DIR` | `./data` | SQLite DB and IMVU cookie jar |
| `SESSION_SECRET` | random | **Set this.** Sessions + AI key encryption |
| `ADMIN_USERNAME` | `admin` | Dashboard user |
| `ADMIN_PASSWORD` / `ADMIN_PASSWORD_HASH` | — | Dashboard password (hash preferred) |
| `IMVU_USERNAME` / `IMVU_PASSWORD` | — | Bot account credentials |
| `IMVU_ROOM_ID` | — | Room to join |
| `IMVU_OWNER_ID` | — | Operator's IMVU user id (admin commands) |
| `IMVU_AUTO_JOIN` | `true` | Join on start and reconnect |
| `BOT_NAME` | `Aria` | AI trigger name and display |
| `BOT_PREFIX` | `!` | Command prefix (reconnect to apply) |
| `AI_ENABLED` | `false` | Master switch |
| `AI_PROVIDER` | `openai` | `openai`, `ollama` or `none` |
| `AI_BASE_URL` | OpenAI | Provider base URL |
| `AI_API_KEY` | — | Provider key (encrypted when saved in dashboard) |
| `AI_MODEL` | `gpt-4o-mini` | Model name |
| `AI_TEMPERATURE` | `0.8` | Creativity |
| `AI_MAX_CONTEXT` | `12` | Recent chat lines sent to the model |
| `AI_CHATTINESS` | `0.35` | Chance to answer unaddressed questions |
| `AI_COOLDOWN_MS` | `8000` | Per-user reply cooldown |
| `AI_RATE_LIMIT_PER_MINUTE` | `6` | Global reply cap |
| `MUSIC_MODE` | `radio` | `radio` or `local` |
| `MUSIC_STREAM_PORT` | `3001` | MP3 server port |
| `MUSIC_STREAM_TOKEN` | — | Secret stream path |
| `MUSIC_PUBLIC_STREAM_URL` | — | Public HTTPS stream address |
| `MUSIC_DEFAULT_VOLUME` | `80` | Initial volume |
| `MUSIC_AUTO_PUSH_RADIO` | `true` | Push stream on track change |
| `FFMPEG_PATH` / `YTDLP_PATH` | `ffmpeg` / `yt-dlp` | Tool paths |
| `YTDLP_AUTO_INSTALL` | `true` | Download `yt-dlp` once when it is missing |
| `YTDLP_COOKIES_FILE` | — | `cookies.txt` for YouTube links |

---

## Database

SQLite file at `DATA_DIR/assistant.db` (WAL mode). Tables:

`settings`, `imvu_accounts`, `positions`, `outfit_presets`, `welcome_messages`,
`visitors`, `visitor_events`, `playlists`, `playlist_items`, `queue_items`,
`playback_state`, `command_permissions`, `logs`, `sessions`, `ai_messages`,
`ai_memories`, `im_messages`.

- Credentials are **not** stored in the database: IMVU username/password come from the
  environment only. `imvu_accounts` stores account references and the room.
- `sessions` holds only SHA-256 hashes of session tokens.
- AI keys are encrypted with AES-256-GCM.
- Playback state and the queue are persisted, so music resumes after a restart.
- The queue holds 50 songs by default. When one more song is added, the oldest song is removed. Set `MUSIC_MAX_QUEUE` to change the limit.

Back up by copying `data/assistant.db` (stop the bot first, or use
`sqlite3 data/assistant.db ".backup backup.db"`).

---

## VPS deployment

### Docker Compose (recommended)

```bash
git clone <your-repo> /opt/imvu-room-assistant
cd /opt/imvu-room-assistant
cp .env.example .env
nano .env                  # secrets, IMVU account, room, AI, public URL
docker compose up -d --build
docker compose logs -f bot
```

Data persists in `./data`. Update with:

```bash
git pull && docker compose up -d --build
```

### systemd (without Docker)

```ini
# /etc/systemd/system/imvu-assistant.service
[Unit]
Description=IMVU Room Assistant
After=network-online.target

[Service]
Type=simple
User=imvu
WorkingDirectory=/opt/imvu-room-assistant
EnvironmentFile=/opt/imvu-room-assistant/.env
ExecStart=/usr/bin/node dist/index.js
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now imvu-assistant
sudo journalctl -u imvu-assistant -f
```

### Reverse proxy + TLS

Use Caddy (automatic HTTPS) with the config shown in
[Music that visitors can actually hear](#music-that-visitors-can-actually-hear).
Open only `80/443` to the internet; keep `3000` and `3001` on localhost.

### Wispbyte (one port, no SSH)

Upload `imvu-room-assistant-wispbyte.zip`. On **Startup**, press **Reset to
Default**, set the **Startup file** (`JS_FILE`) to `index.js`, save with Ctrl+S,
then restart. The root `index.js` starts the bot and builds the project if the
build is missing. If the console reports a missing module inside `dist`, delete
the `dist` folder on the server and set `FORCE_BUILD=1` to rebuild on every
start. Set `MUSIC_STREAM_SHARED_PORT=true` so the dashboard and the MP3 stream
use the one port. See [docs/WISPBYTE.md](docs/WISPBYTE.md) for the full steps, environment
variables and the HTTPS subdomain for the room radio.

---

## Project layout

```
src/
  config.ts             environment config and defaults
  settings.ts           runtime settings (DB overrides env), encrypted secret handling
  logger.ts             structured logger → console + SQLite
  app.ts                orchestrator wiring IMVU, AI, welcome, music
  index.ts              bootstrap, graceful shutdown
  db/                   schema, repositories, migrations
  imvu/connection.ts    login, join, reconnect, watchdog, radio, capabilities
  imvu/commands.ts      room chat commands + permissions
  welcome/service.ts    templates, cooldowns, visitor memory
  ai/providers.ts       OpenAI-compatible + Ollama HTTP clients
  ai/assistant.ts       reply decision, context, rate limits, duplicates
  music/resolver.ts     yt-dlp / direct URL / local file resolution
  music/player.ts       FFmpeg pipeline, queue, state, persistence
  music/stream.ts       MP3 HTTP broadcast with listener tracking
  music/service.ts      IMVU radio sync and honest "audible" status
  web/server.ts         REST API, WebSocket, static dashboard
  web/auth.ts           sessions, CSRF, throttling
public/                 dashboard (HTML/CSS/JS, no build step)
docs/                   IMVU feasibility, troubleshooting
```

---

## Troubleshooting

See [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md). Quick checks:

```bash
curl -s localhost:3000/healthz
curl -sI localhost:3001/health   # stream server
docker compose logs --tail=100 bot
```

Common causes:

- **Login fails** — wrong password, active 2FA on the bot account, or a stale
  `data/imvu-cookies.json`. Delete the cookie file and reconnect.
- **Room join fails** — full room, private room, or a live/audience room (no classic
  chat). Use a classic room.
- **No radio** — the room has no media experience, or the bot account is not owner or
  moderator of that room.
- **Visitors hear nothing** — no public HTTPS stream URL, or the URL does not reach port
  3001. Check the dashboard's "Audible in IMVU" banner.
- **Playback errors** — `ffmpeg` or `yt-dlp` missing, or YouTube is asking for a newer
  yt-dlp. Run `yt-dlp -U` / rebuild the image.

---

## Security notes

- Do not use your main IMVU account for the bot. Use a separate account with the
  minimum rights needed (room owner or moderator for the radio).
- This project uses the IMVU endpoints that the official web client uses through
  `@imvu/client`. It does not bypass authentication, captchas or proof-of-work, and it
  does not defeat platform restrictions. IMVU can change those endpoints at any time.
- Keep `.env` out of Git. Rotate `SESSION_SECRET`, dashboard password and AI key if
  they leak. Changing `SESSION_SECRET` invalidates the stored AI key.
- Expose only the dashboard and stream through a TLS proxy; never publish `data/`.

## License

MIT. `@imvu/client`, `@imvu/bot`, FFmpeg and yt-dlp keep their own licenses.
