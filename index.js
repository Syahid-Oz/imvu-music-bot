/**
 * An IMVU chat bot built on @imvu/bot.
 *
 * Run it:
 *   npm start -- 123456-1 654321-2     (room ids from the room URL)
 *   npm start -- --managed             (every room the account moderates)
 *   npm start -- --ims                 (IMs only)
 *
 * Settings come from .env (see .env.example) or from the environment.
 * Use a dedicated account for the bot, never your main account.
 */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Bot } from '@imvu/bot';
import { Client } from '@imvu/client';
import { MAX_REQUESTS, cleanSettings, cooldownLeft, parseEnv, streamUrl } from './lib.js';

const EIGHT_BALL = [
  'Yes.', 'No.', 'Maybe.', 'Ask again later.', 'Most likely.',
  'Not now.', 'I would not count on it.', 'Without a doubt.', 'Very doubtful.'
];

const list = (value) =>
  (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
const nameOf = (user) => user?.displayName || user?.username || 'someone';
const describeRadio = (radio) => {
  const state = radio.playing ? 'On Air' : 'off';
  if (!radio.stationUrl) return `The radio is ${state}. No station is set.`;
  return `The radio is ${state}: ${radio.stationName ? `${radio.stationName} — ` : ''}${radio.stationUrl}`;
};
const pick = (items) => items[Math.floor(Math.random() * items.length)];
/** Set one value in the saved settings. Returns an error message, or null on success. */
async function saveSetting(map, key, value) {
  const had = key in map;
  const previous = map[key];
  map[key] = value;
  try {
    await saveSettings();
    return null;
  } catch (error) {
    if (had) map[key] = previous;
    else delete map[key];
    return error.message;
  }
}
async function playRequest(room, url) {
  const radio = await room.room.radio();
  if (!radio) throw new Error('this room has no radio');
  await radio.setStation(url);
  await radio.start();
}
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

// Some hosts start the bot with `node index.js`, which does not read .env.
// Read it here so the file works the same as `npm start`. Real environment
// values win, so a host panel still overrides the file.
async function loadDotEnv() {
  const path = fileURLToPath(new URL('./.env', import.meta.url));
  try {
    const file = parseEnv(await readFile(path, 'utf8'));
    for (const [key, value] of Object.entries(file)) {
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`Could not read .env: ${error.message}`);
  }
}
await loadDotEnv();

const username = process.env.IMVU_USERNAME;
const password = process.env.IMVU_PASSWORD ?? '';
const prefix = process.env.BOT_PREFIX || '!';
const admins = list(process.env.BOT_ADMINS);
const greeting = (process.env.BOT_GREETING ?? 'Welcome, {name}! Type {prefix}help to see my commands.').trim();
const settingsPath = fileURLToPath(new URL('./settings.json', import.meta.url));
const settings = await loadSettings();
const lastRequest = new Map();
const args = process.argv.slice(2);
const flags = new Set(args.filter((arg) => arg.startsWith('--')));
const argRooms = args.filter((arg) => !arg.startsWith('--'));
const envRooms = list(process.env.IMVU_ROOMS);
const imsOnly = flags.has('--ims');
const needsRooms = !imsOnly && !flags.has('--managed') && argRooms.length === 0 && envRooms.length === 0;

if (!username) {
  fail(
    'IMVU_USERNAME is not set. Put it in .env next to index.js, or in the host panel, and restart.'
  );
}
if (needsRooms) fail('No rooms. Give room ids, set IMVU_ROOMS, or pass --managed or --ims.');

const client = new Client();
console.log(`Logging in as ${username}…`);
try {
  await client.login(username, password);
} catch (error) {
  fail(`Login failed: ${error.message}\nCheck IMVU_USERNAME and IMVU_PASSWORD. The account must log in on imvu.com.`);
}

const ownCid = String(client.account.user.id);
const bot = new Bot({ client, admins, prefix });

bot.command('ping', { description: 'Check that the bot is awake.' }, (ctx) => ctx.reply('pong'));

bot.command('8ball', { description: 'Ask the magic 8-ball.', usage: '<question>', cooldown: 10_000 }, (ctx) =>
  ctx.argText
    ? ctx.reply(`${nameOf(ctx.author)}: ${pick(EIGHT_BALL)}`)
    : ctx.reply(`Usage: ${prefix}8ball <question>`)
);

bot.command(
  'boot',
  { description: 'Boot someone from the room.', usage: '<cid>', permission: 'moderator', sources: ['room'] },
  async (ctx) => {
    const target = ctx.args[0];
    if (!target || !/^\d+$/.test(target)) return ctx.reply(`Usage: ${prefix}boot <cid>`);
    if (target === String(ctx.author.id)) return ctx.reply('I will not boot you.');
    if ((await ctx.source.roleOf(target)) !== 'everyone') return ctx.reply('I will not boot room staff.');
    await ctx.source.boot(target);
    return ctx.reply(`Booted ${target}.`);
  }
);

bot.command(
  'greet',
  {
    description: 'Turn the join greeting on or off in this room.',
    usage: '[on | off]',
    permission: 'admin',
    sources: ['room']
  },
  async (ctx) => {
    const roomId = ctx.source.id;
    const isOn = () => Boolean(greeting) && settings.greeting[roomId] !== false;
    const value = (ctx.args[0] ?? '').toLowerCase();

    if (!value) {
      if (!greeting) return ctx.reply('The greeting text is empty, so greetings are off everywhere. Set BOT_GREETING in .env.');
      return ctx.reply(`Greeting is ${isOn() ? 'on' : 'off'} in this room.`);
    }
    if (value !== 'on' && value !== 'off') return ctx.reply(`Usage: ${prefix}greet [on | off]`);
    if (value === 'on' && !greeting) return ctx.reply('The greeting text is empty. Set BOT_GREETING in .env first.');

    const error = await saveSetting(settings.greeting, roomId, value === 'on');
    if (error) return ctx.reply(`Could not save the setting: ${error}`);
    return ctx.reply(`Greeting is now ${value} in this room.`);
  }
);

bot.command(
  'radio',
  {
    description: 'Show or control the room radio.',
    usage: '[start | stop | set <url> | link]',
    permission: 'moderator',
    sources: ['room']
  },
  async (ctx) => {
    const radio = await ctx.source.room.radio();
    if (!radio) return ctx.reply('This room has no radio.');

    const action = (ctx.args[0] ?? 'status').toLowerCase();
    if (!['status', 'start', 'stop', 'set', 'link'].includes(action)) {
      return ctx.reply(`Usage: ${prefix}radio [start | stop | set <url> | link]`);
    }

    // The bare link, so it is easy to copy into IMVU's radio setup.
    if (action === 'link') {
      return ctx.reply(radio.stationUrl || `No station is set. Use ${prefix}radio set <url>.`);
    }

    let url;
    if (action === 'set') {
      if (!ctx.args[1]) return ctx.reply(`Usage: ${prefix}radio set <url>`);
      const checked = streamUrl(ctx.args[1]);
      if (checked.error) return ctx.reply(checked.error);
      url = checked.url;
    }

    try {
      if (action === 'start') await radio.start();
      if (action === 'stop') await radio.stop();
      if (action === 'set') await radio.setStation(url);
    } catch (error) {
      return ctx.reply(`Could not change the radio: ${error.message}`);
    }

    if (action === 'stop') return ctx.reply('Radio is off.');
    return ctx.reply(describeRadio(radio));
  }
);

bot.command(
  'request',
  {
    description: 'Ask for a stream, or manage the request queue in this room.',
    usage: '[<stream url> | next | clear | mods [on | off]]',
    sources: ['room']
  },
  async (ctx) => {
    const roomId = ctx.source.id;
    const queue = settings.requests[roomId] ?? [];
    const action = (ctx.args[0] ?? '').toLowerCase();
    const modsOnly = settings.requestMods[roomId] === true;
    const mode = modsOnly ? 'moderator-only' : 'open to everyone';

    if (!action) {
      if (queue.length === 0) return ctx.reply(`No requests are queued. Requests are ${mode} in this room.`);
      const shown = queue.slice(0, 3).map((item, index) => `${index + 1}. ${item.url} (${item.by})`).join(', ');
      return ctx.reply(`Requests are ${mode}. ${queue.length} queued: ${shown}`);
    }

    if (action === 'mods') {
      if (ctx.role !== 'admin') return ctx.reply('Only a bot admin can change this.');
      const value = (ctx.args[1] ?? '').toLowerCase();
      if (!value) return ctx.reply(`Requests are ${mode} in this room.`);
      if (value !== 'on' && value !== 'off') return ctx.reply(`Usage: ${prefix}request mods [on | off]`);
      const error = await saveSetting(settings.requestMods, roomId, value === 'on');
      if (error) return ctx.reply(`Could not save the setting: ${error}`);
      return ctx.reply(`Requests are now ${value === 'on' ? 'moderator-only' : 'open to everyone'} in this room.`);
    }

    if (action === 'next' || action === 'clear') {
      if (ctx.role === 'everyone') return ctx.reply(`Only room staff can use ${prefix}request ${action}.`);
      const [item] = queue;
      if (!item) return ctx.reply('No requests are queued.');
      if (action === 'next') {
        try {
          await playRequest(ctx.source, item.url);
        } catch (error) {
          return ctx.reply(`Could not start that request: ${error.message}`);
        }
      }
      const error = await saveSetting(settings.requests, roomId, action === 'clear' ? [] : queue.slice(1));
      if (error) return ctx.reply(`Could not save the queue: ${error}`);
      return ctx.reply(action === 'clear' ? `Cleared ${queue.length} request(s).` : `Now playing the request from ${item.by}.`);
    }

    // A new request. The first argument is the stream URL.
    if (modsOnly && ctx.role === 'everyone') return ctx.reply('Requests are moderator-only in this room.');
    if (queue.length >= MAX_REQUESTS) {
      return ctx.reply(`The request queue is full (${MAX_REQUESTS}). A moderator can run ${prefix}request clear.`);
    }

    const key = `${roomId}:${ctx.author.id}`;
    const wait = cooldownLeft(lastRequest.get(key), Date.now());
    if (wait > 0) return ctx.reply(`Wait ${Math.ceil(wait / 1000)} seconds before your next request.`);

    const checked = streamUrl(ctx.args[0]);
    if (checked.error) return ctx.reply(checked.error);

    const item = { url: checked.url, by: nameOf(ctx.author) };
    const startsNow = queue.length === 0;
    const error = await saveSetting(settings.requests, roomId, [...queue, item]);
    if (error) return ctx.reply(`Could not save the request: ${error}`);
    lastRequest.set(key, Date.now());

    if (!startsNow) {
      return ctx.reply(`Queued behind ${queue.length} request(s). A moderator can run ${prefix}request next.`);
    }

    try {
      await playRequest(ctx.source, item.url);
    } catch (error) {
      return ctx.reply(`Saved your request, but the radio did not take it: ${error.message}`);
    }
    return ctx.reply(`Now playing the request from ${item.by}: ${item.url}`);
  }
);

bot.on('roomJoin', (room) => console.log(`Joined "${room.name}" (${room.id}), ${room.participants.size} present.`));
bot.on('roomRejoin', (room) => console.log(`Rejoined "${room.name}".`));
bot.on('roomLeave', (room, reason) => console.log(`Left "${room.name}": ${reason}.`));
bot.on('booted', (room, by) => console.log(`Booted from "${room.name}" by ${by}.`));

bot.on('participantJoin', (participant, room) => {
  if (String(participant.userId) === ownCid) return;
  if (!greeting || settings.greeting[room.id] === false) return;
  const text = greeting.replaceAll('{name}', nameOf(participant.user)).replaceAll('{prefix}', prefix);
  room.say(text).catch((error) => console.error(`Greeting failed in "${room.name}": ${error.message}`));
});

bot.on('denied', (ctx) =>
  console.log(`Denied ${ctx.command} for ${nameOf(ctx.author)} in ${ctx.source.name}.`)
);
bot.on('commandError', (error, ctx) => console.error(`Command ${ctx.command} failed: ${error.message}`));
bot.on('error', (error, source) => console.error(`Error${source ? ` in ${source.name}` : ''}: ${error.message}`));

await bot.start();

const roomTargets = flags.has('--managed') ? await managedRooms() : argRooms.length > 0 ? argRooms : envRooms;
if (roomTargets.length > 0) {
  const { joined, failed } = await bot.joinAll(roomTargets);
  console.log(`Joined ${joined.length} of ${roomTargets.length} room(s).`);
  for (const { target } of failed) console.log(`Could not join ${typeof target === 'string' ? target : target.id}.`);
}
console.log(`Ready. Prefix is "${prefix}". Press Ctrl+C to stop.`);

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  console.log('Stopping…');
  bot.stop().then(
    () => process.exit(0),
    (error) => fail(`Stop failed: ${error.message}`)
  );
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

async function loadSettings() {
  try {
    return cleanSettings(JSON.parse(await readFile(settingsPath, 'utf8')));
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`Could not read ${settingsPath}: ${error.message}. Starting with default settings.`);
    return cleanSettings(null);
  }
}

// One write at a time, so two quick changes cannot interleave.
let writeQueue = Promise.resolve();
function saveSettings() {
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    const temp = `${settingsPath}.tmp`;
    await writeFile(temp, `${JSON.stringify(settings, null, 2)}\n`);
    await rename(temp, settingsPath);
  });
  return writeQueue;
}

async function managedRooms() {
  const ids = [];
  try {
    for await (const room of client.account.rooms.managed()) ids.push(room.id);
  } catch (error) {
    console.error(`Could not list managed rooms: ${error.message}`);
  }
  return ids;
}
