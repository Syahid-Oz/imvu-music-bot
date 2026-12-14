# IMVU feasibility report

This document records what the IMVU platform actually supports for a third-party room
bot, checked against the `@imvu/client` 0.3.0 type definitions installed in this
project, the imvu.js documentation, and IMVU's own published material. It explains every
feature in this project that is limited or unavailable.

## 1. Authentication and room connection — supported

`@imvu/client` logs in with the same username/password flow as IMVU's web client and
persists the session cookie jar. This project stores that jar at
`data/imvu-cookies.json` so restarts do not always need a fresh login.

- `Client.login(username, password)` — cookie-based session; proof-of-work challenges
  (`VERIFY-001`) are solved by the bundled solver.
- `Client.account.user` — the authenticated account's id, username, display name and
  avatar images.
- `Room.join()` / `Chat.join()` — joins a **classic** room's chat. Live/audience rooms
  return no classic chat (`Room.chat()` → `null`), so this bot cannot join them.
- `ChatSession` emits `join`, `leave`, `update`, `message`, `seat`, `outfit`, `boot`,
  `booted`, `close`, and keeps presence alive with keepalives every 45 s.
- `@imvu/bot` adds paced joins, per-room and per-account send rate limits, role lookups
  (owner/moderator), rejoin after a drop, and command permissions.

**Result:** the connection, chat, and join/leave detection in this project are real, not
simulated.

Sources: <https://dhkatz.github.io/imvu.js/guide/authentication>,
<https://dhkatz.github.io/imvu.js/packages/client/>,
`node_modules/@imvu/client/dist/chat/ChatSession.d.ts`.

## 2. Is the bot a visible avatar? — chat presence yes, 3D control no

The imvu.js rooms guide states: *"Joining makes your account visible in the room, and
everyone there sees what you say."* So the account appears in the room and its chat
lines are shown as that account.

What is **not** available:

- There is no supported way for a bot to render or animate the 3D avatar body. The IMVU
  desktop/web client renders avatars; a chat API client does not supply scene state.
- There is no supported way to keep the avatar in a particular spot, pose or seat.
  Seats belong to the IMVU scene and are assigned by the client.

**What this project claims:** "joined room chat", "messages visible as this account".
**What it never claims:** "physically present with a controlled avatar".

## 3. Avatar positioning — not supported

IMVU's official scripting docs describe `imvu.move_scene_member`, which moves a
**presenter to a seat node** in a Live Room. It does not expose arbitrary X/Y/Z or
rotation, and the scripting feature is documented as an **alpha** and **VIP-only**.
There is no endpoint for it in `@imvu/client`.

The client type definitions expose only read-side position data:
`ChatParticipant.seatNumber`, `seatFurniId`, and a `seat` event. There is no
`setPosition()` or `move()` method.

**Design decision:** the Position Manager stores named presets
(`x, y, z, rotation, seat`) in SQLite, shows them, and lets the owner set a default — as a
record of the intended layout. `POST /api/positions/:id/apply` always returns HTTP 409
with the reason, and the chat command replies that the avatar did not move. Nothing
fakes success.

Legitimate alternatives if you need actual movement:

1. Use an IMVU Live Room with the official room-scripting alpha and move a presenter to a
   seat node (not controllable from this API).
2. Arrange the room so the bot's avatar lands where you want it, and keep it seated via
   the normal IMVU client.
3. Accept that a chat bot has no body control.

Sources: <https://github.com/imvu/imvu-scripting-docs>,
`node_modules/@imvu/client/dist/resources/ChatParticipant.d.ts`,
`node_modules/@imvu/client/dist/chat/ChatSession.d.ts`.

## 4. Outfit and appearance — read-only

`AccountManager.avatar()` returns the current `Avatar` with `lookUrl`, `assetUrl`,
`gender` and outfit product ids. `ChatParticipant` also exposes `lookUrl`, `lookImage`,
`renderedImage` and `productIds`.

There is no endpoint in the installed client to set or equip products, and the outfit
manager only exposes a base URL. `Outfit` is a read model (name, images, pids).

**Design decision:** the dashboard shows the account's avatar image and states clearly
that outfit changes must be made in the IMVU client.

## 5. Room music — supported through the room radio

This is the important one, and it is genuinely supported.

`@imvu/client` 0.3.0 exposes `Room.radio()` → `RoomRadio` with:

- `stationUrl`, `stationName`, `status`, `playing`
- `setStation(url, name)`
- `start()` (On Air)
- `stop()`

