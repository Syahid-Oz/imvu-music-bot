import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImvuConnection } from '../dist/imvu/connection.js';

function makeConversation(id: string, name: string, group = false) {
  return { id, name, group, say: async () => {} };
}

test('conversationList reports open IM threads', () => {
  const conn = new ImvuConnection() as any;
  const conversations = new Map([
    ['c1', makeConversation('c1', 'Alice')],
    ['c2', makeConversation('c2', 'Alice, Bob', true)],
  ]);
  conn.bot = { conversations };

  assert.deepEqual(conn.conversationList(), [
    { id: 'c1', name: 'Alice', group: false },
    { id: 'c2', name: 'Alice, Bob', group: true },
  ]);
});

test('sendDirectMessage refuses when the client is not connected', async () => {
  const conn = new ImvuConnection() as any;
  await assert.rejects(() => conn.sendDirectMessage('c1', 'hello'), /not signed in/i);
});

test('sendDirectMessage refuses an unknown conversation instead of inventing one', async () => {
  const conn = new ImvuConnection() as any;
  conn.bot = { conversations: new Map() };
  conn.state = 'online';
  await assert.rejects(() => conn.sendDirectMessage('missing', 'hello'), /not open/i);
});
