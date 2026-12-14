# Troubleshooting

## Dashboard

**"No dashboard password is set"**
Set `ADMIN_PASSWORD` or `ADMIN_PASSWORD_HASH` in `.env` and restart.
Generate a hash with `npm run hash-password -- "your-password"`.

**Login says invalid, but the password is right**
`ADMIN_USERNAME` is case-sensitive and the password hash must include the `scrypt:` prefix
from the generator. Check for quotes or whitespace in `.env`. After 8 failed attempts the
IP is locked for 15 minutes (restart clears it).

**"Invalid or missing CSRF token"**
The session expired or the server restarted with a new `SESSION_SECRET`. Reload the page.
Keep `SESSION_SECRET` stable in production.

**Dashboard loads but everything shows "—"**
Open the browser console and `/api/status`. Check `docker compose logs bot`. The dashboard
works without IMVU, so a blank page usually means the Node process is down or the reverse
proxy path is wrong.

**WebSocket keeps reconnecting**
A proxy may not forward upgrade headers. In Caddy use `reverse_proxy`; in nginx add
`proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`.
Polling every 3 s still works if WebSocket fails.

## IMVU connection

**State stays `unconfigured`**
`IMVU_USERNAME` and `IMVU_PASSWORD` are missing.

**State `error` with an authentication message**
- Use a dedicated bot account, not your main one.
- Disable 2FA on the bot account, or log in once in a browser and copy the session cookie
  into `data/imvu-cookies.json` (advanced).
- Wrong password, locked account, or a changed IMVU login flow. Test the same credentials
  on imvu.com.
- Delete `data/imvu-cookies.json` and reconnect. A stale session cookie can fail.

**Room join fails**
- `CHAT_PARTICIPANT-002` means the room is full.
- Private rooms need an invite or password.
- Live/audience rooms have no classic chat: `Room.chat()` returns `null`. Use a classic
  room.
- Check the room id format (`12345678-1`). The id from the room URL, not the room name.

**It connects, then drops every few minutes**
- The session is being dropped by the server. The bot reconnects with backoff; check the
  logs for the close reason.
- Running two processes with the same account and cookie jar causes session conflicts.
  Use one container per account, and do not share `data/`.
- If it was booted from the room, it will not auto-rejoin (by design). Use Reconnect.

**"Bot was booted from the room"**
A moderator removed the account. The bot stays out. Ask for re-entry and press Reconnect.

**Manual Leave Room does not reconnect**
This is expected. Press **Reconnect** or **Join room** to enter a room again.

**Participant presence shows "Not yet confirmed"**
The room session can be open before the bot account appears in the participant list.
Wait for the participant record, then press **Check presence**.

**Radio status shows read-only**
The bot account is not an owner or moderator of the room. It can read radio status,
but it cannot change the station.

## Welcome system

**No greetings**
- `welcome.enabled` must be on.
- The visitor may still be in the cooldown window (`last_greeted_at`). Check **Welcome
  System → Skipped**.
- The bot must be online in the room. Greetings are skipped while offline.
- IMVU rate limits: at most 4 lines per 5 s per room. A burst of joins is paced.

**Wrong language**
Set the welcome language on **Welcome System**. If no enabled template exists for that
language, English templates are used.

**AI welcome never fires**
It needs `AI_ENABLED=true` and a working provider. Any failure silently falls back to
templates (logged as `ai` / warn).

## AI

**No replies**
- `ai.enabled` off, provider `none`, or no API key.
- The bot only answers mentions, whispers, questions and greetings. Plain chat is ignored.
  Raise `AI_CHATTINESS` if you want it more talkative.
- Per-user cooldown and the per-minute cap may be suppressing it.
- Check **AI Assistant → Test** and the errors card.

**"No API key is set"**
Add the key in the dashboard or `AI_API_KEY`. For Ollama no key is needed.

**HTTP 401 / 404 from the provider**
- The base URL must include the version segment where the provider expects it, e.g.
  `https://api.openai.com/v1`. The bot appends `/chat/completions`.
- Ollama uses `/api/chat`; set `AI_PROVIDER=ollama` and a model that is pulled locally.

**Replies are repetitive or too long**
Lower `AI_TEMPERATURE`, edit the system prompt, or reduce context. Duplicate detection
retries once, then suppresses the line.

