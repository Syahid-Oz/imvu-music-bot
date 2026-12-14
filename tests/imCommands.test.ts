import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imvu-commands-test-'));
process.env.DATA_DIR = dataDir;

const { canRunCommand } = await import('../dist/imvu/commands.js');
const { closeDb } = await import('../dist/db/index.js');

after(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const privateIm = { type: 'conversation' as const };
const groupIm = { type: 'conversation' as const, group: true };
const room = { type: 'room' as const };

test('a normal visitor can run moderator commands in a private IM', () => {
  assert.equal(canRunCommand('play', 'everyone', privateIm), true);
  assert.equal(canRunCommand('skip', 'everyone', privateIm), true);
});

test('a normal visitor can still run public commands in a private IM', () => {
  assert.equal(canRunCommand('help', 'everyone', privateIm), true);
  assert.equal(canRunCommand('status', 'everyone', privateIm), true);
});

test('owner and admin commands stay protected in a private IM', () => {
  assert.equal(canRunCommand('ai', 'everyone', privateIm), false);
  assert.equal(canRunCommand('setposition', 'everyone', privateIm), false);
  assert.equal(canRunCommand('ai', 'admin', privateIm), true);
});

test('rooms keep the normal role hierarchy', () => {
  assert.equal(canRunCommand('play', 'everyone', room), false);
  assert.equal(canRunCommand('play', 'moderator', room), true);
  assert.equal(canRunCommand('ai', 'moderator', room), false);
  assert.equal(canRunCommand('ai', 'owner', room), true);
});

test('group IMs do not gain extra permissions', () => {
  assert.equal(canRunCommand('play', 'everyone', groupIm), false);
  assert.equal(canRunCommand('play', 'moderator', groupIm), true);
});
