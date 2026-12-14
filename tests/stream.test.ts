import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Mp3StreamServer } from '../dist/music/stream.js';

function makeResponse() {
  const res = new EventEmitter() as any;
  res.destroyed = false;
  res.writableEnded = false;
  res.writableLength = 0;
  res.write = () => true;
  res.writeHead = () => res;
  res.setHeader = () => res;
  res.end = () => {
    res.writableEnded = true;
    res.emit('close');
  };
  res.destroy = () => {
    res.destroyed = true;
    res.emit('close');
  };
  return res;
}

function makeRequest() {
  const req = new EventEmitter() as any;
  req.socket = { remoteAddress: '127.0.0.1' };
  req.aborted = false;
  req.url = '/stream/audio.mp3';
  return req;
}

test('stream tracks and cleans up listeners on response close', () => {
  const stream = new Mp3StreamServer();
  const req = makeRequest();
  const res = makeResponse();
  stream.handle(req, res);
  assert.equal(stream.listenerCount, 1);

  res.emit('close');
  assert.equal(stream.listenerCount, 0);
});

test('stream removes listeners when requests are aborted', () => {
  const stream = new Mp3StreamServer();
  const req = makeRequest();
  const res = makeResponse();
  stream.handle(req, res);
  assert.equal(stream.listenerCount, 1);

  req.aborted = true;
  req.emit('aborted');
  assert.equal(stream.listenerCount, 0);
});

test('stream disconnects slow listeners instead of growing buffers', () => {
  const stream = new Mp3StreamServer();
  const req = makeRequest();
  const res = makeResponse();
  res.writableLength = 2 * 1024 * 1024;
  stream.handle(req, res);
  assert.equal(stream.listenerCount, 1);

  stream.write(Buffer.from('audio'));
  assert.equal(stream.listenerCount, 0);
  assert.equal(res.destroyed, true);
});

test('one listener disconnecting does not affect another', () => {
  const stream = new Mp3StreamServer();
  const req1 = makeRequest();
  const res1 = makeResponse();
  const req2 = makeRequest();
  const res2 = makeResponse();
  stream.handle(req1, res1);
  stream.handle(req2, res2);
  assert.equal(stream.listenerCount, 2);

  res1.emit('close');
  assert.equal(stream.listenerCount, 1);
});