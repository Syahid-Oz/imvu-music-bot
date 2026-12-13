/**
 * Connection check for a real IMVU account.
 *
 * Logs in, joins the configured room, prints the account, room and radio status,
 * sends one test message, leaves the room and exits.
 *
 * Run: npm run check-imvu
 * Needs IMVU_USERNAME, IMVU_PASSWORD and IMVU_ROOM_ID in the environment (or .env).
 * This script reads the radio but does not change it.
 */
import { Bot } from '@imvu/bot';
import { Client } from '@imvu/client';
import { REST } from '@imvu/rest';
import { config } from '../config.js';

const HARD_TIMEOUT_MS = 90_000;

function line(label: string, value: unknown): void {
  console.log(`${label.padEnd(12)} ${value === '' || value === null || value === undefined ? '-' : String(value)}`);
}

function fail(message: string): never {
  console.error(`\n[FAIL] ${message}`);
  process.exit(1);
}

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

async function main(): Promise<void> {
  const username = config.imvu.username;
  const password = config.imvu.password;
  const roomId = config.imvu.roomId;

  if (!username || !password) {
    fail('IMVU_USERNAME and IMVU_PASSWORD are not set. Put them in .env or the environment.');
  }
  if (!roomId) {
    fail('IMVU_ROOM_ID is not set. Use the classic room id from the room URL, for example 12345678-1.');
  }

  const timeout = setTimeout(() => {
    console.error(`\n[FAIL] The check did not finish in ${HARD_TIMEOUT_MS / 1000} seconds.`);
    process.exit(1);
  }, HARD_TIMEOUT_MS);
  timeout.unref();

  console.log('IMVU connection check');
  console.log('=====================');
  line('account', username);
  line('room', roomId);
  console.log('');

  const rest = new REST({ cookiePath: config.imvu.cookiePath });
  const client = new Client(rest);
  let bot: Bot | null = null;

  try {
    console.log('1. Logging in...');
    await client.login(username, password);
    const user = client.account.user;
    console.log('   Login OK.');
    console.log('');
    console.log('Account');
    line('  username', user.username);
    line('  userId', user.id);
    line('  display', user.displayName || user.username);
    line('  avatar', user.avatarImage || 'no image');
    console.log('');

    bot = new Bot({
      client,
      prefix: config.imvu.prefix,
      admins: [user.id],
      help: false,
      ims: false,
      rejoin: false,
      rateLimit: { messages: 4, perMs: 5_000 },
      globalRateLimit: { messages: 20, perMs: 10_000 },
    });

    const joined = new Promise<string>((resolve) => {
      bot?.once('roomJoin', (room) => resolve(room.id));
    });

    console.log('2. Joining the room...');
    const botRoom = await bot.join(roomId);
    if (!bot.rooms.has(roomId)) {
      fail('The join call returned, but the bot is not in the room.');
    }
    // The chat session sends its join before `bot.join()` resolves. This is a short,
    // best-effort wait for the room event, not a requirement.
    await Promise.race([joined, new Promise((resolve) => setTimeout(resolve, 5_000))]);
    console.log('   Join OK.');
    console.log('');

    const room = botRoom.room;
    console.log('Room');
    line('  name', room.name);
    line('  id', botRoom.id);
    line('  owner', room.ownerUsername);
    line('  people', `${room.occupancy} / ${room.capacity}`);
    line('  type', room.type);
    line('  privacy', room.privacy);
    line('  participants', botRoom.participants.size);
    console.log('');

    console.log('Radio');
    let radioError: string | null = null;
    try {
      const radio = await room.radio();
      if (!radio) {
        line('  supported', 'no');
        line('  detail', 'This room has no radio (media experience).');
      } else {
        line('  supported', 'yes');
        line('  provider', radio.provider);
        line('  on air', radio.playing ? 'yes' : 'no');
        line('  status', radio.status);
        line('  station', radio.stationUrl || 'no station set');
        line('  station name', radio.stationName || '(empty)');
      }
    } catch (error) {
      radioError = error instanceof Error ? error.message : String(error);
      line('  supported', 'unknown');
      line('  detail', radioError);
    }
    line('  control rights', 'not tested (this script does not change the radio)');
    console.log('');

    console.log('3. Sending one test message...');
    const message = `Connection test from the room assistant at ${new Date().toISOString()}. If you can read this, chat works.`;
    await botRoom.say(message);
    console.log(`   Sent: ${message}`);
    console.log('   Check the IMVU room window: the account must show this line.');
    console.log('');

    console.log('Result: login, room join and test message all succeeded.');
    if (radioError) {
      console.log(`Radio could not be read: ${radioError}`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('');
    console.error(`[FAIL] ${message}`);
    if (/CHAT_PARTICIPANT-002/.test(message)) {
      console.error('The room is full. Try again later, or use another room.');
    } else if (/private/i.test(message)) {
      console.error('The room is private, or this account is not allowed in.');
    } else if (/chat|audience|hangout/i.test(message)) {
      console.error('This looks like a live (audience) room. Use a classic room with chat.');
    } else if (/login|password|credential|auth/i.test(message)) {
      console.error('Check IMVU_USERNAME and IMVU_PASSWORD. IMVU may ask for a captcha or a new login check.');
    }
    if (bot) {
      try {
        await bot.stop();
      } catch {
        // The login or join already failed; stopping is best effort.
      }
    }
    process.exit(1);
  }

  console.log('');
  console.log('4. Leaving the room...');
  try {
    if (bot) await bot.stop();
    console.log('   Left. Bye.');
  } catch (error) {
    console.error(`   Could not leave cleanly: ${text(error instanceof Error ? error.message : error)}`);
  }
  process.exit(0);
}

void main();
