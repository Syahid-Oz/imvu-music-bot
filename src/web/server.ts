import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { settings } from '../settings.js';
import { getDb } from '../db/index.js';
import type { AssistantApp } from '../app.js';
import { completeChat } from '../ai/providers.js';
import { validateStreamUrl } from '../music/streamValidation.js';
import { commandRoles, setCommandRole } from '../imvu/commands.js';
import type { Role } from '@imvu/bot';
import {
  authenticate,
  login,
  logout,
  makePasswordHash,
  requireAuth,
  requireCsrf,
  sessionInfo,
  type AuthedRequest,
} from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../../public');

const VALID_ROLES: Role[] = ['everyone', 'moderator', 'owner', 'admin'];

function wrap(handler: (req: AuthedRequest, res: Response) => Promise<void>) {
  return (req: AuthedRequest, res: Response, next: NextFunction) => {
    handler(req, res).catch((error: unknown) => {
      logger.error('web', 'Request failed', { path: req.path, message: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) res.status(500).json({ error: error instanceof Error ? error.message : 'Internal error' });
      next();
    });
  };
}

export function createHttpServer(app: AssistantApp): http.Server {
  const server = express();
  server.disable('x-powered-by');
  server.set('trust proxy', config.trustProxy);
  server.use(express.json({ limit: '128kb' }));

  server.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'",
    );
    next();
  });

  // MP3 stream for the IMVU room radio. With MUSIC_STREAM_SHARED_PORT=true this
  // path is served here, so the host needs only one port.
  server.get(app.music.player.stream.streamPath(), (req, res) => {
    app.music.player.stream.handle(req, res);
  });

  server.get('/healthz', (_req, res) => {
    res.json({ ok: true, uptime: Math.round(process.uptime()), imvu: app.imvu.state });
  });

  // ---- Auth ----
  server.post('/api/auth/login', (req, res) => {
    const result = login(req, res);
    if (!result.ok) {
      res.status(401).json({ error: result.error });
      return;
    }
    res.json({ ok: true, csrf: result.csrf });
  });

  server.post('/api/auth/logout', (req, res) => {
    logout(req, res);
    res.json({ ok: true });
  });

  server.get('/api/auth/session', (req: AuthedRequest, res) => {
    const info = sessionInfo(req);
    res.json(info);
  });

  // ---- Everything below needs a session and, for writes, a CSRF token ----
  server.use('/api', requireAuth, requireCsrf);

  server.get('/api/status', (_req, res) => {
    res.json(app.snapshot());
  });

  server.get('/api/settings', (_req, res) => {
    res.json(settings.snapshot());
  });

  server.patch(
    '/api/settings',
    wrap(async (req, res) => {
      const body = req.body as Record<string, unknown>;
      const patch = (body.settings ?? body) as Record<string, unknown>;
      if (typeof patch['ai.apiKey'] === 'string') {
        const key = patch['ai.apiKey'] as string;
        if (!key.includes('…')) settings.setAiApiKey(key);
        delete patch['ai.apiKey'];
      }
      const previousVolume = settings.musicVolume();
      settings.update(patch);
      if (settings.musicVolume() !== previousVolume) await app.music.player.setVolume(settings.musicVolume());
      logger.info('web', 'Settings updated', { keys: Object.keys(patch) });
      res.json({ ok: true, settings: settings.snapshot(), status: app.snapshot() });
    }),
  );

  server.get('/api/logs', (req, res) => {
    const level = typeof req.query.level === 'string' && req.query.level !== 'all' ? req.query.level : undefined;
    const scope = typeof req.query.scope === 'string' && req.query.scope !== 'all' ? req.query.scope : undefined;
    const limit = Number(req.query.limit) || 200;
    res.json({ logs: app.logs.list({ level, scope, limit }), scopes: app.logs.scopes() });
  });

  server.get('/api/visitors', (_req, res) => {
    res.json({
      visitors: app.visitors.recent(100),
      total: app.visitors.count(),
      present: app.imvu.participants(),
    });
  });

  server.get('/api/visitors/:id', (req, res) => {
    const profile = app.visitors.get(String(req.params.id));
    if (!profile) {
      res.status(404).json({ error: 'Visitor not found.' });
      return;
    }
    res.json({ visitor: profile, events: app.visitors.events(profile.user_id, 100) });
  });

  // ---- Welcome ----
  server.get('/api/welcome', (_req, res) => {
    res.json(app.welcome.snapshot());
  });

  server.post('/api/welcome/messages', (req, res) => {
    const { language, template } = req.body as { language?: string; template?: string };
    if (!template || typeof template !== 'string' || template.trim().length < 3) {
      res.status(400).json({ error: 'A message template is required.' });
      return;
    }
    const row = app.welcomeRepo.add((language || 'en').slice(0, 8), template.trim().slice(0, 300));
    res.status(201).json({ message: row });
  });

  server.patch('/api/welcome/messages/:id', (req, res) => {
    const id = Number(req.params.id);
    const enabled = Boolean((req.body as { enabled?: boolean }).enabled);
    app.welcomeRepo.toggle(id, enabled);
    res.json({ ok: true });
  });

  server.delete('/api/welcome/messages/:id', (req, res) => {
    app.welcomeRepo.remove(Number(req.params.id));
    res.json({ ok: true });
  });

  // ---- Positions ----
  server.get('/api/positions', (_req, res) => {
    res.json({
      positions: app.positions.list(),
      supported: false,
      limitation:
        'IMVU does not expose avatar X/Y/Z or rotation control to third-party clients. Presets are stored for reference and cannot be applied.',
    });
  });

  server.post('/api/positions', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const name = String(body.name ?? '').trim();
    const nums = ['x', 'y', 'z', 'rotation'].map((k) => Number(body[k] ?? 0));
    if (!name || nums.some((n) => !Number.isFinite(n))) {
      res.status(400).json({ error: 'A name and numeric x, y, z, rotation are required.' });
      return;
    }
    const [x, y, z, rotation] = nums as [number, number, number, number];
    const seat = body.seat === undefined || body.seat === null || body.seat === '' ? null : Number(body.seat);
    const furnishingId = body.furnishingId === undefined || body.furnishingId === null || body.furnishingId === '' ? null : String(body.furnishingId);
    const roomId = body.roomId === undefined || body.roomId === null || body.roomId === '' ? (app.imvu.roomId || null) : String(body.roomId);
    const row = app.positions.save({ name: name.slice(0, 60), x, y, z, rotation, seat, furnishingId, roomId, isDefault: Boolean(body.isDefault) });
    res.status(201).json({ position: row, applied: false, note: 'Saved only. IMVU has no avatar positioning API.' });
  });

  server.patch(
    '/api/positions/:id',
    wrap(async (req, res) => {
      const id = Number(req.params.id);
      const body = req.body as Record<string, unknown>;
      if (typeof body.name === 'string' && body.name.trim()) {
        const row = app.positions.rename(id, body.name);
        if (!row) {
          res.status(404).json({ error: 'Position not found.' });
          return;
        }
        res.json({ position: row });
        return;
      }
      res.status(400).json({ error: 'A new name is required.' });
    }),
  );

  server.post('/api/positions/:id/default', (req, res) => {
    app.positions.setDefault(Number(req.params.id));
    res.json({ ok: true });
  });

  server.delete('/api/positions/:id', (req, res) => {
    app.positions.remove(Number(req.params.id));
    res.json({ ok: true });
  });

  server.post(
    '/api/positions/:id/apply',
    wrap(async (req, res) => {
      const position = app.positions.get(Number(req.params.id));
      if (!position) {
        res.status(404).json({ error: 'Position not found.' });
        return;
      }
      try {
        await app.imvu.applyPosition();
      } catch (error) {
        res.status(409).json({
          applied: false,
          error: error instanceof Error ? error.message : String(error),
          detail:
            'IMVU exposes no avatar movement to third-party clients. Only IMVU room scripts (VIP Live Room alpha) can move a presenter to a seat node, and that is not reachable from this API.',
        });
        return;
      }
      res.json({ applied: false });
    }),
  );

  // ---- IMVU connection ----
  server.get('/api/imvu/status', (_req, res) => {
    res.json({ imvu: app.imvu.status() });
  });

  server.get('/api/imvu/participants', (_req, res) => {
    res.json({ participants: app.imvu.participants(), presence: app.imvu.presence() });
  });

  server.get('/api/imvu/conversations', (_req, res) => {
    res.json({ threads: app.im.threads(), open: app.imvu.conversationList(), total: app.im.count() });
  });

  server.get('/api/imvu/conversations/:id', (req, res) => {
    res.json({ messages: app.im.messages(String(req.params.id), 200) });
  });

  server.post(
    '/api/imvu/conversations/:id/reply',
    wrap(async (req, res) => {
      const text = String((req.body as { text?: string }).text ?? '').trim();
      if (!text) {
        res.status(400).json({ error: 'Message text is required.' });
        return;
      }
      await app.imvu.sendDirectMessage(String(req.params.id), text.slice(0, 900));
      res.json({ ok: true, messages: app.im.messages(String(req.params.id), 200) });
    }),
  );

  server.post(
    '/api/imvu/connect',
    wrap(async (_req, res) => {
      await app.imvu.start();
      res.json({ ok: true, imvu: app.imvu.status() });
    }),
  );

  server.post(
    '/api/imvu/disconnect',
    wrap(async (_req, res) => {
      await app.imvu.stop();
      res.json({ ok: true, imvu: app.imvu.status() });
    }),
  );

  server.post(
    '/api/imvu/room/join',
    wrap(async (req, res) => {
      const roomId = String((req.body as { roomId?: string }).roomId ?? '').trim();
      if (!/^[0-9]+(-[0-9]+)?$/.test(roomId)) {
        res.status(400).json({ error: 'Room id must look like 12345678 or 12345678-1.' });
        return;
      }
      await app.imvu.joinRoom(roomId);
      res.json({ ok: true, imvu: app.imvu.status() });
    }),
  );

  server.post(
    '/api/imvu/room/leave',
    wrap(async (_req, res) => {
      await app.imvu.leaveRoom();
      res.json({ ok: true, imvu: app.imvu.status() });
    }),
  );

  server.post(
    '/api/imvu/reconnect',
    wrap(async (_req, res) => {
      await app.imvu.reconnect();
      res.json({ ok: true, imvu: app.imvu.status() });
    }),
  );

  server.post(
    '/api/imvu/join',
    wrap(async (req, res) => {
      const roomId = String((req.body as { roomId?: string }).roomId ?? '').trim();
      if (!/^[0-9]+(-[0-9]+)?$/.test(roomId)) {
        res.status(400).json({ error: 'Room id must look like 12345678 or 12345678-1.' });
        return;
      }
      await app.imvu.joinRoom(roomId);
      res.json({ ok: true, imvu: app.imvu.status() });
    }),
  );

  server.post(
    '/api/imvu/leave',
    wrap(async (_req, res) => {
      await app.imvu.leaveRoom();
      res.json({ ok: true, imvu: app.imvu.status() });
    }),
  );

  server.post(
    '/api/imvu/say',
    wrap(async (req, res) => {
      const text = String((req.body as { text?: string }).text ?? '').trim();
      if (!text) {
        res.status(400).json({ error: 'Message text is required.' });
        return;
      }
      await app.imvu.say(text.slice(0, 900));
      res.json({ ok: true });
    }),
  );

  server.get(
    '/api/imvu/presence',
    wrap(async (_req, res) => {
      res.json({ presence: app.imvu.presence(), check: await app.imvu.checkPresence() });
    }),
  );

  server.post(
    '/api/imvu/account/refresh',
    wrap(async (_req, res) => {
      const account = await app.imvu.refreshAccount();
      res.json({ account, presence: app.imvu.presence() });
    }),
  );

  server.get(
    '/api/imvu/product/:id',
    wrap(async (req, res) => {
      const product = await app.imvu.lookupProduct(String(req.params.id));
      if (!product) {
        res.status(404).json({ error: 'Product not found or not readable.' });
        return;
      }
      res.json({ product });
    }),
  );

  server.get(
    '/api/imvu/furnishing/validate',
    wrap(async (req, res) => {
      const furniId = String((req.query as { id?: string }).id ?? '');
      res.json({ validation: app.imvu.validateFurnishing(furniId) });
    }),
  );

  server.get(
    '/api/imvu/outfit',
    wrap(async (_req, res) => {
      res.json({ outfit: await app.imvu.currentOutfit() });
    }),
  );

  // ---- Outfit presets ----
  server.get('/api/outfits', (_req, res) => {
    res.json({ presets: app.outfitPresets.list() });
  });

  server.post('/api/outfits', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const name = String(body.name ?? '').trim();
    const ids = String(body.productIds ?? '')
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s));
    if (!name || ids.length === 0) {
      res.status(400).json({ error: 'A name and at least one numeric product id are required.' });
      return;
    }
    const row = app.outfitPresets.save({ name: name.slice(0, 60), productIds: ids, isDefault: Boolean(body.isDefault) });
    res.status(201).json({ preset: row, applied: false, note: 'Saved only. IMVU has no outfit-changing API.' });
  });

  server.post('/api/outfits/:id/default', (req, res) => {
    app.outfitPresets.setDefault(Number(req.params.id));
    res.json({ ok: true });
  });

  server.delete('/api/outfits/:id', (req, res) => {
    app.outfitPresets.remove(Number(req.params.id));
    res.json({ ok: true });
  });

  server.post(
    '/api/imvu/radio/refresh',
    wrap(async (_req, res) => {
      res.json({ radio: await app.imvu.refreshRadio() });
    }),
  );

  // ---- Music ----
  server.get('/api/music', (_req, res) => {
    res.json(app.music.status());
  });

  server.post(
    '/api/music/stream/validate',
    wrap(async (req, res) => {
      const url = String((req.body as { url?: string }).url ?? '').trim();
      if (!url) {
        res.status(400).json({ error: 'A stream URL is required.' });
        return;
      }
      const result = await validateStreamUrl(url);
      res.json(result);
    }),
  );

  server.get('/api/music/status', (_req, res) => {
    res.json(app.music.status());
  });

  server.get('/api/music/queue', (_req, res) => {
    res.json({ queue: app.music.player.pendingQueue(), maxQueue: app.music.player.maxQueue });
  });

  server.post(
    '/api/music/pause',
    wrap(async (_req, res) => {
      await app.music.player.pause();
      res.json({ ok: true, music: app.music.status() });
    }),
  );

  server.post(
    '/api/music/resume',
    wrap(async (_req, res) => {
      await app.music.player.resume();
      res.json({ ok: true, music: app.music.status() });
    }),
  );

  server.post(
    '/api/music/skip',
    wrap(async (_req, res) => {
      await app.music.player.skip();
      res.json({ ok: true, music: app.music.status() });
    }),
  );

  server.get('/api/radio/status', (_req, res) => {
    res.json({ radio: app.imvu.radioInfo, permission: app.imvu.radioPermission });
  });

  server.post(
    '/api/radio/start',
    wrap(async (_req, res) => {
      res.json({ ok: true, radio: await app.imvu.startRadio() });
    }),
  );

  server.post(
    '/api/radio/stop',
    wrap(async (_req, res) => {
      res.json({ ok: true, radio: await app.imvu.stopRadio() });
    }),
  );

  server.post(
    '/api/music/play',
    wrap(async (req, res) => {
      const input = String((req.body as { input?: string }).input ?? '').trim();
      if (!input) {
        res.status(400).json({ error: 'A song title, URL or file path is required.' });
        return;
      }
      const item = await app.music.player.enqueue(input, 'dashboard');
      await app.music.player.play();
      await app.music.syncRadio();
      res.json({ ok: true, item, nowPlaying: app.music.player.nowPlaying() });
    }),
  );

  server.post(
    '/api/music/action',
    wrap(async (req, res) => {
      const { action, value } = req.body as { action?: string; value?: string | number };
      const player = app.music.player;
      switch (action) {
        case 'pause':
          await player.pause();
          break;
        case 'resume':
          if (!player.current && player.pendingQueue().length === 0) {
            res.status(400).json({ error: 'The queue is empty. Add a song with "Queue a track" first.' });
            return;
          }
          await player.resume();
          break;
        case 'skip':
          await player.skip();
          break;
        case 'previous':
          await player.previous();
          break;
        case 'stop':
          await player.stop(true);
          break;
        case 'shuffle':
          player.toggleShuffle();
          break;
        case 'repeat':
          player.setRepeat((value === 'one' || value === 'all' ? value : 'off') as 'off' | 'one' | 'all');
          break;
        case 'volume':
          await player.setVolume(Number(value));
          break;
        case 'mode':
          await app.music.setMode(value === 'local' ? 'local' : 'radio');
          break;
        default:
          res.status(400).json({ error: `Unknown action: ${action}` });
          return;
      }
      res.json({ ok: true, music: app.music.status() });
    }),
  );

  server.delete('/api/music/queue/:id', (req, res) => {
    app.musicRepo.remove(Number(req.params.id));
    res.json({ ok: true });
  });

  server.post(
    '/api/music/radio/push',
    wrap(async (_req, res) => {
      if (!settings.musicPublicStreamUrl() && !config.publicBaseUrl) {
        res.status(400).json({
          error:
            'Set MUSIC_PUBLIC_STREAM_URL (or PUBLIC_BASE_URL) to the public HTTPS address of this server before pushing the stream to IMVU.',
        });
        return;
      }
      const result = await app.music.pushNow();
      if (result.lastError) {
        res.status(502).json({ error: result.lastError, radioPush: result });
        return;
      }
      res.json({ ok: true, radioPush: result, radio: app.imvu.radioInfo });
    }),
  );

  server.post(
    '/api/music/radio/start',
    wrap(async (_req, res) => {
      res.json({ radio: await app.imvu.startRadio() });
    }),
  );

  server.post(
    '/api/music/radio/stop',
    wrap(async (_req, res) => {
      res.json({ radio: await app.imvu.stopRadio() });
    }),
  );

  // ---- Playlists ----
  server.get('/api/playlists', (_req, res) => {
    const playlists = app.musicRepo.playlists().map((playlist) => ({
      ...playlist,
      items: app.musicRepo.playlistItems(playlist.id),
    }));
    res.json({ playlists });
  });

  server.post('/api/playlists', (req, res) => {
    const name = String((req.body as { name?: string }).name ?? '').trim();
    if (!name) {
      res.status(400).json({ error: 'Playlist name is required.' });
      return;
    }
    try {
      res.status(201).json({ playlist: app.musicRepo.createPlaylist(name.slice(0, 80)) });
    } catch {
      res.status(409).json({ error: 'A playlist with that name already exists.' });
    }
  });

  server.delete('/api/playlists/:id', (req, res) => {
    app.musicRepo.deletePlaylist(Number(req.params.id));
    res.json({ ok: true });
  });

  server.get('/api/playlists/:id', (req, res) => {
    res.json({ items: app.musicRepo.playlistItems(Number(req.params.id)) });
  });

  server.post('/api/playlists/:id/items', (req, res) => {
    const input = String((req.body as { input?: string; title?: string }).input ?? '').trim();
    if (!input) {
      res.status(400).json({ error: 'A track input is required.' });
      return;
    }
    res.status(201).json({
      item: app.musicRepo.addPlaylistItem(Number(req.params.id), input, (req.body as { title?: string }).title),
    });
  });

  server.delete('/api/playlists/items/:itemId', (req, res) => {
    app.musicRepo.removePlaylistItem(Number(req.params.itemId));
    res.json({ ok: true });
  });

  server.post(
    '/api/playlists/:id/load',
    wrap(async (req, res) => {
      const items = app.musicRepo.playlistItems(Number(req.params.id));
      if (!items.length) {
        res.status(400).json({ error: 'This playlist is empty.' });
        return;
      }
      for (const item of items) await app.music.player.enqueue(item.input, 'playlist');
      await app.music.player.play();
      res.json({ ok: true, queued: items.length });
    }),
  );

  // ---- Commands ----
  server.get('/api/commands', (_req, res) => {
    res.json({ commands: commandRoles(), roles: VALID_ROLES, prefix: settings.prefix() });
  });

  server.put('/api/commands/:command', (req, res) => {
    const role = (req.body as { role?: string }).role as Role;
    if (!VALID_ROLES.includes(role)) {
      res.status(400).json({ error: 'Unknown role.' });
      return;
    }
    setCommandRole(req.params.command as string, role);
    res.json({ ok: true, commands: commandRoles() });
  });

  // ---- AI helpers ----
  server.post(
    '/api/ai/chat',
    wrap(async (req, res) => {
      const body = req.body as { message?: string; messages?: Array<{ role: string; content: string }> };
      const message = String(body.message ?? '').trim();
      if (!message && !Array.isArray(body.messages)) {
        res.status(400).json({ error: 'A message is required.' });
        return;
      }
      const history = Array.isArray(body.messages)
        ? body.messages
            .filter((entry) => entry && typeof entry.content === 'string' && ['user', 'assistant'].includes(entry.role))
            .slice(-20)
        : [{ role: 'user', content: message.slice(0, 2000) }];
      try {
        const reply = await completeChat([
          { role: 'system', content: `Personality: ${settings.aiPersonality()}\n${settings.aiSystemPrompt()}` },
          ...(history as Array<{ role: 'user' | 'assistant'; content: string }>),
        ]);
        res.json({ ok: true, reply, provider: settings.aiProvider(), model: settings.aiModel() });
      } catch (error) {
        res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
      }
    }),
  );

  server.post('/api/ai/config', (req, res) => {
    const body = req.body as Record<string, unknown>;
    const patch = (body.settings ?? body) as Record<string, unknown>;
    const allowed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(patch)) {
      if (key.startsWith('ai.')) allowed[key] = value;
    }
    if (Object.keys(allowed).length === 0) {
      res.status(400).json({ error: 'No AI settings were supplied.' });
      return;
    }
    settings.update(allowed);
    res.json({ ok: true, settings: settings.snapshot().ai });
  });

  server.get('/api/ai/memory', (_req, res) => {
    res.json({ memories: app.memory.list(300), users: app.memory.users(), total: app.memory.count() });
  });

  server.delete('/api/ai/memory', (_req, res) => {
    res.json({ ok: true, removed: app.memory.clearAll() });
  });

  server.delete('/api/ai/memory/:id', (req, res) => {
    app.memory.remove(Number(req.params.id));
    res.json({ ok: true });
  });

  server.delete('/api/ai/memory/user/:userId', (req, res) => {
    res.json({ ok: true, removed: app.memory.clearUser(String(req.params.userId)) });
  });

  server.post(
    '/api/ai/test',
    wrap(async (req, res) => {
      const prompt = String((req.body as { prompt?: string }).prompt ?? 'Say hello in one short sentence.').slice(0, 400);
      try {
        const reply = await completeChat([
          { role: 'system', content: settings.aiSystemPrompt() },
          { role: 'user', content: prompt },
        ]);
        res.json({ ok: true, reply, provider: settings.aiProvider(), model: settings.aiModel() });
      } catch (error) {
        res.status(502).json({ error: error instanceof Error ? error.message : String(error) });
      }
    }),
  );

  server.post('/api/ai/reset', (_req, res) => {
    app.ai.reset();
    res.json({ ok: true });
  });

  // ---- Utility ----
  server.post('/api/tools/password-hash', (req, res) => {
    const password = String((req.body as { password?: string }).password ?? '');
    if (password.length < 8) {
      res.status(400).json({ error: 'Use at least 8 characters.' });
      return;
    }
    res.json({ hash: makePasswordHash(password) });
  });

  server.get('/api/system/db', (_req, res) => {
    try {
      const row = getDb().prepare('SELECT sqlite_version() AS version').get() as { version: string };
      res.json({ sqlite: row.version, file: 'data/assistant.db' });
    } catch (error) {
      res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // ---- Static dashboard ----
  server.use(express.static(publicDir, { maxAge: '1h', index: false }));
  server.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) {
      res.status(404).json({ error: 'Unknown API route.' });
      return;
    }
    res.sendFile(path.join(publicDir, 'index.html'), (error) => {
      if (error) next(error);
    });
  });

  server.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    logger.error('web', 'Unhandled request error', { message: error.message });
    res.status(500).json({ error: 'Internal server error.' });
  });

  const httpServer = http.createServer(server);
  attachWebSocket(httpServer, app);
  return httpServer;
}

