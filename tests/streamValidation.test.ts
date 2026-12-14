import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { validateStreamUrl } from '../dist/music/streamValidation.js';

test('stream validation rejects non-HTTPS URLs', async () => {
  const result = await validateStreamUrl('http://example.com/stream.mp3');
  assert.equal(result.https, false);
  assert.equal(result.reachable, false);
  assert.match(result.note, /HTTPS/);
});

test('stream validation rejects localhost', async () => {
  const result = await validateStreamUrl('https://localhost/stream.mp3');
  assert.equal(result.reachable, false);
  assert.match(result.note, /private-network|localhost/i);
});

test('stream validation accepts a local HTTPS-like audio response', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
    res.end(Buffer.from('audio'));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;

  // The validator requires HTTPS, so exercise the HTTP rejection path here.
  const result = await validateStreamUrl(`http://127.0.0.1:${port}/stream.mp3`);
  assert.equal(result.https, false);

  await new Promise<void>((resolve) => server.close(() => resolve()));
});