**Ollama unreachable in Docker**
Use `AI_BASE_URL=http://ollama:11434`, not `127.0.0.1`, and start the profile:
`docker compose --profile ollama up -d`.

## Music

**"FFmpeg was not found"**
Install FFmpeg (`apt-get install ffmpeg`) or set `FFMPEG_PATH`. Inside Docker it is
included.

**"yt-dlp was not found"**
Install yt-dlp (`python3 -m pip install -U yt-dlp`) or set `YTDLP_PATH`. In Docker it is
installed at build time.

**YouTube lookups fail or return nothing**
The first YouTube lookup downloads `yt-dlp` to `data/bin` when it is missing. This
needs about 40 MB and can take a minute. Later lookups use the saved file. Update
it by deleting `data/bin/yt-dlp` and retrying, or set `YTDLP_PATH` to a newer
file.

YouTube often answers server addresses with "Sign in to confirm you're not a
bot". The bot then searches **SoundCloud** for the same words, so song names keep
working. YouTube links need a cookies file: set `YTDLP_COOKIES_FILE` to a
`cookies.txt` file exported from a signed-in browser. Age-restricted or
region-locked videos may still fail. Direct audio URLs and local files always
work without yt-dlp.

**Track ends instantly or exits with code 1**
Check the Music page error and container logs. Common causes: the URL is not audio, the
stream is offline, or ffmpeg cannot decode the format.

**`!play` says "Looking up…" then nothing**
Lookup takes a few seconds; the dashboard shows the queue. Check logs for `music`.

**No sound in the IMVU room**
This is the most common confusion. The bot's playback engine is **not** a voice client.

1. The room must have a radio experience. **Connection → Room radio → Supported** must be
   yes.
2. The bot account must own or moderate the room. Otherwise `setStation` fails.
3. The stream must be reachable over **HTTPS** from the internet:
   `curl -I https://your-host/stream/<token>.mp3` should return `200 audio/mpeg`.
4. Set `MUSIC_PUBLIC_STREAM_URL` (or `PUBLIC_BASE_URL`) and press **Push to IMVU radio**.
5. The dashboard's "Audible in IMVU" banner turns green only when the radio reports our
   URL as playing. If it is amber, read the note.
6. Enable the radio in the IMVU client if the visitor has muted room media.

**Stream listeners stay at 0**
No IMVU client has connected yet, or the URL is unreachable. Test with
`ffplay https://your-host/stream/<token>.mp3`. Each IMVU visitor is a listener, so the
count rises when someone is in the room with the radio on.

**"IMVU radio needs a public HTTPS stream URL"**
Configure a TLS reverse proxy and set `MUSIC_PUBLIC_STREAM_URL`. IMVU's web client rejects
plain HTTP and non-MP3 streams.

**Music resumes the wrong track after restart**
Playback state is saved every 10 s and on shutdown. An abrupt crash can lose up to 10 s.
Pause/stop before maintenance for a clean state.

**Volume change restarts the track**
Expected: FFmpeg applies volume as an audio filter, so the stream restarts at the same
position. This is documented in the player.

## Database and storage

**`SQLITE_BUSY` or "database is locked"**
Run only one bot process per `data/` directory. WAL and a 5 s busy timeout are enabled.

**Lost settings after redeploy**
`data/` was not persisted. With Docker, keep the `./data:/app/data` volume.

**Forgot the dashboard password**
Stop the bot, set `ADMIN_PASSWORD_HASH` to a new hash, restart. Or clear the `sessions`
table.

**AI key stopped working after changing `SESSION_SECRET`**
The encryption key derives from it. Re-enter the AI key in the dashboard.

## Logs and diagnostics

```bash
# container
docker compose logs -f --tail=200 bot

# local
npm start

# health
curl -s localhost:3000/healthz
curl -s localhost:3001/health

# stream
curl -sI localhost:3001/stream/<token>.mp3
```

In the dashboard, **Logs** filters by level and scope (`imvu`, `music`, `ai`, `welcome`,
`web`, `auth`, `commands`, `stream`, `db`, `app`, `process`).

Still stuck? Collect: the IMVU state and last error from **IMVU Connection**, the last 100
log lines, whether **Room radio → Supported** is yes, and `ffmpeg -version` /
`yt-dlp --version`.