function attachWebSocket(server: http.Server, app: AssistantApp): void {
  const wss = new WebSocketServer({ server, path: '/ws' });
  let lastSent = 0;
  let pendingBroadcast: NodeJS.Timeout | null = null;

  const send = (socket: WebSocket, payload: unknown): void => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
  };

  const broadcast = (): void => {
    const now = Date.now();
    if (now - lastSent < 500) {
      if (!pendingBroadcast) {
        pendingBroadcast = setTimeout(() => {
          pendingBroadcast = null;
          broadcast();
        }, 500);
      }
      return;
    }
    lastSent = now;
    const payload = JSON.stringify({ type: 'status', data: app.snapshot() });
    for (const client of wss.clients) {
      if (client.readyState === client.OPEN) client.send(payload);
    }
  };

  app.on('update', broadcast);

  wss.on('connection', (socket, request) => {
    const req = request as AuthedRequest;
    const info = authenticate(req);
    if (!info) {
      socket.close(4401, 'Not signed in');
      return;
    }
    send(socket, { type: 'status', data: app.snapshot() });
    const heartbeat = setInterval(() => send(socket, { type: 'ping', at: Date.now() }), 20_000);
    socket.on('close', () => clearInterval(heartbeat));
  });

  const interval = setInterval(() => {
    for (const client of wss.clients) {
      if (client.readyState !== client.OPEN) continue;
      send(client, { type: 'status', data: app.snapshot() });
    }
  }, 3_000);
  interval.unref();
  wss.on('close', () => clearInterval(interval));
}
