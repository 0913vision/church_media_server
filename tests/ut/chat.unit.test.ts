import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHAT_CONFIG } from '../../server/constants/chatConfig.ts';

// Note(yoochan.kim): the logger reads env as it loads, so it is set before the chat comes in.
process.env.LOG_LEVEL ??= 'error';
const { default: Chat, asDraft } = await import('../../server/chat/Chat.ts');

const PHONE = { id: 'key:aa', name: 'Pro14' };
const TABLET = { id: 'key:bb', name: '본당 태블릿' };

function chat(file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cms-chat-')), 'chat.json')) {
  const clock = { at: new Date('2026-12-27T10:00:00.000') };
  const later = (ms: number): void => { clock.at = new Date(clock.at.getTime() + ms); };
  const boot = () => new Chat(file, () => clock.at);
  return { chat: boot(), boot, later, file };
}

const DAY_MS = 24 * 60 * 60 * 1000;

describe('The chat between a device and the broadcast room', () => {
  test('each device has a thread of its own, the one written in last first, and all of it is there after a restart', () => {
    const { chat: room, boot, later } = chat();
    room.fromDevice(PHONE, { id: '1', text: '화면이 안 나옵니다' });
    later(1000);
    room.fromRoom(TABLET, { id: '2', text: '마이크 켜 주십시오' });
    assert.deepEqual(room.list().map((thread) => thread.device), [TABLET.id, PHONE.id]);
    assert.deepEqual(room.messagesOf(PHONE.id), [
      { from: 'device', id: '1', text: '화면이 안 나옵니다', at: '2026-12-27T10:00:00.000', confirmed: false },
    ]);
    assert.deepEqual(boot().list(), room.list());
  });

  test('a message sent twice is kept once', () => {
    const { chat: room } = chat();
    room.fromDevice(PHONE, { id: '1', text: '하나' });
    room.fromDevice(PHONE, { id: '1', text: '하나' });
    assert.equal(room.messagesOf(PHONE.id).length, 1);
  });

  test('confirming reaches up to the message named and no further; an answer confirms all before it', () => {
    const { chat: room } = chat();
    for (const id of ['1', '2', '3']) room.fromDevice(PHONE, { id, text: id });
    const confirmed = () => room.messagesOf(PHONE.id).map((message) => message.from === 'device' && message.confirmed);
    assert.equal(room.confirmUpTo(PHONE.id, 'device', '2'), true);
    assert.deepEqual(confirmed(), [true, true, false]);
    assert.equal(room.confirmUpTo(PHONE.id, 'device', 'x'), false);
    assert.equal(room.confirmUpTo(TABLET.id, 'device', '1'), false);
    room.fromRoom(PHONE, { id: '4', text: '네' });
    assert.deepEqual(confirmed().slice(0, 3), [true, true, true]);
    assert.equal(room.confirmUpTo(PHONE.id, 'device', '4'), false, 'the room\'s own is nothing to confirm');
  });

  test('what the room wrote is read by the device up to the message named; writing back says nothing of it', () => {
    const { chat: room, boot } = chat();
    for (const id of ['1', '2', '3']) room.fromRoom(PHONE, { id, text: id });
    room.fromDevice(PHONE, { id: '4', text: '넷' });
    const read = (of = room) => of.messagesOf(PHONE.id).map((message) => message.confirmed);
    assert.deepEqual(read(), [false, false, false, false]);
    assert.equal(room.confirmUpTo(PHONE.id, 'room', '2'), true);
    assert.deepEqual(read(), [true, true, false, false]);
    assert.deepEqual(read(boot()), [true, true, false, false], 'after a restart too');
    assert.equal(room.confirmUpTo(PHONE.id, 'room', '4'), false, 'the device\'s own is nothing for it to read');
  });

  test('taken off the dashboard, a chat confirms nothing and is back once the device writes again', () => {
    const { chat: room, boot } = chat();
    const off = () => room.list().find((thread) => thread.device === PHONE.id)!.offDashboard;
    room.fromDevice(PHONE, { id: '1', text: '하나' });
    assert.equal(off(), false);
    room.fromDevice(PHONE, { id: '2', text: '둘' });
    assert.equal(room.dismissUpTo(PHONE.id, '1'), true);
    assert.equal(off(), false, 'one the person had not seen keeps it on');
    assert.equal(room.dismissUpTo(PHONE.id, '2'), true);
    assert.equal(off(), true);
    assert.ok(room.messagesOf(PHONE.id).every((message) => message.from === 'device' && !message.confirmed));
    assert.equal(boot().list()[0]!.offDashboard, true, 'after a restart too');
    room.fromDevice(PHONE, { id: '2', text: '둘' });
    room.fromRoom(PHONE, { id: '3', text: '네' });
    assert.equal(off(), true, 'neither one sent twice nor an answer puts it back');
    room.fromDevice(PHONE, { id: '4', text: '넷' });
    assert.equal(off(), false);
    room.fromRoom(PHONE, { id: '5', text: '다섯' });
    assert.equal(room.dismissUpTo(PHONE.id, '5'), true, 'up to the room\'s own');
    assert.equal(off(), true);
    assert.equal(room.dismissUpTo(PHONE.id, 'x'), false);
    assert.equal(room.dismissUpTo(TABLET.id, '1'), false);
  });

  test('a file from before chats could be taken off the dashboard, or read by a device, has them all on it and unread', () => {
    const { chat: room, boot, file } = chat();
    room.fromDevice(PHONE, { id: '1', text: '하나' });
    room.fromRoom(PHONE, { id: '2', text: '둘' });
    const [{ offDashboard: _, ...older }] = JSON.parse(fs.readFileSync(file, 'utf8'));
    delete older.messages[1].confirmed;
    fs.writeFileSync(file, JSON.stringify([older]));
    const [own, answer] = older.messages;
    assert.deepEqual(boot().list(), [{ ...older, offDashboard: false, messages: [own, { ...answer, confirmed: false }] }]);
  });

  test('a message past its days goes, and its thread with it; one device cannot fill the file', () => {
    const { chat: room, later } = chat();
    room.fromDevice(PHONE, { id: 'old', text: '오래된 것' });
    later(CHAT_CONFIG.KEEP_DAYS * DAY_MS + 1);
    assert.deepEqual(room.list(), []);
    for (let n = 0; n <= CHAT_CONFIG.MAX_PER_DEVICE; n++) room.fromDevice(PHONE, { id: String(n), text: 'x' });
    assert.equal(room.messagesOf(PHONE.id).length, CHAT_CONFIG.MAX_PER_DEVICE);
    assert.equal(room.messagesOf(PHONE.id)[0]!.id, '1', 'the oldest went');
  });

  test('a damaged file is set aside and the chat starts afresh', () => {
    const { boot, file } = chat();
    fs.writeFileSync(file, '[{"device":3}]');
    assert.deepEqual(boot().list(), []);
    assert.equal(fs.readFileSync(`${file}.damaged`, 'utf8'), '[{"device":3}]');
  });

  test('a draft is trimmed; nothing, too much, or no id is no draft', () => {
    assert.deepEqual(asDraft('1', '  네 \n'), { id: '1', text: '네' });
    assert.equal(asDraft('1', '  \n '), null);
    assert.equal(asDraft('1', 'x'.repeat(CHAT_CONFIG.MAX_LENGTH + 1)), null);
    assert.equal(asDraft('', '네'), null);
    assert.equal(asDraft('x'.repeat(65), '네'), null);
    assert.equal(asDraft('1', 3), null);
  });
});
