import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imvu-ai-test-'));
process.env.DATA_DIR = dataDir;
process.env.AI_ENABLED = 'true';
process.env.AI_CHATTINESS = '0';

const { AiAssistant } = await import('../dist/ai/assistant.js');
const { closeDb } = await import('../dist/db/index.js');

after(() => {
  closeDb();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function message(overrides: Record<string, unknown> = {}) {
  return {
    userId: 'user-1',
    username: 'alice',
    displayName: 'Alice',
    text: 'hello there',
    whisper: false,
    isCommand: false,
    sourceType: 'conversation' as const,
    conversationId: 'c1',
    receivedAt: new Date(),
    reply: async () => {},
    ...overrides,
  } as any;
}

test('a private IM is always treated as addressed to the bot', () => {
  const ai = new AiAssistant();
  const decision = ai.shouldRespond(message());
  assert.equal(decision.respond, true);
  assert.equal(decision.reason, 'mentioned');
});

test('a room line that does not mention the bot is ignored with zero chattiness', () => {
  const ai = new AiAssistant();
  const decision = ai.shouldRespond(
    message({ sourceType: 'room', conversationId: null, text: 'talking among ourselves' }),
  );
  assert.equal(decision.respond, false);
});

test('commands are never answered by the AI', () => {
  const ai = new AiAssistant();
  const decision = ai.shouldRespond(message({ isCommand: true, text: '!play song' }));
  assert.equal(decision.respond, false);
  assert.equal(decision.reason, 'command');
});
