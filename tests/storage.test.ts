import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Use a throwaway data directory so the test never touches the real database.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imvu-assistant-test-'));
process.env.DATA_DIR = dataDir;

const { getDb, closeDb } = await import('../dist/db/index.js');
const { MemoryRepo, ImRepo } = await import('../dist/db/repositories.js');

after(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('migrations create the inbox and memory tables', () => {
  const names = (getDb().prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
  for (const table of ['ai_memories', 'im_messages', 'visitor_events']) {
    assert.equal(names.includes(table), true, `${table} should exist`);
  }
});

test('memory is stored per visitor and can be cleared', () => {
  const repo = new MemoryRepo();
  repo.add('user-1', 'Alice', 'Alice: I love synthwave');
  repo.add('user-1', 'Alice', 'Aria: Nice taste!');
  repo.add('user-2', 'Bob', 'Bob: Hello');

  assert.equal(repo.count(), 3);
  assert.equal(repo.recentForUser('user-1', 5).length, 2);
  assert.equal(repo.recentForUser('user-1', 5)[0]?.content, 'Alice: I love synthwave');

  const users = repo.users();
  assert.equal(users.length, 2);
  assert.equal(users.find((user) => user.user_id === 'user-1')?.entries, 2);

  assert.equal(repo.clearUser('user-1'), 2);
  assert.equal(repo.count(), 1);
  assert.equal(repo.clearAll(), 1);
  assert.equal(repo.count(), 0);
});

test('IM history keeps threads in order', () => {
  const repo = new ImRepo();
  repo.add({ conversationId: 'c1', userId: 'u1', author: 'Alice', direction: 'in', content: 'Hi' });
  repo.add({ conversationId: 'c1', userId: 'u1', author: 'Aria', direction: 'out', content: 'Hello Alice' });
  repo.add({ conversationId: 'c2', userId: 'u2', author: 'Bob', direction: 'in', content: 'Yo' });

  const messages = repo.messages('c1');
  assert.deepEqual(
    messages.map((message) => `${message.direction}:${message.content}`),
    ['in:Hi', 'out:Hello Alice'],
  );

  const threads = repo.threads();
  assert.equal(threads.length, 2);
  assert.equal(threads[0]?.conversation_id, 'c2');
  assert.equal(threads.find((thread) => thread.conversation_id === 'c1')?.messages, 2);
  assert.equal(repo.count(), 3);
});
