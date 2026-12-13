# Run on Wispbyte

This guide sets up the assistant on a Wispbyte Node.js server. Use the free plan
or a paid plan. The free plan gives **one port**, so the dashboard and the MP3
stream share it.

## What works and what does not

| Feature | On Wispbyte |
| --- | --- |
| Dashboard | Yes, on the server address and port |
| IMVU login and room chat | Yes |
| Welcome messages, commands, AI chat | Yes |
| Room radio with your stream | Yes, if the subdomain gives HTTPS |
| MP3 stream | Yes, on the same port as the dashboard |
| Local MP3 files | Yes, upload them with the Files page |
| Direct MP3/radio URLs | Yes |
| YouTube links and search | Yes, the bot downloads `yt-dlp` once on first use |

IMVU only plays an **HTTPS** stream. The raw server address is HTTP. Use the
Wispbyte **Subdomains** page (beta) to get an HTTPS address for the server. If
HTTPS does not work for your server, leave music in local mode. The bot still
runs, but visitors will not hear audio.

## 1. Make the server

1. Sign in at <https://wispbyte.com/client>.
2. Create a server.
3. Pick the **Node.js** image. Pick Node.js 22 if the panel asks for a version.
4. Wait until the server status is Active.

## 2. Upload the project

1. Open your server, then open **Files**.
2. Upload `imvu-room-assistant-wispbyte.zip`.
3. Use **Unarchive** on the zip.
4. Make sure `package.json` is in the server root (`/home/container`), not in a
   subfolder. If the files are in a folder, select all of them and move them to
   the root.

Do not upload `node_modules`, `data`, or your local `.env`.

## 3. Check the startup file

The panel starts **`index.js`** in the server root. This project has that file.
It installs packages, builds the TypeScript code, then starts the bot. Leave the
startup file as `index.js`.

On the **Startup** page:

1. Press **Reset to Default** and save. A custom startup command may not use the
   startup file, and then the file field does nothing.
2. Clear the **Startup file** (`JS_FILE`) field and type `index.js`.
3. Press **Ctrl+S** to save.
4. Restart the server.

The default command ends with `node /home/container/${JS_FILE}`. If your command
does not contain `${JS_FILE}`, the panel ignores the file you pick.

Do not set the startup file to `dist/index.js` or to a file inside `dist`. Use
`index.js` in the root only.

If the console says `Cannot find module '/home/container/dist/...'`, the `dist`
folder on the server is not complete. Do this:

1. Open **Files**, select the `dist` folder and delete it.
2. Open **Startup** → **Server Configuration** and add `FORCE_BUILD=1`.
3. Restart the server. `index.js` then compiles `src/` again on every start.

You can remove `FORCE_BUILD=1` after one good start, because the new build is
saved in `dist`.

`start-wispbyte.sh` is an optional alternative. Use it only if your panel lets
you set a shell command:

```bash
bash /home/container/start-wispbyte.sh
```

## 4. Set environment variables

Open **Startup** → **Server Configuration** and add these values:

```ini
NODE_ENV=production
SESSION_SECRET=<long random string, 32 or more characters>
ADMIN_PASSWORD=<dashboard password>

IMVU_USERNAME=<bot account username>
IMVU_PASSWORD=<bot account password>
IMVU_ROOM_ID=<room id, for example 12345678-1>
IMVU_OWNER_ID=<your IMVU user id>
BOT_NAME=Aria

# One port only: serve the MP3 stream on the dashboard port.
MUSIC_STREAM_SHARED_PORT=true
MUSIC_STREAM_TOKEN=<long random string>
```

Find the allocated port in the console side panel under **Address**. The app
reads `SERVER_PORT` when the panel sets it. If the panel does not set it, add:

```ini
PORT=<the port from the Address field>
```

Do not set `HOST`. The app listens on `0.0.0.0` by default.

## 5. Start and open the dashboard

1. Start the server from **Console**.
2. Watch the log. You should see the build finish and `Dashboard listening on`.
3. Open `http://<server address>:<port>`.
4. Sign in with `ADMIN_USERNAME` (default `admin`) and `ADMIN_PASSWORD`.

## 6. Get HTTPS for the radio

1. Open **Subdomains** in the server sidebar.
2. Add a subdomain, for example `my-room-bot`.
3. Wait for the status **Active**.
4. Test it in a browser: `https://my-room-bot.wispbyte.app`.
5. Add these variables on **Startup**:

```ini
PUBLIC_BASE_URL=https://my-room-bot.wispbyte.app
MUSIC_PUBLIC_STREAM_URL=https://my-room-bot.wispbyte.app
```

