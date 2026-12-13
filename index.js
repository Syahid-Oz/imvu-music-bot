#!/usr/bin/env node
/**
 * Panel launcher.
 *
 * Wispbyte and other Pterodactyl-style panels start the file named in JS_FILE,
 * which defaults to "index.js" in the server root. The TypeScript build writes
 * to dist/, so this file installs packages and builds the project when needed,
 * then loads the real entry point.
 *
 * You can also use "node index.js" as the startup command.
 */
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
process.chdir(root);

const distEntry = path.join(root, 'dist', 'index.js');
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function npm(args) {
  // The panel image puts npm in PATH. Fall back to the usual image location.
  const candidates = [npmBin, '/usr/local/bin/npm', '/usr/bin/npm'];
  for (const bin of candidates) {
    const result = spawnSync(bin, args, {
      cwd: root,
      stdio: 'inherit',
      env: { ...process.env, npm_config_update_notifier: 'false' },
    });
    if (result.error && result.error.code === 'ENOENT') continue;
    if (result.error) throw result.error;
    return result.status ?? 1;
  }
  console.error('[start] npm was not found. Use the Node.js image for this server.');
  return 1;
}

function mainVersion() {
  try {
    return JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

if (!existsSync(path.join(root, 'package.json'))) {
  console.error('[start] package.json is not in the server root.');
  console.error('[start] Upload the project files to /home/container and try again.');
  process.exit(1);
}

const forceBuild = ['1', 'true', 'yes'].includes(String(process.env.FORCE_BUILD ?? '').toLowerCase());

if (forceBuild || !existsSync(distEntry)) {
  console.log(`[start] Building IMVU Room Assistant ${mainVersion()}...`);

  console.log('[start] Installing packages...');
  // --include=dev is needed because NODE_ENV=production skips TypeScript.
  if (npm(['install', '--no-audit', '--no-fund', '--include=dev']) !== 0) {
    console.error('[start] npm install failed. Read the log above, then restart.');
    process.exit(1);
  }

  console.log('[start] Compiling TypeScript...');
  if (npm(['run', 'build']) !== 0) {
    console.error('[start] npm run build failed. Read the log above, then restart.');
    process.exit(1);
  }
}

if (!existsSync(distEntry)) {
  console.error('[start] dist/index.js is still missing after the build.');
  console.error('[start] Check that the zip unpacked src/ and tsconfig.json into /home/container.');
  process.exit(1);
}

await import(pathToFileURL(distEntry).href);
