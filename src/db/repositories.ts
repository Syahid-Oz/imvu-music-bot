import { getDb, nowIso, type DB } from './index.js';
import type { LogRecord } from '../logger.js';

export interface PositionRow {
  id: number;
  name: string;
  x: number;
  y: number;
  z: number;
  rotation: number;
  seat: number | null;
  furnishing_id: string | null;
  room_id: string | null;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export interface OutfitPresetRow {
  id: number;
  name: string;
  product_ids: string;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export interface VisitorRow {
  user_id: string;
  username: string | null;
  display_name: string | null;
  visits: number;
  first_seen: string;
  last_seen: string;
  last_greeted_at: string | null;
}

export interface WelcomeRow {
  id: number;
  language: string;
  template: string;
  enabled: number;
  created_at: string;
}

export interface QueueRow {
  id: number;
  input: string;
  title: string | null;
  artist: string | null;
  duration_ms: number | null;
  thumbnail: string | null;
  requested_by: string | null;
  source: string;
  status: string;
  position: number;
  created_at: string;
}

export interface PlaylistRow {
  id: number;
  name: string;
  created_at: string;
}

export interface PlaylistItemRow {
  id: number;
  playlist_id: number;
  input: string;
  title: string | null;
  position: number;
}

export class PositionsRepo {
  constructor(private readonly conn: DB = getDb()) {}

  list(): PositionRow[] {
    return this.conn.prepare('SELECT * FROM positions ORDER BY is_default DESC, name ASC').all() as PositionRow[];
  }

  get(id: number): PositionRow | undefined {
    return this.conn.prepare('SELECT * FROM positions WHERE id = ?').get(id) as PositionRow | undefined;
  }

  getByName(name: string): PositionRow | undefined {
    return this.conn.prepare('SELECT * FROM positions WHERE name = ?').get(name) as PositionRow | undefined;
  }

  default(): PositionRow | undefined {
    return this.conn.prepare('SELECT * FROM positions WHERE is_default = 1 LIMIT 1').get() as PositionRow | undefined;
  }

  save(input: { name: string; x: number; y: number; z: number; rotation: number; seat?: number | null; furnishingId?: string | null; roomId?: string | null; isDefault?: boolean }): PositionRow {
    const now = nowIso();
    const tx = this.conn.transaction(() => {
      if (input.isDefault) this.conn.prepare('UPDATE positions SET is_default = 0').run();
      this.conn
        .prepare(
          `INSERT INTO positions (name, x, y, z, rotation, seat, furnishing_id, room_id, is_default, created_at, updated_at)
           VALUES (@name, @x, @y, @z, @rotation, @seat, @furnishingId, @roomId, @isDefault, @now, @now)
           ON CONFLICT(name) DO UPDATE SET x=excluded.x, y=excluded.y, z=excluded.z, rotation=excluded.rotation,
             seat=excluded.seat, furnishing_id=excluded.furnishing_id, room_id=excluded.room_id,
             is_default=excluded.is_default, updated_at=excluded.updated_at`,
        )
        .run({
          name: input.name,
          x: input.x,
          y: input.y,
          z: input.z,
          rotation: input.rotation,
          seat: input.seat ?? null,
          furnishingId: input.furnishingId ?? null,
          roomId: input.roomId ?? null,
          isDefault: input.isDefault ? 1 : 0,
          now,
        });
    });
    tx();
    return this.getByName(input.name) as PositionRow;
  }

  setDefault(id: number): void {
    const tx = this.conn.transaction(() => {
      this.conn.prepare('UPDATE positions SET is_default = 0').run();
      this.conn.prepare('UPDATE positions SET is_default = 1, updated_at = ? WHERE id = ?').run(nowIso(), id);
    });
    tx();
  }

  remove(id: number): void {
    this.conn.prepare('DELETE FROM positions WHERE id = ?').run(id);
  }

  rename(id: number, name: string): PositionRow | undefined {
    const existing = this.get(id);
    if (!existing) return undefined;
    this.conn.prepare('UPDATE positions SET name = ?, updated_at = ? WHERE id = ?').run(name.trim().slice(0, 60), nowIso(), id);
    return this.get(id);
  }

  listByRoom(roomId: string): PositionRow[] {
    return this.conn.prepare('SELECT * FROM positions WHERE room_id IS NULL OR room_id = ? ORDER BY is_default DESC, name ASC').all(roomId) as PositionRow[];
  }
}

export class OutfitPresetsRepo {
  constructor(private readonly conn: DB = getDb()) {}

  list(): OutfitPresetRow[] {
    return this.conn.prepare('SELECT * FROM outfit_presets ORDER BY is_default DESC, name ASC').all() as OutfitPresetRow[];
  }

  get(id: number): OutfitPresetRow | undefined {
    return this.conn.prepare('SELECT * FROM outfit_presets WHERE id = ?').get(id) as OutfitPresetRow | undefined;
  }

  getByName(name: string): OutfitPresetRow | undefined {
    return this.conn.prepare('SELECT * FROM outfit_presets WHERE name = ?').get(name) as OutfitPresetRow | undefined;
  }

  save(input: { name: string; productIds: string[]; isDefault?: boolean }): OutfitPresetRow {
    const now = nowIso();
    const tx = this.conn.transaction(() => {
      if (input.isDefault) this.conn.prepare('UPDATE outfit_presets SET is_default = 0').run();
      this.conn
        .prepare(
          `INSERT INTO outfit_presets (name, product_ids, is_default, created_at, updated_at)
           VALUES (@name, @productIds, @isDefault, @now, @now)
           ON CONFLICT(name) DO UPDATE SET product_ids=excluded.product_ids, is_default=excluded.is_default, updated_at=excluded.updated_at`,
        )
        .run({
          name: input.name.trim().slice(0, 60),
          productIds: input.productIds.join(','),
          isDefault: input.isDefault ? 1 : 0,
          now,
        });
    });
    tx();
    return this.getByName(input.name.trim().slice(0, 60)) as OutfitPresetRow;
  }

  setDefault(id: number): void {
    const tx = this.conn.transaction(() => {
      this.conn.prepare('UPDATE outfit_presets SET is_default = 0').run();
      this.conn.prepare('UPDATE outfit_presets SET is_default = 1, updated_at = ? WHERE id = ?').run(nowIso(), id);
    });
    tx();
  }

  remove(id: number): void {
    this.conn.prepare('DELETE FROM outfit_presets WHERE id = ?').run(id);
  }
}

export class VisitorsRepo {
  constructor(private readonly conn: DB = getDb()) {}

  recordJoin(input: { userId: string; username?: string; displayName?: string }): { visitor: VisitorRow; returning: boolean } {
    const now = nowIso();
    const existing = this.conn.prepare('SELECT * FROM visitors WHERE user_id = ?').get(input.userId) as VisitorRow | undefined;
    if (existing) {
      this.conn
        .prepare(
          `UPDATE visitors SET visits = visits + 1, last_seen = ?, username = COALESCE(?, username),
             display_name = COALESCE(?, display_name) WHERE user_id = ?`,
        )
        .run(now, input.username ?? null, input.displayName ?? null, input.userId);
      return { visitor: this.get(input.userId) as VisitorRow, returning: true };
    }
    this.conn
      .prepare(
        `INSERT INTO visitors (user_id, username, display_name, visits, first_seen, last_seen)
         VALUES (?, ?, ?, 1, ?, ?)`,
      )
      .run(input.userId, input.username ?? null, input.displayName ?? null, now, now);
    return { visitor: this.get(input.userId) as VisitorRow, returning: false };
  }

  get(userId: string): VisitorRow | undefined {
    return this.conn.prepare('SELECT * FROM visitors WHERE user_id = ?').get(userId) as VisitorRow | undefined;
  }

  markGreeted(userId: string): void {
    this.conn.prepare('UPDATE visitors SET last_greeted_at = ? WHERE user_id = ?').run(nowIso(), userId);
  }

  count(): number {
    return (this.conn.prepare('SELECT COUNT(*) AS n FROM visitors').get() as { n: number }).n;
  }

  recent(limit = 50): VisitorRow[] {
    return this.conn.prepare('SELECT * FROM visitors ORDER BY last_seen DESC LIMIT ?').all(limit) as VisitorRow[];
  }
}

export class WelcomeRepo {
  constructor(private readonly conn: DB = getDb()) {}

  list(): WelcomeRow[] {
    return this.conn.prepare('SELECT * FROM welcome_messages ORDER BY language ASC, id ASC').all() as WelcomeRow[];
  }

  add(language: string, template: string): WelcomeRow {
    const info = this.conn
      .prepare('INSERT INTO welcome_messages (language, template, enabled, created_at) VALUES (?, ?, 1, ?)')
      .run(language, template, nowIso());
    return this.conn.prepare('SELECT * FROM welcome_messages WHERE id = ?').get(info.lastInsertRowid) as WelcomeRow;
  }

  remove(id: number): void {
    this.conn.prepare('DELETE FROM welcome_messages WHERE id = ?').run(id);
  }

  toggle(id: number, enabled: boolean): void {
    this.conn.prepare('UPDATE welcome_messages SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  }
}

export interface PlaybackStateRow {
  id: number;
  current_item_id: number | null;
  offset_ms: number;
  volume: number;
  repeat_mode: string;
  shuffle: number;
  was_playing: number;
  updated_at: string;
}

export class MusicRepo {
  constructor(private readonly conn: DB = getDb()) {}

  state(): PlaybackStateRow {
    return this.conn.prepare('SELECT * FROM playback_state WHERE id = 1').get() as PlaybackStateRow;
  }

  saveState(patch: Partial<Omit<PlaybackStateRow, 'id'>>): void {
    const current = this.state();
    const next = { ...current, ...patch };
    this.conn
      .prepare(
        `UPDATE playback_state SET current_item_id=?, offset_ms=?, volume=?, repeat_mode=?, shuffle=?, was_playing=?, updated_at=? WHERE id=1`,
      )
      .run(next.current_item_id, next.offset_ms, next.volume, next.repeat_mode, next.shuffle ? 1 : 0, next.was_playing ? 1 : 0, nowIso());
  }

  enqueue(input: { input: string; title?: string | null; artist?: string | null; durationMs?: number | null; thumbnail?: string | null; requestedBy?: string | null; source?: string }): QueueRow {
    const max = (this.conn.prepare("SELECT COALESCE(MAX(position), 0) AS p FROM queue_items WHERE status = 'pending'").get() as { p: number }).p;
    const info = this.conn
      .prepare(
        `INSERT INTO queue_items (input, title, artist, duration_ms, thumbnail, requested_by, source, status, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(
        input.input,
        input.title ?? null,
        input.artist ?? null,
        input.durationMs ?? null,
        input.thumbnail ?? null,
        input.requestedBy ?? null,
        input.source ?? 'url',
        max + 1,
        nowIso(),
      );
    return this.get(Number(info.lastInsertRowid)) as QueueRow;
  }

  get(id: number): QueueRow | undefined {
    return this.conn.prepare('SELECT * FROM queue_items WHERE id = ?').get(id) as QueueRow | undefined;
  }

  pending(): QueueRow[] {
    return this.conn
      .prepare("SELECT * FROM queue_items WHERE status = 'pending' ORDER BY position ASC, id ASC")
      .all() as QueueRow[];
  }

  recentHistory(limit = 20): QueueRow[] {
    return this.conn
      .prepare("SELECT * FROM queue_items WHERE status IN ('played','skipped') ORDER BY id DESC LIMIT ?")
      .all(limit) as QueueRow[];
  }

  setStatus(id: number, status: 'pending' | 'playing' | 'played' | 'skipped'): void {
    this.conn.prepare('UPDATE queue_items SET status = ? WHERE id = ?').run(status, id);
  }

  updateMeta(id: number, meta: { title?: string; artist?: string | null; durationMs?: number | null; thumbnail?: string | null }): void {
    this.conn
      .prepare('UPDATE queue_items SET title = COALESCE(?, title), artist = COALESCE(?, artist), duration_ms = COALESCE(?, duration_ms), thumbnail = COALESCE(?, thumbnail) WHERE id = ?')
      .run(meta.title ?? null, meta.artist ?? null, meta.durationMs ?? null, meta.thumbnail ?? null, id);
  }

  remove(id: number): void {
    this.conn.prepare('DELETE FROM queue_items WHERE id = ?').run(id);
  }

  reorder(ids: number[]): void {
    const tx = this.conn.transaction(() => {
      ids.forEach((id, index) => this.conn.prepare('UPDATE queue_items SET position = ? WHERE id = ?').run(index + 1, id));
    });
    tx();
  }

  clearPending(): void {
    this.conn.prepare("DELETE FROM queue_items WHERE status = 'pending'").run();
  }

  /** Delete the oldest pending tracks until the queue has at most `max` rows. Returns the number removed. */
  trimPending(max: number): number {
    const rows = this.conn
      .prepare("SELECT id FROM queue_items WHERE status = 'pending' ORDER BY position ASC, id ASC")
      .all() as { id: number }[];
    if (rows.length <= max) return 0;
    const drop = rows.slice(0, rows.length - max);
    const stmt = this.conn.prepare("DELETE FROM queue_items WHERE id = ? AND status = 'pending'");
    const tx = this.conn.transaction(() => {
      for (const row of drop) stmt.run(row.id);
    });
    tx();
    return drop.length;
  }

  shufflePending(): void {
    const rows = this.pending();
    for (let i = rows.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [rows[i], rows[j]] = [rows[j] as QueueRow, rows[i] as QueueRow];
    }
    this.reorder(rows.map((r) => r.id));
  }

  playlists(): PlaylistRow[] {
    return this.conn.prepare('SELECT * FROM playlists ORDER BY name ASC').all() as PlaylistRow[];
  }

  createPlaylist(name: string): PlaylistRow {
    const info = this.conn.prepare('INSERT INTO playlists (name, created_at) VALUES (?, ?)').run(name, nowIso());
    return this.conn.prepare('SELECT * FROM playlists WHERE id = ?').get(info.lastInsertRowid) as PlaylistRow;
  }

  deletePlaylist(id: number): void {
    this.conn.prepare('DELETE FROM playlists WHERE id = ?').run(id);
  }

  playlistItems(playlistId: number): PlaylistItemRow[] {
    return this.conn.prepare('SELECT * FROM playlist_items WHERE playlist_id = ? ORDER BY position ASC').all(playlistId) as PlaylistItemRow[];
  }

  addPlaylistItem(playlistId: number, input: string, title?: string): PlaylistItemRow {
    const max = (this.conn.prepare('SELECT COALESCE(MAX(position), 0) AS p FROM playlist_items WHERE playlist_id = ?').get(playlistId) as { p: number }).p;
    const info = this.conn
      .prepare('INSERT INTO playlist_items (playlist_id, input, title, position) VALUES (?, ?, ?, ?)')
      .run(playlistId, input, title ?? null, max + 1);
    return this.conn.prepare('SELECT * FROM playlist_items WHERE id = ?').get(info.lastInsertRowid) as PlaylistItemRow;
  }

  removePlaylistItem(id: number): void {
    this.conn.prepare('DELETE FROM playlist_items WHERE id = ?').run(id);
  }
}

export class LogsRepo {
  constructor(private readonly conn: DB = getDb()) {}

  insert(record: LogRecord): void {
    this.conn
      .prepare('INSERT INTO logs (ts, level, scope, message, meta) VALUES (?, ?, ?, ?, ?)')
      .run(record.ts, record.level, record.scope, record.message, record.meta ? JSON.stringify(record.meta) : null);
    this.conn.prepare('DELETE FROM logs WHERE id < (SELECT MAX(id) - 5000 FROM logs)').run();
  }

  list(options: { limit?: number; level?: string; scope?: string } = {}): Array<LogRecord & { id: number }> {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.level) {
      clauses.push('level = ?');
      params.push(options.level);
    }
    if (options.scope) {
      clauses.push('scope = ?');
      params.push(options.scope);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(Math.min(options.limit ?? 200, 1000));
    const rows = this.conn
      .prepare(`SELECT id, ts, level, scope, message, meta FROM logs ${where} ORDER BY id DESC LIMIT ?`)
      .all(...params) as Array<{ id: number; ts: string; level: string; scope: string; message: string; meta: string | null }>;
    return rows.map((r) => ({
      id: r.id,
      ts: r.ts,
      level: r.level as LogRecord['level'],
      scope: r.scope,
      message: r.message,
      meta: r.meta ? (JSON.parse(r.meta) as Record<string, unknown>) : undefined,
    }));
  }

  scopes(): string[] {
    const rows = this.conn.prepare('SELECT DISTINCT scope FROM logs ORDER BY scope').all() as Array<{ scope: string }>;
    return rows.map((r) => r.scope);
  }
}

export class SessionRepo {
  constructor(private readonly conn: DB = getDb()) {}

  create(id: string, csrf: string, ttlMs: number, ip?: string): void {
    const now = nowIso();
    this.conn
      .prepare('INSERT INTO sessions (id, csrf, created_at, expires_at, last_seen, ip) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, csrf, now, new Date(Date.now() + ttlMs).toISOString(), now, ip ?? null);
  }

  find(id: string): { id: string; csrf: string; expires_at: string } | undefined {
    const row = this.conn.prepare('SELECT id, csrf, expires_at FROM sessions WHERE id = ?').get(id) as
      | { id: string; csrf: string; expires_at: string }
      | undefined;
    if (!row) return undefined;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      this.remove(id);
      return undefined;
    }
    this.conn.prepare('UPDATE sessions SET last_seen = ? WHERE id = ?').run(nowIso(), id);
    return row;
  }

  remove(id: string): void {
    this.conn.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  }

  purgeExpired(): void {
    this.conn.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
  }
}

export class AiRepo {
  constructor(private readonly conn: DB = getDb()) {}

  add(roomId: string | null, author: string, role: 'user' | 'assistant' | 'system', content: string): void {
    this.conn
      .prepare('INSERT INTO ai_messages (room_id, author, role, content, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(roomId, author, role, content, nowIso());
  }

  recent(roomId: string | null, limit = 12): Array<{ author: string; role: string; content: string }> {
    const rows = this.conn
      .prepare('SELECT author, role, content FROM ai_messages WHERE room_id IS ? ORDER BY id DESC LIMIT ?')
      .all(roomId, limit) as Array<{ author: string; role: string; content: string }>;
    return rows.reverse();
  }

  trim(keep = 400): void {
    this.conn.prepare('DELETE FROM ai_messages WHERE id < (SELECT MAX(id) - ? FROM ai_messages)').run(keep);
  }
}
