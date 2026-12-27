import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { generateKeyPairSync, sign } from 'node:crypto';
import { SocketTestHelper, ensureServer, stopServer, TEST_ADMIN_PASSWORD } from './test-helpers.ts';
import { RejectReason } from '../../server/protocol.ts';
import type { ChatMessage, StatePatch } from '../../server/protocol.ts';

before(() => ensureServer());
after(() => stopServer());

const own = (patch: StatePatch): ChatMessage[] => (patch.chat?.kind === 'thread' ? patch.chat.messages : []);
const threads = (patch: StatePatch) => (patch.roomChat?.kind === 'threads' ? patch.roomChat.threads : []);

async function admin(name: string): Promise<SocketTestHelper> {
  const helper = new SocketTestHelper();
  await helper.open(name);
  const authed = helper.waitForState((patch) => patch.isAdmin === true && patch.roomChat?.kind === 'threads');
  helper.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
  await authed;
  return helper;
}

/** An app on a phone: a new key, proven, its chat open. */
async function phone(name: string, watcher: SocketTestHelper, showsChat = true): Promise<{ app: SocketTestHelper; id: string }> {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const app = new SocketTestHelper();
  const listed = watcher.waitForState((patch) => patch.devices?.some((d) => d.name === name && d.hasKey) === true);
  const { ready, state } = await app.open(name, publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), showsChat);
  assert.deepEqual(state.chat, { kind: 'unidentified' }, 'nobody\'s until the key is proven');
  assert.deepEqual(state.roomChat, { kind: 'notAdmin' });
  const opened = app.waitForState((patch) => patch.chat?.kind === 'thread');
  const signature = sign('sha256', Buffer.from(ready.challenge, 'base64'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');
  app.invoke('proveDevice', { signature });
  assert.deepEqual(own(await opened), []);
  return { app, id: (await listed).devices!.find((d) => d.name === name && d.hasKey)!.id };
}

describe('Writing to the broadcast room', () => {
  test('a message reaches its sender and the broadcast room, no other phone; it is confirmed, and answered', async () => {
    const room = await admin('chat-room');
    const first = await phone('chat-phone-1', room);
    const other = await phone('chat-phone-2', room);
    try {
      const mine = first.app.waitForState((patch) => own(patch).length === 1);
      const seen = room.waitForState((patch) => threads(patch).some((thread) => thread.device === first.id));
      const quiet = other.app.expectNoState((patch) => patch.chat !== undefined || patch.roomChat !== undefined, 500);
      first.app.invoke('sendChat', { id: 'm1', text: ' 화면이 안 나옵니다 ' });
      const [message] = own(await mine);
      assert.equal(message!.text, '화면이 안 나옵니다');
      assert.equal(message!.from === 'device' && message!.confirmed, false);
      assert.equal(threads(await seen).find((thread) => thread.device === first.id)!.name, 'chat-phone-1');

      const confirmed = first.app.waitForState((patch) => own(patch).some((m) => m.from === 'device' && m.confirmed));
      room.invoke('confirmChat', { device: first.id, upTo: 'm1' });
      await confirmed;

      const answered = first.app.waitForState((patch) => own(patch).at(-1)?.from === 'room');
      room.invoke('sendChatTo', { device: first.id, id: 'r1', text: '확인하겠습니다' });
      assert.equal(own(await answered).at(-1)!.text, '확인하겠습니다');

      const read = room.waitForState((patch) =>
        threads(patch).find((thread) => thread.device === first.id)?.messages.some((m) => m.id === 'r1' && m.confirmed) === true);
      first.app.invoke('confirmOwnChat', { upTo: 'r1' });
      await read;
      assert.equal(await quiet, true, 'the other phone is told nothing');
      assert.deepEqual((await other.app.read()).chat, { kind: 'thread', messages: [] });
      assert.deepEqual((await other.app.read()).roomChat, { kind: 'notAdmin' });
    } finally {
      first.app.disconnect();
      other.app.disconnect();
      room.disconnect();
    }
  });

  test('a chat taken off the dashboard is told to the broadcast room, not to the phone', async () => {
    const room = await admin('chat-room-dismiss');
    const { app, id } = await phone('chat-phone-dismiss', room);
    const offDashboard = (patch: StatePatch) => threads(patch).find((thread) => thread.device === id)?.offDashboard;
    try {
      const written = room.waitForState((patch) => offDashboard(patch) === false);
      app.invoke('sendChat', { id: 'm1', text: '화면이 안 나옵니다' });
      await written;
      app.invoke('dismissChat', { device: id, upTo: 'm1' });
      assert.equal(await app.waitForRejected('dismissChat'), RejectReason.NOT_ADMIN);
      for (const args of [{ device: id, upTo: 'nothing' }, { device: 'key:none', upTo: 'm1' }, { device: id }]) {
        room.invoke('dismissChat', args);
        assert.equal(await room.waitForRejected('dismissChat'), RejectReason.INVALID_VALUE);
      }
      const quiet = app.expectNoState((patch) => patch.chat !== undefined, 500);
      const off = room.waitForState((patch) => offDashboard(patch) === true);
      room.invoke('dismissChat', { device: id, upTo: 'm1' });
      await off;
      assert.equal(await quiet, true);
      const back = room.waitForState((patch) => offDashboard(patch) === false);
      app.invoke('sendChat', { id: 'm2', text: '아직 안 나옵니다' });
      await back;
    } finally {
      app.disconnect();
      room.disconnect();
    }
  });

  test('taken while the panel is locked', async () => {
    const room = await admin('chat-room-lock');
    const { app } = await phone('chat-phone-locked', room);
    try {
      const locked = app.waitForState((patch) => patch.adminLock === true);
      room.write('adminLock', true);
      await locked;
      const mine = app.waitForState((patch) => own(patch).length === 1);
      app.invoke('sendChat', { id: 'm1', text: '들리십니까' });
      await mine;
    } finally {
      const open = room.waitForState((patch) => patch.adminLock === false);
      room.write('adminLock', false);
      await open;
      app.disconnect();
      room.disconnect();
    }
  });

  test('the room may write first, but only to a device that shows its chat', async () => {
    const room = await admin('chat-room-first');
    const shows = await phone('chat-phone-shows', room);
    const older = await phone('chat-phone-older', room, false);
    try {
      const told = shows.app.waitForState((patch) => own(patch).length === 1);
      room.invoke('sendChatTo', { device: shows.id, id: 'r1', text: '강단 마이크 꺼 주십시오' });
      await told;
      for (const device of [older.id, 'key:none', undefined]) {
        room.invoke('sendChatTo', { device, id: 'r2', text: '네' });
        assert.equal(await room.waitForRejected('sendChatTo'), RejectReason.INVALID_VALUE);
      }
    } finally {
      shows.app.disconnect();
      older.app.disconnect();
      room.disconnect();
    }
  });

  test('refused: a client with no key, an empty message, and the room\'s commands from anyone but an admin', async () => {
    const room = await admin('chat-room-refuse');
    const { app, id } = await phone('chat-phone-refuse', room);
    const keyless = new SocketTestHelper();
    try {
      const { state } = await keyless.open('chat-phone-refuse');
      assert.deepEqual(state.chat, { kind: 'unidentified' }, 'a name opens nobody\'s chat');
      keyless.invoke('sendChat', { id: 'm1', text: '네' });
      assert.equal(await keyless.waitForRejected('sendChat'), RejectReason.INVALID_VALUE);
      app.invoke('sendChat', { id: 'm1', text: '   ' });
      assert.equal(await app.waitForRejected('sendChat'), RejectReason.INVALID_VALUE);
      app.invoke('sendChatTo', { device: id, id: 'r1', text: '네' });
      assert.equal(await app.waitForRejected('sendChatTo'), RejectReason.NOT_ADMIN);
      app.invoke('confirmChat', { device: id, upTo: 'm1' });
      assert.equal(await app.waitForRejected('confirmChat'), RejectReason.NOT_ADMIN);
      keyless.invoke('confirmOwnChat', { upTo: 'm1' });
      assert.equal(await keyless.waitForRejected('confirmOwnChat'), RejectReason.INVALID_VALUE);
      app.invoke('confirmOwnChat', { upTo: 'nothing' });
      assert.equal(await app.waitForRejected('confirmOwnChat'), RejectReason.INVALID_VALUE);
      room.invoke('confirmChat', { device: id, upTo: 'nothing' });
      assert.equal(await room.waitForRejected('confirmChat'), RejectReason.INVALID_VALUE);
    } finally {
      keyless.disconnect();
      app.disconnect();
      room.disconnect();
    }
  });

  test('everybody\'s chat comes with admin and goes with it', async () => {
    const room = await admin('chat-room-grant');
    const { app, id } = await phone('chat-phone-grant', room);
    try {
      const granted = app.waitForState((patch) => patch.isAdmin === true);
      room.invoke('grantDeviceAdmin', { id });
      assert.equal((await granted).roomChat?.kind, 'threads');
      const revoked = app.waitForState((patch) => patch.isAdmin === false);
      room.invoke('revokeDeviceAdmin', { id });
      assert.deepEqual((await revoked).roomChat, { kind: 'notAdmin' });
    } finally {
      app.disconnect();
      room.disconnect();
    }
  });
});