6. Restart the server.

`MUSIC_PUBLIC_STREAM_URL` can be the origin or the full stream path. The app adds
`/stream/<token>.mp3` when the value is an origin.

Check the dashboard **Music Player** page. The status must say the stream URL is
public and HTTPS before the radio can work. Then press **Push to radio**. The
room radio must be On Air and must show your stream URL. If it does not, the bot
reports that visitors cannot hear audio. It never claims success without this.

## 7. Test the IMVU connection

The panel has no SSH. Use the dashboard **IMVU Connection** page and **Logs**
page to check the login and room join.

For a full check, run the script on your own computer with the same values:

```bash
npm install
npm run check-imvu
```

## Ports and the radio

The free plan gives one port. With `MUSIC_STREAM_SHARED_PORT=true`, the stream is
served at:

```
https://<subdomain>/stream/<MUSIC_STREAM_TOKEN>.mp3
```

The dashboard and the stream use the same port, so no extra allocation is
needed. Do not set `MUSIC_STREAM_PORT` on Wispbyte.

## Tools

The first start takes longer because `index.js` runs `npm install` and the
build. Later starts use the existing `dist` folder and need no build, unless you
set `FORCE_BUILD=1`.

The project uses Node.js 22 or newer. The Wispbyte image may run Node.js 26.
That is fine. Packages with native code need their install scripts. The
`allowScripts` field in `package.json` allows the three packages this project
needs (`better-sqlite3`, the FFmpeg package and `esbuild`).

The project includes an npm FFmpeg package as an optional dependency, because
the Node.js image may not have FFmpeg. If music fails with `ffmpeg was not
found`:

1. Open **Startup** → **Additional Node.js Packages**.
2. Add `@ffmpeg-installer/ffmpeg`.
3. Restart the server.

YouTube links and song names need `yt-dlp`. The panel gives no SSH, so the bot
downloads the stand-alone `yt-dlp` file itself on the first such request. It is
kept in `data/bin`, so later requests are fast. The first lookup can take about
one minute. Add `YTDLP_AUTO_INSTALL=false` to turn this off.

YouTube often blocks server addresses with a "Sign in to confirm you're not a
bot" message. When that happens, the bot searches **SoundCloud** instead and the
track still plays. Song names and search terms therefore work without cookies.
YouTube links themselves need cookies: export `cookies.txt` from a signed-in
browser, upload it with **Files**, and set
`YTDLP_COOKIES_FILE=/home/container/cookies.txt`.

Direct MP3 URLs and uploaded MP3 files never need yt-dlp at all.

## Updates

1. Upload the new files with **Files** or SFTP.
2. Restart the server. The startup script rebuilds the project.
3. Keep the `data` folder. It holds the database, sessions and IMVU cookies.

## Problems

| Problem | Fix |
| --- | --- |
| `Startup file not found` | Set the startup file to `index.js`, and press **Reset to Default** first if you edited the startup command. Upload the files to the root (`/home/container`), not a subfolder |
| Panel runs a file inside `dist` | Clear the startup file, type `index.js`, save, then restart. The panel keeps the old value until you save |
| `Cannot find module dist/index.js` | Restart the server; `index.js` builds the project. If it still fails, read the `npm run build` error in the console |
| `Cannot find module '/home/container/dist/...'` | The `dist` folder is incomplete. Delete `dist`, set `FORCE_BUILD=1`, then restart |
| `Could not locate the bindings file` for `better-sqlite3` | The panel blocked the install script. `package.json` now has `allowScripts` for it. Restart; if it still fails, add `npm install-scripts approve better-sqlite3` before the node command in the startup command |
| `better-sqlite3` install error | Use the Node.js 22 image and restart; the log shows why the native build failed |
| Dashboard does not load | Check the Address port and set `PORT` to the same value; the app must listen on `0.0.0.0` |
| `ffmpeg was not found` | Add the FFmpeg npm package (see Tools) |
| Radio push says HTTPS is required | Create the subdomain and set `MUSIC_PUBLIC_STREAM_URL` with `https://` |
| Radio push says no rights | The IMVU account must own or moderate the room |
| Bot is offline | Check `IMVU_USERNAME`, `IMVU_PASSWORD`, `IMVU_ROOM_ID`; IMVU may ask for a captcha or a login check |
| Server stops when idle | The free plan needs a login at least once every two weeks |

More help: [TROUBLESHOOTING.md](TROUBLESHOOTING.md) and the
[Wispbyte knowledge base](https://wispbyte.com/kb).
