import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { ImvuConnection } from '../dist/imvu/connection.js';

function makeRoom(participants: Array<{ userId: string }> = []) {
  const map = new Map();
  for (const p of participants) {
    map.set(p.userId, { userId: p.userId, user: { username: p.userId, displayName: p.userId } });
  }
  return { participants: map };
}

function makeBot() {
  const bot = new EventEmitter() as any;
  bot.rooms = new Map();
  bot.leave = async (roomId: string) => {
    bot.leftRooms.push(roomId);
  };
  bot.leftRooms = [];
  bot.join = async (roomId: string) => {
    const room = { id: roomId, name: `Room ${roomId}`, room: { ownerUsername: 'owner', occupancy: 1, capacity: 10, type: 'classic' } };
    bot.rooms.set(roomId, { room: room.room, participants: new Map() });
    return room;
  };
  return bot;
}

test('manual leave sets manualDeparture and does not schedule reconnect', async () => {
  const conn = new ImvuConnection() as any;
  const bot = makeBot();
  conn.bot = bot;
  conn.client = {};
  conn.roomId = '123';
  conn.state = 'online';
  conn.manualDeparture = false;

  await conn.leaveRoom();
  assert.equal(conn.manualDeparture, true);
  assert.deepEqual(bot.leftRooms, ['123']);

  conn.scheduleReconnect();
  assert.equal(conn.reconnectTimer, null);
});

test('unexpected roomLeave schedules reconnect', async () => {
  const conn = new ImvuConnection() as any;
  const bot = makeBot();
  conn.bot = bot;
  conn.client = {};
  conn.roomId = '123';
  conn.state = 'online';
  conn.manualDeparture = false;
  conn.booted = false;
  conn.attach(bot);
  bot.rooms.set('123', { participants: new Map() });

  bot.emit('roomLeave', { id: '123' }, 'timeout');
  assert.notEqual(conn.reconnectTimer, null);
  assert.equal(conn.state, 'error');
  if (conn.reconnectTimer) clearTimeout(conn.reconnectTimer);
});

test('room switching leaves the previous room before joining', async () => {
  const conn = new ImvuConnection() as any;
  const bot = makeBot();
  conn.bot = bot;
  conn.client = {};
  conn.roomId = '111';
  conn.state = 'online';
  bot.rooms.set('111', { participants: new Map() });

  await conn.joinRoom('222');
  assert.deepEqual(bot.leftRooms, ['111']);
  assert.equal(conn.roomId, '222');
  assert.equal(bot.rooms.has('222'), true);
});

test('participant presence is confirmed only when account id is in participants', () => {
  const conn = new ImvuConnection() as any;
  conn.account = { userId: 'bot-1' };
  conn.roomId = '123';
  conn.bot = {
    rooms: new Map([['123', { participants: new Map([['other', { userId: 'other', user: {} }]]) }]]),
  } as any;

  assert.equal(conn.participants().length, 1);
  assert.equal(conn.presence().inRoom, false);

  const room = conn.bot.rooms.get('123');
  room.participants.set('bot-1', { userId: 'bot-1', user: { username: 'bot', displayName: 'Bot' } });
  assert.equal(conn.presence().inRoom, true);
});

test('radio permission failure prevents station changes', async () => {
  const conn = new ImvuConnection() as any;
  conn.radio = { setStation: async () => {}, start: async () => {}, refresh: async () => ({}) };
  conn.radioPermission = { role: 'everyone', canRead: true, canControl: false, reason: 'missing permission' };
  conn.isOnline = () => true;
  await assert.rejects(() => conn.pushRadioStation('https://example.com/stream.mp3'), /missing permission/);
});

test('checkPresence does not treat an open session as presence', async () => {
  const conn = new ImvuConnection() as any;
  conn.account = { userId: 'bot-1' };
  conn.roomId = '123';
  conn.state = 'online';
  conn.isOnline = () => true;
  conn.bot = {
    rooms: new Map([['123', { participants: new Map() }]]),
  } as any;
  conn.participants = () => [];

  const result = await conn.checkPresence();
  assert.equal(result.present, false);
});