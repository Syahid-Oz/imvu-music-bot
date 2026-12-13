# IMVU bot

A small chat bot for IMVU, built on [`@imvu/bot`](https://github.com/dhkatz/imvu.js).

## Setup

1. Install Node.js 22 or newer.
2. In this folder run `npm install`.
3. Copy `.env.example` to `.env` and fill in the bot account and rooms.

Use a **dedicated bot account**. Do not put your main account in `.env`.

## Run

```
npm start                    # rooms from IMVU_ROOMS in .env
npm start -- 123456-1        # one room, by id
npm start -- --managed       # every room the account moderates
npm start -- --ims           # IMs only, no rooms
```

Press Ctrl+C to stop. The bot answers IMs, rejoins a room if the server drops it, and paces its joins and lines so IMVU does not flag the account.

Run `npm test` to check the URL check, the cooldown and the settings file. The tests do not log in to IMVU.

## Commands

| Command | Who | What it does |
|---|---|---|
| `!help` | everyone | Lists the commands |
| `!ping` | everyone | Replies `pong` |
| `!8ball <question>` | everyone | Answers a question |
| `!boot <cid>` | room moderator | Boots a user, unless they are room staff |
| `!greet` | admin | Shows if the join greeting is on in this room |
| `!greet on` / `!greet off` | admin | Turns the join greeting on or off in this room |
| `!radio` | room moderator | Shows the station and whether it is On Air |
| `!radio start` / `!radio stop` | room moderator | Turns the room radio on or off |
| `!radio set <url>` | room moderator | Points the radio at a new stream |
| `!radio link` | room moderator | Replies with the current stream link only, so you can copy it |
| `!request <url>` | everyone, or room staff when the switch is on | Adds a stream request and plays it if the queue is empty |
| `!request` | everyone | Shows the queue and the request mode |
| `!request next` | room staff | Plays the next queued request |
| `!request clear` | room staff | Empties the request queue |
| `!request mods on` / `off` | admin | Makes requests moderator-only, or open to everyone |

`!radio set` takes a direct stream URL that starts with `http://` or `https://`. IMVU's own player plays MP3 streams only, so the URL must serve MP3. The bot does not start the stream after a set; run `!radio start` to go On Air. `!radio` and the other commands work only inside a room.

Admins (`BOT_ADMINS`) can run every command. The bot greets each person who joins a room. Set `BOT_GREETING` in `.env` to your own text, or leave it empty to turn greetings off everywhere.

`!greet off` turns the greeting off in one room only. The bot saves that choice in `settings.json` next to `index.js`, so it survives a restart. Delete `settings.json` to clear every per-room choice.

## Music requests

`!request <url>` adds a stream URL to the room's request queue. If the queue was empty, the bot loads it and starts the radio at once. If not, the request waits, and room staff run `!request next` to play it. The queue is saved in `settings.json`, so it survives a restart.

- One person can make one request every 30 seconds. Bot admins skip that wait.
- A room holds 10 requests at a time.
- Requests are open to everyone at first. An admin runs `!request mods on` to make them moderator-only, and `!request mods off` to open them again. The choice is saved per room.
- The URL must start with `http://` or `https://` and serve MP3, because IMVU's player plays MP3 only. The bot does not download or convert audio.
- Playing a request replaces the room's current station for everyone in the room.

Add your own command in `index.js`:

```js
bot.command('hello', { description: 'Say hi' }, (ctx) => ctx.reply(`Hi, ${nameOf(ctx.author)}!`));
```

The full API is at https://dhkatz.github.io/imvu.js/packages/bot/.

## Deploy on Wispbyte

1. Make a server with the **Node.js** image.
2. Upload the files in `bot/` to the server root, or point the panel at this repo. Do not upload `node_modules`.
3. Set `IMVU_USERNAME`, `IMVU_PASSWORD` and `IMVU_ROOMS` in **Startup → Server Configuration**, or put them in a `.env` file in the server root. Add `BOT_ADMINS`, `BOT_GREETING` or `BOT_PREFIX` if you use them. The start file is `index.js`. The server installs the packages in `package.json` by itself. The bot reads `.env` itself, because `node index.js` does not load it. A value in the panel wins over the same value in `.env`.
4. Start the server and read the console. `Ready.` means the bot is in its rooms.

Watch the CPU graph. The free plan has 512 MB RAM, and Wispbyte stops a server when its average CPU load stays above about 15%. A chat bot is light, but many rooms or a very busy room can go over. Remove rooms if the number stays high.

Log in to the Wispbyte panel at least once every 14 days. Without a login the server counts as inactive.

## Note

IMVU rate-limits chat. An account that floods can be flagged. This bot keeps the library's limits: 3 lines per 5 seconds per room, 20 lines per 10 seconds per account. Keep the bot polite and do not use it to spam.
