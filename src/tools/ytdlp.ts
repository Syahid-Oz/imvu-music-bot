import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { logger } from '../logger.js';

/**
 * yt-dlp lookup and automatic install.
 *
 * Hosts such as Wispbyte give no SSH, so the bot downloads the stand-alone
 * yt-dlp release once and keeps it in `<DATA_DIR>/bin`. The file is a single
 * executable; it needs no Python and no npm package.
 */

const RELEASE_BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
const DOWNLOAD_TIMEOUT_MS = 180_000;
const MIN_BINARY_BYTES = 1_000_000;

const PLATFORM_ASSETS: Record<string, string> = {
  'linux-x64': 'yt-dlp_linux',
  'linux-arm64': 'yt-dlp_linux_aarch64',
  'linux-arm': 'yt-dlp_linux_armv7l',
  'darwin-x64': 'yt-dlp_macos',
  'darwin-arm64': 'yt-dlp_macos',
  'win32-x64': 'yt-dlp.exe',
  'win32-ia32': 'yt-dlp_x86.exe',
};

let cached: string | null = null;
let inFlight: Promise<string> | null = null;

/**
 * Extra yt-dlp arguments. A cookies file fixes YouTube's "confirm you're not a bot"
 * check, which server addresses often trigger.
 */
export function ytdlpExtraArgs(): string[] {
  const file = config.tools.ytdlpCookies.trim();
  if (file && fs.existsSync(file)) return ['--cookies', file];
  return [];
}

/** Name the binary has on this machine. */
export function ytdlpBinaryName(): string {
  return process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
}

/** Where the automatic install keeps the binary. */
export function ytdlpCachePath(): string {
  return path.join(config.dataDir, 'bin', ytdlpBinaryName());
}

function assetForThisPlatform(): string | null {
  return PLATFORM_ASSETS[`${process.platform}-${process.arch}`] ?? null;
}

/** Find an executable by name on PATH. */
function findOnPath(name: string): string | null {
  if (!name) return null;
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, name);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Not in this directory.
    }
  }
  return null;
}

async function downloadBinary(target: string): Promise<void> {
  const asset = assetForThisPlatform();
  if (!asset) {
    throw new Error(
      `Automatic yt-dlp install does not support ${process.platform}/${process.arch}. Set YTDLP_PATH to a yt-dlp executable.`,
    );
  }
  const url = `${RELEASE_BASE}${asset}`;
  logger.info('music', 'Downloading yt-dlp. This happens once.', { url });
  const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`The yt-dlp download failed with HTTP ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length < MIN_BINARY_BYTES) {
    throw new Error(`The yt-dlp download is too small (${bytes.length} bytes). The release URL may have changed.`);
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const partial = `${target}.part`;
  fs.writeFileSync(partial, bytes);
  fs.chmodSync(partial, 0o755);
  fs.renameSync(partial, target);
  logger.info('music', 'yt-dlp is installed', { path: target, bytes: bytes.length });
}

/**
 * Return a usable yt-dlp executable path.
 *
 * Order: `YTDLP_PATH` when it names a file, then PATH, then the cached download,
 * then a fresh download. Throws a clear error when nothing works.
 */
export async function ensureYtDlp(): Promise<string> {
  if (cached && fs.existsSync(cached)) return cached;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    const configured = config.tools.ytdlp.trim();
    const looksLikePath = configured.includes('/') || configured.includes('\\');
    if (looksLikePath) {
      if (!fs.existsSync(configured)) {
        throw new Error(`YTDLP_PATH points to ${configured}, but that file does not exist.`);
      }
      cached = configured;
      return configured;
    }

    const onPath = findOnPath(configured || ytdlpBinaryName());
    if (onPath) {
      cached = onPath;
      return onPath;
    }

    const cachePath = ytdlpCachePath();
    if (fs.existsSync(cachePath)) {
      cached = cachePath;
      return cachePath;
    }

    if (!config.tools.ytdlpAutoInstall) {
      throw new Error(
        'yt-dlp was not found. Set YTDLP_PATH to its full path, or set YTDLP_AUTO_INSTALL=true to download it.',
      );
    }

    try {
      await downloadBinary(cachePath);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`yt-dlp is not installed and the automatic download failed: ${reason}`);
    }
    cached = cachePath;
    return cachePath;
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}
