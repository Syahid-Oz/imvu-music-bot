import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { ensureYtDlp, ytdlpExtraArgs } from '../tools/ytdlp.js';

export interface ResolvedTrack {
  /** What to give the playback engine: a local path or a URL. */
  input: string;
  streamUrl: string | null;
  title: string;
  artist: string | null;
  durationMs: number | null;
  thumbnail: string | null;
  isLive: boolean;
  source: 'youtube' | 'url' | 'file' | 'search' | 'stream';
}

const AUDIO_EXTENSIONS = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|webm)(\?.*)?$/i;
const RADIO_HINT = /\.(m3u8?|pls)(\?.*)?$|radio|stream|listen|live/i;

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** YouTube's "confirm you're not a bot" page. Common on server addresses. */
export class YouTubeBlockedError extends Error {
  constructor() {
    super(
      'YouTube blocked this server address. Add a cookies file with YTDLP_COOKIES_FILE, or use a direct MP3 URL or an uploaded MP3 file.',
    );
    this.name = 'YouTubeBlockedError';
  }
}

function run(cmd: string, args: string[], timeoutMs = 45_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGKILL');
        reject(new Error(`${path.basename(cmd)} timed out after ${Math.round(timeoutMs / 1000)}s`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.length > 8 * 1024 * 1024) child.kill('SIGKILL');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 64 * 1024) stderr = stderr.slice(-32 * 1024);
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error.code === 'ENOENT') reject(new Error(`${cmd} was not found. Install it and set the matching path variable.`));
      else reject(error);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(cmd)} exited with ${code}: ${stderr.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}

interface YtDlpInfo {
  title?: string;
  track?: string;
  artist?: string;
  uploader?: string;
  channel?: string;
  duration?: number;
  thumbnail?: string;
  webpage_url?: string;
  url?: string;
  is_live?: boolean;
  entries?: YtDlpInfo[];
}

/** Read a local file's duration with ffprobe when it is available. */
async function probeDuration(file: string): Promise<number | null> {
  try {
    const { stdout } = await run(
      config.tools.ffprobe,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file],
      10_000,
    );
    const seconds = Number(stdout.trim());
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
  } catch {
    return null;
  }
}

/** Resolve any supported input into a playable track with metadata. */
export async function resolveTrack(rawInput: string): Promise<ResolvedTrack> {
  const input = rawInput.trim();
  if (!input) throw new Error('No track or URL was given.');

  const localPath = path.resolve(input);
  if (fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
    const title = path.basename(localPath).replace(/\.[^.]+$/, '');
    return {
      input: localPath,
      streamUrl: null,
      title,
      artist: null,
      durationMs: await probeDuration(localPath),
      thumbnail: null,
      isLive: false,
      source: 'file',
    };
  }

  if (isHttpUrl(input)) {
    if (AUDIO_EXTENSIONS.test(input) || RADIO_HINT.test(input)) {
      const isPlaylist = /\.(m3u8?|pls)(\?.*)?$/i.test(input);
      return {
        input,
        streamUrl: input,
        title: decodeURIComponent(input.split('/').pop()?.split('?')[0] || 'Audio stream'),
        artist: null,
        durationMs: null,
        thumbnail: null,
        isLive: isPlaylist || /radio|stream|listen|live/i.test(input) || !AUDIO_EXTENSIONS.test(input),
        source: isPlaylist ? 'stream' : 'url',
      };
    }
    return resolveWithYtDlp(input, 'url');
  }

  try {
    return await resolveWithYtDlp(`ytsearch1:${input}`, 'search');
  } catch (error) {
    // YouTube blocks many server addresses. Search SoundCloud instead, which
    // does not ask for a sign-in and still needs only yt-dlp.
    if (!(error instanceof YouTubeBlockedError)) throw error;
    logger.info('music', 'YouTube blocked this server; searching SoundCloud instead', { query: input });
    return resolveWithYtDlp(`scsearch1:${input}`, 'search');
  }
}

async function resolveWithYtDlp(target: string, source: 'url' | 'search'): Promise<ResolvedTrack> {
  const ytdlp = await ensureYtDlp();
  let stdout: string;
  try {
    ({ stdout } = await run(ytdlp, [
      ...ytdlpExtraArgs(),
      '-J',
      '--no-playlist',
      '--no-warnings',
      '--socket-timeout',
      '15',
      target,
    ]));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/sign in to confirm|not a bot/i.test(message)) throw new YouTubeBlockedError();
    throw error;
  }
  const parsed = JSON.parse(stdout) as YtDlpInfo;
  const info = parsed.entries?.[0] ?? parsed;
  if (!info || !info.title) throw new Error('No result was found for that input.');
  const durationMs = typeof info.duration === 'number' ? Math.round(info.duration * 1000) : null;
  const webUrl = info.webpage_url || (source === 'url' ? target : null);
  return {
    input: webUrl || target,
    streamUrl: webUrl,
    title: info.track || info.title,
    artist: info.artist || info.uploader || info.channel || null,
    durationMs,
    thumbnail: info.thumbnail || null,
    isLive: Boolean(info.is_live),
    source: source === 'url' ? 'youtube' : 'search',
  };
}


