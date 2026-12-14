import type { Bot, CommandContext, Role } from '@imvu/bot';
import { logger } from '../logger.js';
import { settings } from '../settings.js';
import { getDb } from '../db/index.js';
import { PositionsRepo } from '../db/repositories.js';
import type { ImvuConnection } from './connection.js';
import type { MusicService } from '../music/service.js';

const ROLE_ORDER: Role[] = ['everyone', 'moderator', 'owner', 'admin'];
const ROLE_RANK: Record<Role, number> = { everyone: 0, moderator: 1, owner: 2, admin: 3 };
const positionsRepo = new PositionsRepo();
const roleOverrides = new Map<string, Role>();
let rolesLoaded = false;

export function loadCommandRoles(): void {
  const rows = getDb().prepare('SELECT command, role FROM command_permissions').all() as Array<{ command: string; role: string }>;
  roleOverrides.clear();
  for (const row of rows) {
    if (ROLE_ORDER.includes(row.role as Role)) roleOverrides.set(row.command, row.role as Role);
  }
  rolesLoaded = true;
}

export function commandRole(command: string): Role {
  if (!rolesLoaded) loadCommandRoles();
  return roleOverrides.get(command) ?? 'everyone';
}

export function setCommandRole(command: string, role: Role): void {
  if (!ROLE_ORDER.includes(role)) throw new Error(`Unknown role: ${role}`);
  getDb()
    .prepare(
      `INSERT INTO command_permissions (command, role) VALUES (?, ?)
       ON CONFLICT(command) DO UPDATE SET role = excluded.role`,
    )
    .run(command, role);
  roleOverrides.set(command, role);
}

export function commandRoles(): Array<{ command: string; role: Role }> {
  if (!rolesLoaded) loadCommandRoles();
  return [...roleOverrides.entries()].map(([command, role]) => ({ command, role })).sort((a, b) => a.command.localeCompare(b.command));
}

/**
 * Decide whether a role may run a command in a given source.
 * IMs have no room roles: in a one-to-one IM, everyone can use commands that need
 * `everyone` or `moderator`. Owner and admin commands stay protected.
 * Group IMs and rooms use the real role hierarchy.
 */
export function canRunCommand(
  command: string,
  role: Role,
  source: { type: 'room' | 'conversation'; group?: boolean },
): boolean {
  if (role === 'admin') return true;
  const required = commandRole(command);
  if (source.type === 'conversation' && !source.group) {
    return ROLE_RANK[required] <= ROLE_RANK.moderator;
  }
  return ROLE_RANK[role] >= ROLE_RANK[required];
}

function permissionFor(command: string) {
  return (ctx: CommandContext): boolean => canRunCommand(command, ctx.role, ctx.source);
}

function clip(text: string, max = 400): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

interface Deps {
  imvu: ImvuConnection;
  music: MusicService;
}

