import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { config } from '../config.js';
import { logger } from '../logger.js';

export type DB = Database.Database;

let db: DB | null = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS imvu_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  user_id TEXT,
  display_name TEXT,
  room_id TEXT,
  room_name TEXT,
  is_default INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  x REAL NOT NULL DEFAULT 0,
  y REAL NOT NULL DEFAULT 0,
  z REAL NOT NULL DEFAULT 0,
  rotation REAL NOT NULL DEFAULT 0,
  seat INTEGER,
  furnishing_id TEXT,
  room_id TEXT,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS outfit_presets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  product_ids TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS welcome_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  language TEXT NOT NULL DEFAULT 'en',
  template TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS visitors (
  user_id TEXT PRIMARY KEY,
  username TEXT,
  display_name TEXT,
  visits INTEGER NOT NULL DEFAULT 0,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  last_greeted_at TEXT
);

CREATE TABLE IF NOT EXISTS playlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS playlist_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  input TEXT NOT NULL,
  title TEXT,
  position INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS queue_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  input TEXT NOT NULL,
  title TEXT,
  artist TEXT,
  duration_ms INTEGER,
  thumbnail TEXT,
  requested_by TEXT,
  source TEXT NOT NULL DEFAULT 'url',
  status TEXT NOT NULL DEFAULT 'pending',
  position INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS playback_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  current_item_id INTEGER,
  offset_ms INTEGER NOT NULL DEFAULT 0,
  volume INTEGER NOT NULL DEFAULT 80,
  repeat_mode TEXT NOT NULL DEFAULT 'off',
  shuffle INTEGER NOT NULL DEFAULT 0,
  was_playing INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS command_permissions (
  command TEXT PRIMARY KEY,
  role TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  level TEXT NOT NULL,
  scope TEXT NOT NULL,
  message TEXT NOT NULL,
  meta TEXT
);
CREATE INDEX IF NOT EXISTS idx_logs_ts ON logs (ts DESC);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  csrf TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  ip TEXT
);

CREATE TABLE IF NOT EXISTS ai_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT,
  author TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_created ON ai_messages (created_at DESC);

CREATE TABLE IF NOT EXISTS ai_memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  username TEXT,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_memories_user ON ai_memories (user_id, id DESC);

CREATE TABLE IF NOT EXISTS im_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  author TEXT NOT NULL,
  direction TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_im_messages_thread ON im_messages (conversation_id, id DESC);

CREATE TABLE IF NOT EXISTS visitor_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  type TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_visitor_events_user ON visitor_events (user_id, id DESC);
`;

const DEFAULT_WELCOME_MESSAGES: Array<{ language: string; template: string }> = [
  { language: 'en', template: 'Hey {username}, welcome to the room! Enjoy your stay.' },
  { language: 'en', template: 'Welcome, {username}! Feel free to relax and enjoy the music.' },
  { language: 'en', template: 'Hey there {username}! Glad you dropped by.' },
  { language: 'en', template: 'Welcome back, {username}! Good to see you again.' },
  { language: 'es', template: '¡Hola {username}, bienvenido a la sala! Disfruta tu estancia.' },
  { language: 'fr', template: 'Salut {username}, bienvenue dans la salle ! Bon séjour.' },
  { language: 'de', template: 'Hey {username}, willkommen im Raum! Viel Spaß.' },
  { language: 'pt', template: 'Oi {username}, bem-vindo à sala! Aproveite.' },
];

const DEFAULT_PERMISSIONS: Record<string, string> = {
  help: 'everyone',
  about: 'everyone',
  status: 'everyone',
  welcome: 'everyone',
  nowplaying: 'everyone',
  queue: 'everyone',
  play: 'moderator',
  pause: 'moderator',
  resume: 'moderator',
  skip: 'moderator',
  stop: 'moderator',
  volume: 'moderator',
  shuffle: 'moderator',
  repeat: 'moderator',
  position: 'owner',
  setposition: 'owner',
  resetposition: 'owner',
  ai: 'owner',
};

export function getDb(): DB {
  if (db) return db;
  const file = path.join(config.dataDir, 'assistant.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

function migrate(conn: DB): void {
  conn.exec(SCHEMA);
  // Column migrations for databases created by older builds.
  const columns = (conn.prepare("PRAGMA table_info(positions)").all() as Array<{ name: string }>).map((c) => c.name);
  if (!columns.includes('furnishing_id')) conn.exec('ALTER TABLE positions ADD COLUMN furnishing_id TEXT');
  if (!columns.includes('room_id')) conn.exec('ALTER TABLE positions ADD COLUMN room_id TEXT');
  const now = new Date().toISOString();
  const insertWelcome = conn.prepare(
    'INSERT INTO welcome_messages (language, template, enabled, created_at) VALUES (?, ?, 1, ?)',
  );
  const welcomeCount = (conn.prepare('SELECT COUNT(*) AS n FROM welcome_messages').get() as { n: number }).n;
  if (welcomeCount === 0) {
    const tx = conn.transaction(() => {
      for (const m of DEFAULT_WELCOME_MESSAGES) insertWelcome.run(m.language, m.template, now);
    });
    tx();
  }
  const perms = conn.prepare('INSERT OR IGNORE INTO command_permissions (command, role) VALUES (?, ?)');
  const txPermissions = conn.transaction(() => {
    for (const [command, role] of Object.entries(DEFAULT_PERMISSIONS)) perms.run(command, role);
  });
  txPermissions();
  // Older builds split the AI toggle into two permission rows; commands use `ai`.
  conn.prepare("DELETE FROM command_permissions WHERE command IN ('ai on','ai off')").run();
  conn.prepare("INSERT OR IGNORE INTO command_permissions (command, role) VALUES ('ai','owner')").run();
  conn
    .prepare(
      'INSERT OR IGNORE INTO playback_state (id, volume, updated_at) VALUES (1, ?, ?)',
    )
    .run(config.music.defaultVolume, now);
  console.log(`[db] SQLite ready: ${path.join(config.dataDir, 'assistant.db')}`);
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = null;
  }
}

/** Simple typed key/value settings on top of SQLite. */
export class SettingsRepo {
  private readonly conn: DB;
  constructor(conn: DB = getDb()) {
    this.conn = conn;
  }

  get(key: string): string | undefined {
    const row = this.conn.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value;
  }

  getJson<T>(key: string): T | undefined {
    const raw = this.get(key);
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return undefined;
    }
  }

  set(key: string, value: string): void {
    this.conn
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, new Date().toISOString());
  }

  setJson(key: string, value: unknown): void {
    this.set(key, JSON.stringify(value));
  }

  all(): Record<string, string> {
    const rows = this.conn.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  delete(key: string): void {
    this.conn.prepare('DELETE FROM settings WHERE key = ?').run(key);
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}