The type docs say: *"A room's radio: IMVU's `web_radio` media player, the stream every
visitor's client plays while it's On Air... Changing it needs the room's owner or one of
its moderators... Each visitor's client connects to the stream itself, and IMVU's player
(mpg123) plays MP3 only."*

IMVU's support article confirms radio streaming is available in private, public and Live
rooms, that hosts/moderators can start, stop and change the station, and that IMVU does
not host the streams. For Web/Desktop/Mobile it requires a direct **HTTPS** stream URL;
Classic supports **MP3** only.

**What this project does:**

1. Runs a real FFmpeg/yt-dlp playback engine and encodes MP3 128 kbps.
2. Serves it as a continuous MP3 HTTP stream on port 3001 (`Mp3StreamServer`).
3. Calls `radio.setStation(publicUrl)` and `radio.start()` when in radio mode and the
   room/account allow it.
4. Displays "Audible in IMVU" only when `radio.playing === true` **and**
   `radio.stationUrl` equals this server's public stream URL.

**What it does not do:** it never pipes FFmpeg output "into IMVU" directly, because no
such API exists. Discord voice playback has no IMVU equivalent; only a stream URL can be
set. That is why a public HTTPS origin is required.

Limitations:

- MP3 only (no Opus/AAC-only streams for the IMVU player).
- The bot account must own or moderate the room.
- The room must have a media/radio experience (`Room.radio()` may return `null`).
- Live/audience rooms may not have a classic radio.

Sources: `node_modules/@imvu/client/dist/resources/RoomRadio.d.ts`,
<https://support.imvu.com/support/solutions/articles/154000216641-radio-streaming>,
<https://github.com/imvu/imvu-scripting-docs>.

## 6. Other things checked

| Idea | Finding |
| --- | --- |
| Official IMVU bot API | No public API for arbitrary third-party bots was found. `@imvu/client` uses the same endpoints as IMVU's own web client. |
| Proof-of-work / captcha bypass | Not attempted. The library solves the normal `VERIFY-001` challenge the way the web client does. |
| Room scripts | Official but alpha + VIP-only, tied to Live Rooms, and reachable only from inside that room's script — not from this bot. |
| Multiple rooms | `@imvu/bot` supports joining many rooms, but this project deliberately joins one configured room for predictable music and welcome behaviour. |
| 2FA | The login call accepts extra options, but this project does not implement a 2FA prompt. Use an account without 2FA for the bot, or log in once and reuse the cookie jar. |
| Platform stability | These are undocumented endpoints. IMVU can change them; an update to `@imvu/client` may be required. |

## 7. Summary for operators

- Real: login, room chat join, join/leave, welcome, AI chat, command permissions,
  music engine, room radio control, dashboard.
- Stored but not applied: avatar position presets.
- Read-only: avatar look/outfit.
- Impossible via API: moving the avatar to X/Y/Z, changing the worn outfit, rendering the
  3D body.

This project reports those limits in the dashboard, in chat commands, and in this
document, rather than pretending the avatar is under the bot's control.

## 8. Manual departure, reconnection and presence

- Manual **Leave Room** sets an intentional-departure flag. The bot stays out of the
  room and the watchdog does not reconnect.
- Unexpected disconnections and connect failures still reconnect with backoff.
- Booted accounts do not rejoin automatically.
- **Join Room** clears the intentional-departure flag and joins the selected room.
- **Reconnect** performs an explicit reconnect.
- Room switching leaves the current room before joining another room.
- Presence is reported as separate states: account authenticated, client connected,
  room session open, and bot participant detected. An open chat session is not treated
  as proof that the bot is in the participant list.

## 9. Radio permissions and listener tracking

- Radio availability is reported separately from read and control permission.
- Reading radio status needs no special rights. Changing the station needs owner or
  moderator rights.
- The bot uses `BotRoom.roleOf()` to verify the account role.
- Radio updates can be watched through `RoomRadio.watch()` when available; otherwise
  controlled polling is used.
- MP3 listener counts are based on genuinely open HTTP responses. Disconnected and
  aborted clients are removed. Slow clients are disconnected when their buffered
  data exceeds a safe limit.
- Stream validation requires HTTPS, rejects localhost and private-network targets,
  follows redirects safely, checks HTTP status, checks audio/mpeg, and reads audio
  bytes with a timeout.
- Even an active stream connection cannot prove that a visitor has unmuted IMVU audio.