export function registerCommands(bot: Bot, deps: Deps): void {
  const { imvu, music } = deps;
  const player = music.player;

  const define = (
    name: string,
    description: string,
    usage: string,
    handler: (ctx: CommandContext) => Promise<void> | void,
  ) => {
    bot.command(name, { description, usage, permission: permissionFor(name), cooldown: name === 'help' ? 5_000 : 0 }, handler);
  };

  define('help', 'List the commands you can use', '', async (ctx) => {
    const canUse = (command: string) => canRunCommand(command, ctx.role, ctx.source);
    const publicCmds = ['about', 'status', 'here', 'userinfo', 'welcome', 'queue', 'nowplaying'];
    const controlCmds = ['play', 'pause', 'resume', 'skip', 'stop', 'volume', 'shuffle', 'repeat'];
    const ownerCmds = ['ai', 'radio', 'position', 'setposition', 'resetposition'];
    const parts = [publicCmds.filter(canUse).map((c) => `${settings.prefix()}${c}`).join(' ')];
    const controls = controlCmds.filter(canUse);
    if (controls.length) parts.push(`Music: ${controls.map((c) => `${settings.prefix()}${c}`).join(' ')}`);
    const owners = ownerCmds.filter(canUse);
    if (owners.length) parts.push(`Owner: ${owners.map((c) => `${settings.prefix()}${c}`).join(' ')}`);
    await ctx.reply(clip(`${settings.botName()} commands — ${parts.join(' | ')}`, 420));
  });

  define('about', 'About this bot', '', async (ctx) => {
    await ctx.reply(
      clip(
        `${settings.botName()} is a self-hosted IMVU room assistant: it welcomes visitors, chats with AI and plays music through the room radio.`,
      ),
    );
  });

  define('status', 'Show bot status', '', async (ctx) => {
    const np = player.nowPlaying();
    const track = np.track ? `${np.track.title}${np.track.artist ? ` — ${np.track.artist}` : ''}` : 'nothing';
    await ctx.reply(
      clip(
        `${imvu.isOnline() ? 'Online' : 'Offline'} in ${imvu.roomInfo?.name || settings.roomName() || 'no room'} · ` +
          `${imvu.participants().length} here · AI ${settings.aiEnabled() ? 'on' : 'off'} · Music ${np.state} (${track}) · ` +
          `Queue ${np.queueLength}`,
      ),
    );
  });

  define('here', 'List who is in the room', '', async (ctx) => {
    const people = imvu.participants();
    if (people.length === 0) {
      await ctx.reply('No one is listed in the room right now.');
      return;
    }
    const names = people.slice(0, 12).map((p) => p.displayName || p.username || p.userId);
    await ctx.reply(clip(`${people.length} here: ${names.join(', ')}${people.length > 12 ? '…' : ''}`, 420));
  });

  define('userinfo', 'Show a visitor profile', '<name>', async (ctx) => {
    const query = ctx.argText.trim().toLowerCase();
    const people = imvu.participants();
    const target = query
      ? people.find((p) =>
          [p.displayName, p.username, p.userId].some((value) => value.toLowerCase().includes(query)),
        )
      : people.find((p) => p.userId === ctx.author.id);
    if (!target) {
      await ctx.reply(
        query ? `No one matching "${clip(query, 40)}" is in the room.` : `Usage: ${settings.prefix()}userinfo <name>`,
      );
      return;
    }
    await ctx.reply(
      clip(
        `${target.displayName || target.username} (@${target.username || 'unknown'}) · id ${target.userId} · ` +
          `${target.seatNumber !== null ? `seat ${target.seatNumber}` : 'standing'} · ` +
          `${target.joinedAt ? `joined ${target.joinedAt.slice(11, 16)} UTC` : 'join time unknown'}`,
        400,
      ),
    );
  });

  define('radio', 'Read or control the IMVU room radio', 'status|on|off', async (ctx) => {
    const arg = (ctx.args[0] || 'status').toLowerCase();
    try {
      if (arg === 'on') {
        await imvu.startRadio();
        await ctx.reply('Room radio started.');
        return;
      }
      if (arg === 'off') {
        await imvu.stopRadio();
        await ctx.reply('Room radio stopped.');
        return;
      }
      const radio = await imvu.refreshRadio();
      if (!radio.supported) {
        await ctx.reply(`This room has no radio. ${radio.lastError || ''}`.trim());
        return;
      }
      await ctx.reply(
        clip(
          `Radio ${radio.playing ? 'playing' : 'stopped'}${radio.stationName ? ` · ${radio.stationName}` : ''}` +
            `${imvu.radioPermission.canControl ? '' : ' · bot has no control rights'}`,
        ),
      );
    } catch (error) {
      await ctx.reply(clip(`Radio error: ${error instanceof Error ? error.message : String(error)}`, 300));
    }
  });

  define('welcome', 'Welcome system status', '', async (ctx) => {
    await ctx.reply(
      clip(
        settings.welcomeEnabled()
          ? `Welcome messages are on (${settings.welcomeLanguage()}, ${settings.welcomeCooldownMinutes()} min cooldown per visitor).`
          : 'Welcome messages are off.',
      ),
    );
  });

  define('ai', 'Turn the AI assistant on or off', 'on|off', async (ctx) => {
    const arg = (ctx.args[0] || '').toLowerCase();
    if (arg !== 'on' && arg !== 'off') {
      await ctx.reply(`Usage: ${settings.prefix()}ai on|off`);
      return;
    }
    settings.update({ 'ai.enabled': arg === 'on' });
    await ctx.reply(arg === 'on' ? 'AI chat is now on.' : 'AI chat is now off.');
  });

  define('play', 'Queue a song or stream', '<title|url>', async (ctx) => {
    const query = ctx.argText.trim();
    if (!query) {
      await ctx.reply(`Usage: ${settings.prefix()}play <song name or URL>`);
      return;
    }
    await ctx.reply(`Looking up “${clip(query, 60)}”…`);
    try {
      const item = await player.enqueue(query, ctx.author.displayName || ctx.author.username);
      if (player.state !== 'playing') await player.play();
      await imvu.say(`Queued: ${clip(item.title || item.input, 100)}`);
      void music.syncRadio();
    } catch (error) {
      await ctx.reply(clip(`Could not queue that: ${error instanceof Error ? error.message : String(error)}`, 300));
    }
  });

  define('pause', 'Pause music', '', async (ctx) => {
    await player.pause();
    await ctx.reply(player.state === 'paused' ? 'Paused.' : 'Nothing is playing.');
  });

  define('resume', 'Resume music', '', async (ctx) => {
    await player.resume();
    await ctx.reply(player.state === 'playing' ? 'Resumed.' : 'Nothing to resume.');
  });

  define('skip', 'Skip the current track', '', async (ctx) => {
    if (!player.current) {
      await ctx.reply('Nothing is playing.');
      return;
    }
    await player.skip();
    const next = player.current?.title;
    await ctx.reply(next ? `Skipped. Now playing: ${clip(next, 80)}` : 'Skipped. Queue is empty.');
  });

  define('stop', 'Stop music and clear the queue', '', async (ctx) => {
    await player.stop(true);
    await ctx.reply('Music stopped and queue cleared.');
  });

  define('queue', 'Show the music queue', '', async (ctx) => {
    const items = player.pendingQueue();
    if (items.length === 0) {
      await ctx.reply('The queue is empty.');
      return;
    }
    const lines = items.slice(0, 6).map((item, index) => `${index + 1}. ${clip(item.title || item.input, 50)}`);
    await ctx.reply(clip(`Queue (${items.length}/${player.maxQueue}): ${lines.join(' · ')}`, 420));
  });

  define('nowplaying', 'Show the current track', '', async (ctx) => {
    const np = player.nowPlaying();
    if (!np.track) {
      await ctx.reply('Nothing is playing.');
      return;
    }
    const minutes = Math.floor(np.positionMs / 60_000);
    const seconds = Math.floor((np.positionMs % 60_000) / 1000);
    await ctx.reply(
      clip(
        `Now playing: ${np.track.title}${np.track.artist ? ` — ${np.track.artist}` : ''} [${np.state}] ${minutes}:${String(seconds).padStart(2, '0')} · volume ${np.volume}%`,
      ),
    );
  });

  define('volume', 'Set music volume', '<0-200>', async (ctx) => {
    const value = Number(ctx.args[0]);
    if (!Number.isFinite(value) || value < 0 || value > 200) {
      await ctx.reply(`Usage: ${settings.prefix()}volume <0-200>`);
      return;
    }
    const volume = await player.setVolume(value);
    await ctx.reply(`Volume set to ${volume}%.`);
  });

  define('shuffle', 'Shuffle the queue', '', async (ctx) => {
    const shuffled = player.toggleShuffle();
    await ctx.reply(shuffled ? 'Queue shuffled.' : 'Shuffle off.');
  });

  define('repeat', 'Cycle repeat mode', '', async (ctx) => {
    const mode = player.cycleRepeat();
    await ctx.reply(`Repeat mode: ${mode}.`);
  });

  define('position', 'Show saved position presets', '', async (ctx) => {
    const preset = positionsRepo.default() ?? positionsRepo.list()[0];
    const values = preset
      ? `Saved preset "${preset.name}": X ${preset.x}, Y ${preset.y}, Z ${preset.z}, rotation ${preset.rotation}°.`
      : 'No position preset is saved yet.';
    await ctx.reply(
      clip(
        `${values} IMVU does not expose avatar positioning to third-party clients, so these values are reference only and cannot be applied.`,
      ),
    );
  });

  define(
    'setposition',
    'Save a position preset (IMVU has no avatar positioning API)',
    '<x> <y> <z> <rotation> [name]',
    async (ctx) => {
      const numbers = ctx.args.slice(0, 4).map(Number);
      if (numbers.length < 4 || numbers.some((n) => !Number.isFinite(n))) {
        await ctx.reply(`Usage: ${settings.prefix()}setposition <x> <y> <z> <rotation> [name]`);
        return;
      }
      const [x, y, z, rotation] = numbers as [number, number, number, number];
      const name = ctx.args.slice(4).join(' ').trim() || `Preset ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
      positionsRepo.save({ name, x, y, z, rotation });
      await ctx.reply(
        `Saved preset "${clip(name, 40)}". IMVU does not allow bots to move avatars, so the avatar did not move.`,
      );
    },
  );

  define('resetposition', 'Position reset is not supported by IMVU', '', async (ctx) => {
    await ctx.reply(
      'IMVU does not expose avatar movement to bots, so there is no position to reset. The IMVU room client keeps the avatar where it placed it.',
    );
  });

  logger.info('commands', 'Room and IM commands registered', { count: 20, prefix: settings.prefix() });
}
