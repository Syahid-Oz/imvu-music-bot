import { config as loadEnv } from 'dotenv';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

loadEnv();

const require = createRequire(import.meta.url);

/** Path of a static tool package, when it is installed. These are optional. */
function optionalTool(pkg: string, pick: (mod: unknown) => string | null): string {
  try {
    const found = pick(require(pkg));
    if (found && fs.existsSync(found)) return found;
  } catch {
    // The package is not installed; fall back to the system binary.
  }
  return '';
}

function modulePath(mod: unknown): string | null {
  if (typeof mod === 'string') return mod;
  const value = (mod as { path?: unknown } | null)?.path;
  return typeof value === 'string' ? value : null;
}

const staticFfmpeg =
  optionalTool('ffmpeg-static', modulePath) || optionalTool('@ffmpeg-installer/ffmpeg', modulePath);
const staticFfprobe =
  optionalTool('ffprobe-static', modulePath) || optionalTool('@ffprobe-installer/ffprobe', modulePath);

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function float(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

const dataDir = path.resolve(process.env.DATA_DIR || './data');
fs.mkdirSync(dataDir, { recursive: true });

const sessionSecret = process.env.SESSION_SECRET || '';
const generatedSecret = !sessionSecret;

export const config = {
  env: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  dataDir,
  // Panels such as Wispbyte give the allocated port as SERVER_PORT.
  port: int(process.env.SERVER_PORT || process.env.PORT, 3000),
  host: process.env.HOST || '0.0.0.0',
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),
  trustProxy: bool(process.env.TRUST_PROXY, false),
  sessionSecret: sessionSecret || crypto.randomBytes(32).toString('hex'),
  generatedSecret,
  admin: {
    username: process.env.ADMIN_USERNAME || 'admin',
    password: process.env.ADMIN_PASSWORD || '',
    passwordHash: process.env.ADMIN_PASSWORD_HASH || '',
  },
  logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
  logToDb: bool(process.env.LOG_TO_DB, true),
  imvu: {
    username: process.env.IMVU_USERNAME || '',
    password: process.env.IMVU_PASSWORD || '',
    ownerId: process.env.IMVU_OWNER_ID || '',
    roomId: process.env.IMVU_ROOM_ID || '',
    roomName: process.env.IMVU_ROOM_NAME || '',
    enabled: bool(process.env.IMVU_ENABLED, true),
    autoJoin: bool(process.env.IMVU_AUTO_JOIN, true),
    botName: process.env.BOT_NAME || 'Aria',
    prefix: process.env.BOT_PREFIX || '!',
    cookiePath: path.join(dataDir, 'imvu-cookies.json'),
  },
  ai: {
    enabled: bool(process.env.AI_ENABLED, false),
    provider: (process.env.AI_PROVIDER || 'openai').toLowerCase() as 'openai' | 'ollama' | 'none',
    baseUrl: process.env.AI_BASE_URL || 'https://api.openai.com/v1',
    apiKey: process.env.AI_API_KEY || '',
    model: process.env.AI_MODEL || 'gpt-4o-mini',
    temperature: float(process.env.AI_TEMPERATURE, 0.8),
    maxContext: int(process.env.AI_MAX_CONTEXT, 12),
    chattiness: float(process.env.AI_CHATTINESS, 0.35),
    cooldownMs: int(process.env.AI_COOLDOWN_MS, 8000),
    rateLimitPerMinute: int(process.env.AI_RATE_LIMIT_PER_MINUTE, 6),
    ollamaUrl: process.env.OLLAMA_URL || 'http://127.0.0.1:11434',
    systemPrompt:
      process.env.AI_SYSTEM_PROMPT ||
      'You are a friendly, casual and welcoming virtual host in an IMVU room. Keep replies short (under 240 characters), natural and social. Never say you are an AI language model. Do not use markdown.',
    personality:
      process.env.AI_PERSONALITY ||
      'Friendly, warm, casual and welcoming. Playful but respectful. Never robotic.',
  },
  music: {
    enabled: bool(process.env.MUSIC_ENABLED, true),
    mode: (process.env.MUSIC_MODE || 'radio').toLowerCase() as 'radio' | 'local',
    streamPort: int(process.env.MUSIC_STREAM_PORT, 3001),
    // Serve the MP3 stream on the dashboard port. Needed on hosts with one port.
    sharedPort: bool(process.env.MUSIC_STREAM_SHARED_PORT, false),
    streamToken: process.env.MUSIC_STREAM_TOKEN || '',
    publicStreamUrl: (process.env.MUSIC_PUBLIC_STREAM_URL || '').replace(/\/$/, ''),
    defaultVolume: int(process.env.MUSIC_DEFAULT_VOLUME, 80),
    autoPushRadio: bool(process.env.MUSIC_AUTO_PUSH_RADIO, true),
    maxQueue: Math.max(1, int(process.env.MUSIC_MAX_QUEUE, 50)),
  },
  tools: {
    ffmpeg: process.env.FFMPEG_PATH || staticFfmpeg || 'ffmpeg',
    ffprobe: process.env.FFPROBE_PATH || staticFfprobe || 'ffprobe',
    ytdlp: process.env.YTDLP_PATH || 'yt-dlp',
    // Download the yt-dlp binary when it is missing. Needed on hosts without SSH.
    ytdlpAutoInstall: bool(process.env.YTDLP_AUTO_INSTALL, true),
    // Optional cookies.txt file. YouTube asks for cookies on many server addresses.
    ytdlpCookies: process.env.YTDLP_COOKIES_FILE || '',
  },
  version: '1.0.0',
} as const;

export type AppConfig = typeof config;

if (config.generatedSecret) {
  console.warn('[config] SESSION_SECRET is not set. A random secret is used; dashboard sessions end on restart.');
}
