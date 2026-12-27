import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { SocketTestHelper, ensureServer, stopServer, TEST_ADMIN_PASSWORD } from './test-helpers.ts';
import type { ChatMessage, OwnChat, RoomChat, ScheduleEntry, StatePatch } from '../../server/protocol.ts';
import type * as FakeModule from '../../fake-server/fake-media-server.mjs';

// Note(yoochan.kim): loaded from its source folder, since tsc compiles only .ts into dist.
const { startFakeMediaServer, deviceIdOf, clockOf } = (await import(
  new URL('../../../fake-server/fake-media-server.mjs', import.meta.url).href
)) as typeof FakeModule;

before(() => ensureServer());
after(() => stopServer());

const MODELLED = ['playback', 'volume', 'mute', 'song', 'deck', 'loop', 'adminLock', 'audioLock', 'flow', 'isAdmin', 'console'] as const;
const KEY_COMMANDS = ['proveDevice', 'moveVolume', 'startScheduledFlow', 'stopFlow', 'initializeConsole'];
const CHAT_COMMANDS = ['sendChat', 'sendChatTo', 'confirmChat', 'confirmOwnChat', 'dismissChat'];

type ConsoleEntry = { id: string; state: { kind: string; on?: boolean } };

/** Each input's switch as the desk last answered: the trace's word for a console reading. */
function consoleReading(inputs: unknown): string {
  return (inputs as ConsoleEntry[]).map((input) =>
    `${input.id}:${input.state.kind === 'read' ? (input.state.on ? 'on' : 'off') : 'unknown'}`).join(' ');
}
const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What a server under test needs done by hand: a person granting the key in the 기기 tab, a calendar entry, the X32's power. */
interface Target {
  url: string;
  grant(id: string): Promise<void>;
  schedule(entry: ScheduleEntry): Promise<void>;
  power(on: boolean): Promise<void>;
}

/**
 * A Stream Deck's connection as the LoveLight team will write it: hello with its key, proof, and its four keys. It
 * keeps a trace of what it is told in the attributes the fake models, a run of volume steps as one ↑ or ↓, so the
 * real server and the fake can be held to the same trace.
 */
class KeyClient {
  readonly socket: Socket;
  readonly state: Record<string, unknown> = {};
  readonly trace: string[] = [];
  recording = false;
  ready: Record<string, unknown> | undefined;
  private waiters: { matches: () => boolean; resolve: () => void }[] = [];
  /** The way the volume last went since audioLock last changed: a move's steps are one ↑ however its refusals fall among them. */
  private way: string | undefined;
  /** The console reading last noted: the mock desk tells every step and the X32 only a change, so only a change is noted. */
  private reading: string | undefined;

  constructor(url: string, readonly keys: { publicKey: string; privateKey: KeyObject }) {
    this.socket = io(url, { reconnection: true });
    this.socket.on('connect', () => this.check());
    this.socket.on('ready', (ready: Record<string, unknown>) => {
      this.ready = ready;
      this.note('ready');
    });
    this.socket.on('state', (patch: StatePatch) => this.onState(patch as Record<string, unknown>));
    this.socket.on('rejected', ({ target, reason }: { target: string; reason: string }) => this.note(`rejected ${target} ${reason}`));
  }

  hello(showsChat = false): void {
    this.socket.emit('hello', { client: 'contract-key', protocolVersion: 3, deviceKey: this.keys.publicKey, showsChat });
  }

  prove(): void {
    const challenge = Buffer.from(String(this.ready!.challenge), 'base64');
    const signature = sign('sha256', challenge, { key: this.keys.privateKey, dsaEncoding: 'der' }).toString('base64');
    this.invoke('proveDevice', { signature });
  }

  write(field: string, value: unknown): void {
    this.note(`→ ${field}`);
    this.socket.emit('write', { field, value });
  }

  invoke(command: string, args: Record<string, unknown> = {}): void {
    this.note(`→ ${command}`);
    this.socket.emit('invoke', { command, args });
  }

  until(matches: () => boolean, ms = 8000): Promise<void> {
    if (matches()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out; trace so far: ${this.trace.join(' | ')}`)), ms);
      this.waiters.push({ matches, resolve: () => { clearTimeout(timer); resolve(); } });
    });
  }

  private onState(patch: Record<string, unknown>): void {
    const kept = MODELLED.filter((key) => key in patch);
    if (kept.length === MODELLED.length) {
      this.reading = consoleReading(patch.console);
      this.note('state (full)');
    } else if (kept.length === 1 && kept[0] === 'console') {
      const reading = consoleReading(patch.console);
      if (reading !== this.reading) this.note(`console ${reading}`);
      this.reading = reading;
    } else if (kept.length === 1 && kept[0] === 'volume' && typeof this.state.volume === 'number') {
      const now = patch.volume as number;
      const way = now > this.state.volume ? 'volume ↑' : now < this.state.volume ? 'volume ↓' : 'volume =';
      if (this.way !== way) this.note(way);
      this.way = way;
    } else {
      if (kept.includes('audioLock')) this.way = undefined;
      for (const key of kept) {
        const value = patch[key];
        if (key === 'flow') this.note(`flow ${(value as { phase: string }).phase}`);
        else if (key === 'deck') this.note(`deck ${(value as { source: string }).source}`);
        else if (key === 'console') this.note(`console ${consoleReading(value)}`);
        else this.note(`${key} ${String(value)}`);
      }
    }
    Object.assign(this.state, patch);
    this.check();
  }

  private note(line: string): void {
    if (this.recording) this.trace.push(line);
    this.check();
  }

  private check(): void {
    const met = this.waiters.filter((waiter) => waiter.matches());
    this.waiters = this.waiters.filter((waiter) => !met.includes(waiter));
    met.forEach((waiter) => waiter.resolve());
  }
}

function deviceKeys(): { publicKey: string; privateKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), privateKey };
}

/** A gate-only entry opening two seconds from now on the server's church clock, so nothing sounds. */
function gateEntry(offsetSec: number): ScheduleEntry {
  const opens = new Date(Date.now() + offsetSec * 1000 + 2000);
  return {
    id: 'contract-gate',
    name: '계약 시험',
    weekdays: WEEK as ScheduleEntry['weekdays'],
    autoStart: false,
    lock: { at: clockOf(opens), until: { kind: 'clock', at: clockOf(new Date(opens.getTime() + 60_000)) } },
    parts: [],
  };
}

/** The four keys and their refusals, from a first connection to a run stopped; returns what the key was told. */
async function runKeys(target: Target, keys = deviceKeys()): Promise<string[]> {
  const key = new KeyClient(target.url, keys);
  const other = new SocketTestHelper(target.url);
  try {
    await key.until(() => key.socket.connected);
    key.recording = true;
    key.write('playback', 'paused');
    await key.until(() => key.trace.includes('rejected playback protocolMismatch'));

    key.hello();
    await key.until(() => key.ready !== undefined && 'flow' in key.state);
    assert.equal(key.ready!.protocolVersion, 3);
    assert.equal(key.ready!.accepted, true);
    for (const name of [...MODELLED, 'schedule']) assert.ok((key.ready!.attributes as string[]).includes(name), name);
    for (const name of KEY_COMMANDS) assert.ok((key.ready!.commands as string[]).includes(name), name);
    assert.equal(Buffer.from(String(key.ready!.challenge), 'base64').length, 32);
    assert.equal(key.state.isAdmin, false);

    key.invoke('moveVolume', { move: { to: 47, overMs: 1000 } });
    await key.until(() => key.trace.includes('rejected moveVolume notAdmin'));
    key.prove();
    await target.grant(deviceIdOf(keys.publicKey));
    await key.until(() => key.state.isAdmin === true);

    // Note(yoochan.kim): muted and paused at 20, the first song on the deck, before anything plays, so the real server's run is silent.
    key.recording = false;
    key.write('mute', 'muted');
    await key.until(() => key.state.mute === 'muted');
    if (key.state.playback === 'playing') key.write('playback', 'paused');
    await key.until(() => key.state.playback === 'paused');
    const [first, second] = (key.ready!.songs as { id: string }[]).map((song) => song.id);
    if (key.state.song !== first) key.write('song', first);
    await key.until(() => key.state.song === first && key.state.audioLock === false);
    key.write('volume', 20);
    await key.until(() => key.state.volume === 20);
    await target.schedule(gateEntry(typeof key.state.clockOffsetSec === 'number' ? key.state.clockOffsetSec : 0));
    key.recording = true;

    // 노래 47으로 1초간 켜기, from paused: busy from the start until it lands.
    key.invoke('moveVolume', { move: { to: 47, overMs: 400 } });
    await key.until(() => key.state.volume === 47 && key.state.playback === 'playing' && key.state.audioLock === false);

    // 노래 80으로 3초간 켜기; 노래 끄기 and another move while it rises are refused, and it lands.
    key.invoke('moveVolume', { move: { to: 80, overMs: 3000 } });
    await key.until(() => (key.state.volume as number) > 50);
    key.write('playback', 'paused');
    await key.until(() => key.trace.includes('rejected playback deviceBusy'));
    key.invoke('moveVolume', { move: { to: 47, overMs: 400 } });
    await key.until(() => key.trace.includes('rejected moveVolume deviceBusy'));
    await key.until(() => key.state.volume === 80 && key.state.audioLock === false);

    // 노래 끄기 once it has landed; a move pressed during the fade out is refused.
    key.write('playback', 'paused');
    await key.until(() => key.state.audioLock === true);
    key.invoke('moveVolume', { move: { to: 80, overMs: 3000 } });
    await key.until(() => key.state.playback === 'paused');

    // The 재생기 (the LLP window): another song while paused, and back, each paused at its own level.
    key.write('song', second);
    await key.until(() => key.state.song === second);
    key.write('song', first);
    await key.until(() => key.state.song === first);

    // x32 초기화 with the X32 switched off: refused before anything is sent, and nothing kept for when it is back on.
    await target.power(false);
    await key.until(() => consoleReading(key.state.console) === 'aux:unknown mic:unknown ext:unknown');
    key.invoke('initializeConsole');
    await key.until(() => key.trace.includes('rejected initializeConsole consoleSilent'));
    await target.power(true);
    await key.until(() => consoleReading(key.state.console) === 'aux:off mic:off ext:off');

    // x32 초기화: open to anyone the gate lets through; only the desk's answers come back, never an acknowledgement.
    key.invoke('initializeConsole');
    await key.until(() => consoleReading(key.state.console) === 'aux:on mic:on ext:off');
    await pause(700);

    // 자동진행 시작: an unknown entry, nothing to stop, then the gate-only entry started and stopped.
    key.invoke('startScheduledFlow', { id: 'contract-none' });
    await key.until(() => key.trace.includes('rejected startScheduledFlow unknownFlow'));
    key.invoke('stopFlow');
    await key.until(() => key.trace.includes('rejected stopFlow noFlow'));
    key.invoke('startScheduledFlow', { id: 'contract-gate' });
    await key.until(() => (key.state.flow as { phase: string }).phase === 'holding');

    await other.open('contract-panel');
    const refused = other.waitForRejected('playback');
    other.write('playback', 'paused');
    key.trace.push(`panel: rejected playback ${await refused}`);
    const held = other.waitForRejected('initializeConsole');
    other.invoke('initializeConsole', {});
    key.trace.push(`panel: rejected initializeConsole ${await held}`);

    key.invoke('stopFlow');
    await key.until(() => (key.state.flow as { phase: string }).phase === 'idle' && key.state.adminLock === false);
    key.recording = false;
    return key.trace;
  } finally {
    other.disconnect();
    key.socket.disconnect();
  }
}

/** The LLP window as an admin, and a phone whose chat it answers; returns what each was told, times left out. */
async function runChat(target: Target, windowKeys = deviceKeys(), phoneKeys = deviceKeys()): Promise<string[]> {
  const room = new KeyClient(target.url, windowKeys);
  const phone = new KeyClient(target.url, phoneKeys);
  const id = deviceIdOf(phoneKeys.publicKey);
  const trace: string[] = [];
  const words = (messages: ChatMessage[]): string =>
    messages.map((message) => `${message.from}:${message.text}${message.confirmed ? '✓' : ''}`).join(',');
  const thread = (roomChat: unknown): ChatMessage[] => {
    const chat = roomChat as RoomChat | undefined;
    return chat?.kind === 'threads' ? (chat.threads.find((known) => known.device === id)?.messages ?? []) : [];
  };
  const seen = (client: KeyClient): string => words(thread(client.state.roomChat));
  const offDashboard = (): boolean | undefined => {
    const chat = room.state.roomChat as RoomChat;
    return chat.kind === 'threads' ? chat.threads.find((known) => known.device === id)?.offDashboard : undefined;
  };
  const own = (): string => {
    const chat = phone.state.chat as OwnChat | undefined;
    return chat?.kind === 'thread' ? words(chat.messages) : String(chat?.kind);
  };
  room.recording = true;
  phone.recording = true;
  phone.socket.on('state', (patch: StatePatch) => {
    if (patch.chat) trace.push(`phone ${patch.chat.kind} ${patch.chat.kind === 'thread' ? words(patch.chat.messages) : ''}`);
    if (patch.roomChat) trace.push(`phone room ${patch.roomChat.kind}`);
  });
  try {
    for (const [client, showsChat] of [[room, false], [phone, true]] as const) {
      await client.until(() => client.socket.connected);
      client.hello(showsChat);
      await client.until(() => client.ready !== undefined && 'roomChat' in client.state);
      for (const name of ['chat', 'roomChat']) assert.ok((client.ready!.attributes as string[]).includes(name), name);
      for (const name of CHAT_COMMANDS) assert.ok((client.ready!.commands as string[]).includes(name), name);
    }
    phone.invoke('sendChat', { id: 'm0', text: '키 확인 전' });
    await phone.until(() => phone.trace.includes('rejected sendChat invalidValue'));
    phone.prove();
    await phone.until(() => own() === '');
    room.invoke('sendChatTo', { device: id, id: 'r0', text: '관리자가 되기 전' });
    await room.until(() => room.trace.includes('rejected sendChatTo notAdmin'));
    room.prove();
    await target.grant(deviceIdOf(windowKeys.publicKey));
    await room.until(() => room.state.isAdmin === true);
    assert.equal((room.state.roomChat as RoomChat).kind, 'threads', 'everybody\'s chat comes with admin');

    phone.invoke('sendChat', { id: 'm1', text: ' 화면이 안 나옵니다 ' });
    await room.until(() => seen(room) === 'device:화면이 안 나옵니다');
    await phone.until(() => own() === seen(room));
    room.invoke('confirmChat', { device: id, upTo: 'm1' });
    await phone.until(() => own().endsWith('✓'));
    phone.invoke('sendChat', { id: 'm1', text: '화면이 안 나옵니다' });
    phone.invoke('sendChat', { id: 'm2', text: '소리도 안 납니다' });
    await phone.until(() => own().endsWith('소리도 안 납니다'));
    room.invoke('sendChatTo', { device: id, id: 'r1', text: '확인하겠습니다' });
    await phone.until(() => own().endsWith('확인하겠습니다'));
    await room.until(() => seen(room) === own());
    phone.invoke('confirmOwnChat', { upTo: 'r1' });
    await room.until(() => seen(room).endsWith('확인하겠습니다✓'));

    // Off the dashboard, which the phone is not told, until the phone writes again.
    assert.equal(offDashboard(), false);
    room.invoke('dismissChat', { device: id, upTo: 'r1' });
    await room.until(() => offDashboard() === true);
    phone.invoke('sendChat', { id: 'm3', text: '감사합니다' });
    await room.until(() => offDashboard() === false);
    await phone.until(() => own().endsWith('감사합니다'));

    // Refused: nothing to say, a message not there, and a device that does not show its chat.
    room.invoke('sendChatTo', { device: id, id: 'r2', text: '  ' });
    room.invoke('confirmChat', { device: id, upTo: 'none' });
    phone.invoke('confirmOwnChat', { upTo: 'm1' });
    await phone.until(() => phone.trace.includes('rejected confirmOwnChat invalidValue'));
    room.invoke('dismissChat', { device: id, upTo: 'none' });
    room.invoke('sendChatTo', { device: deviceIdOf(windowKeys.publicKey), id: 'r3', text: '네' });
    await room.until(() => room.trace.filter((line) => line === 'rejected sendChatTo invalidValue').length === 2);
    return [...trace, ...room.trace.filter((line) => line.startsWith('rejected')).map((line) => `room ${line}`)];
  } finally {
    room.socket.disconnect();
    phone.socket.disconnect();
  }
}

const EXPECTED_CHAT = [
  'phone unidentified ', 'phone room notAdmin',
  'phone thread ',
  'phone thread device:화면이 안 나옵니다',
  'phone thread device:화면이 안 나옵니다✓',
  'phone thread device:화면이 안 나옵니다✓',
  'phone thread device:화면이 안 나옵니다✓,device:소리도 안 납니다',
  'phone thread device:화면이 안 나옵니다✓,device:소리도 안 납니다✓,room:확인하겠습니다',
  'phone thread device:화면이 안 나옵니다✓,device:소리도 안 납니다✓,room:확인하겠습니다✓',
  'phone thread device:화면이 안 나옵니다✓,device:소리도 안 납니다✓,room:확인하겠습니다✓,device:감사합니다',
  'room rejected sendChatTo notAdmin',
  'room rejected sendChatTo invalidValue', 'room rejected confirmChat invalidValue', 'room rejected dismissChat invalidValue',
  'room rejected sendChatTo invalidValue',
];

type SongLevel = { id: string; title: string; volume: number };

/** What the key is told, each song changed to paused at its own level. */
function expected([first, second]: SongLevel[]): string[] {
  const chosen = (song: SongLevel): string[] => [
    '→ song', 'audioLock true', 'audioLock false',
    'playback paused', `volume ${song.volume}`, `song ${song.id}`, 'deck song', 'loop true',
  ];
  return [
    '→ playback', 'rejected playback protocolMismatch',
    'ready', 'state (full)',
    '→ moveVolume', 'rejected moveVolume notAdmin',
    '→ proveDevice', 'isAdmin true',
    '→ moveVolume', 'audioLock true', 'volume ↓', 'playback playing', 'volume ↑', 'audioLock false',
    '→ moveVolume', 'audioLock true', 'volume ↑',
    '→ playback', 'rejected playback deviceBusy', '→ moveVolume', 'rejected moveVolume deviceBusy', 'audioLock false',
    '→ playback', 'audioLock true',
    '→ moveVolume', 'rejected moveVolume deviceBusy', 'audioLock false', 'playback paused',
    ...chosen(second!), ...chosen(first!),
    'console aux:unknown mic:unknown ext:unknown', '→ initializeConsole', 'rejected initializeConsole consoleSilent',
    'console aux:off mic:off ext:off',
    '→ initializeConsole', 'console aux:on mic:off ext:off', 'console aux:on mic:on ext:off',
    '→ startScheduledFlow', 'rejected startScheduledFlow unknownFlow',
    '→ stopFlow', 'rejected stopFlow noFlow',
    '→ startScheduledFlow', 'flow waiting', 'adminLock true', 'flow holding',
    'panel: rejected playback adminLocked',
    'panel: rejected initializeConsole adminLocked',
    '→ stopFlow', 'adminLock false', 'flow idle',
  ];
}

describe('The fake media server against the real one', () => {
  test('the four keys get the same answers, in the same order, from the real server and the fake', async () => {
    const admin = new SocketTestHelper();
    const { ready } = await admin.open('contract-admin');
    const authed = admin.waitForState((patch) => patch.isAdmin === true);
    admin.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
    await authed;
    const before = await admin.read();
    // Note(yoochan.kim): the fake is given the real server's songs and levels, so both are held to one trace.
    const songs: SongLevel[] = ready.songs.map((song) => ({
      ...song, volume: before.tracks!.find((track) => track.id === song.id)!.volume,
    }));
    const EXPECTED = expected(songs);
    const keys = deviceKeys();
    const id = deviceIdOf(keys.publicKey);
    try {
      admin.write('fadeOutMs', 500);
      await admin.waitForState((patch) => patch.fadeOutMs === 500);
      const trace = await runKeys({
        url: admin.url,
        async grant(device) {
          for (let tries = 0; tries < 40; tries++) {
            if ((await admin.read()).devices?.some((known) => known.id === device && known.connected)) break;
            await pause(50);
          }
          admin.invoke('grantDeviceAdmin', { id: device });
        },
        async schedule(entry) {
          const saved = admin.waitForState((patch) => patch.schedule?.some((known) => known.id === entry.id) === true);
          admin.invoke('saveFlow', { flow: entry });
          await saved;
        },
        async power(on) {
          const res = await fetch(`${admin.url}/mock/power`, { method: 'POST', body: JSON.stringify({ on }) });
          assert.equal(res.status, 204);
        },
      }, keys);
      assert.deepEqual(trace, EXPECTED);
    } finally {
      admin.invoke('deleteFlow', { id: 'contract-gate' });
      admin.write('song', before.song);
      await pause(300);
      admin.write('volume', before.volume);
      admin.write('mute', before.mute);
      admin.write('fadeOutMs', before.fadeOutMs);
      await pause(200);
      admin.invoke('forgetDevice', { id });
      await pause(100);
      admin.disconnect();
    }

    const fake = await startFakeMediaServer({ songs, fadeInMs: 300, fadeOutMs: 500 });
    try {
      const trace = await runKeys({
        url: fake.url,
        async grant(device) {
          for (let tries = 0; tries < 40 && !fake.grant(device); tries++) await pause(50);
        },
        async schedule(entry) {
          fake.set({ schedule: [entry] });
        },
        async power(on) {
          fake.desk({ answering: on });
        },
      });
      assert.deepEqual(trace, EXPECTED);
    } finally {
      await fake.close();
    }
  });

  test('the chat gives the LLP window and a phone the same answers, in the same order, from the real server and the fake', async () => {
    const admin = new SocketTestHelper();
    await admin.open('contract-chat-admin');
    const authed = admin.waitForState((patch) => patch.isAdmin === true);
    admin.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
    await authed;
    const none = async (): Promise<void> => {};
    const [windowKeys, phoneKeys] = [deviceKeys(), deviceKeys()];
    try {
      assert.deepEqual(await runChat({
        url: admin.url,
        async grant(device) {
          for (let tries = 0; tries < 40; tries++) {
            if ((await admin.read()).devices?.some((known) => known.id === device && known.connected)) break;
            await pause(50);
          }
          admin.invoke('grantDeviceAdmin', { id: device });
        },
        schedule: none,
        power: none,
      }, windowKeys, phoneKeys), EXPECTED_CHAT);
    } finally {
      await pause(100);
      for (const keys of [windowKeys, phoneKeys]) admin.invoke('forgetDevice', { id: deviceIdOf(keys.publicKey) });
      await pause(100);
      admin.disconnect();
    }

    const fake = await startFakeMediaServer();
    try {
      assert.deepEqual(await runChat({
        url: fake.url,
        async grant(device) {
          for (let tries = 0; tries < 40 && !fake.grant(device); tries++) await pause(50);
        },
        schedule: none,
        power: none,
      }), EXPECTED_CHAT);
    } finally {
      await fake.close();
    }
  });

  test('a phone the fake plays writes to the LLP window, which answers it', async () => {
    const keys = deviceKeys();
    const fake = await startFakeMediaServer({ admins: [deviceIdOf(keys.publicKey)] });
    const key = new KeyClient(fake.url, keys);
    key.socket.on('connect', () => key.hello());
    key.socket.on('ready', () => key.prove());
    const threads = () => {
      const chat = key.state.roomChat as RoomChat | undefined;
      return chat?.kind === 'threads' ? chat.threads : [];
    };
    try {
      await key.until(() => key.state.isAdmin === true);
      const device = fake.phoneWrites('본당 태블릿', '마이크가 안 나옵니다');
      await key.until(() => threads()[0]?.name === '본당 태블릿');
      key.invoke('sendChatTo', { device, id: 'r1', text: '확인하겠습니다' });
      await key.until(() => threads()[0]!.messages.at(-1)!.from === 'room');
      fake.phoneWrites('전도사님', '들리십니까');
      await key.until(() => threads().length === 2);
      assert.deepEqual(threads().map((thread) => thread.name), ['전도사님', '본당 태블릿'], 'the one written in last first');
    } finally {
      key.socket.disconnect();
      await fake.close();
    }
  });

  test('the fake refuses on demand, goes silent, and drops connections that come back and prove again', async () => {
    const keys = deviceKeys();
    const fake = await startFakeMediaServer({ admins: [deviceIdOf(keys.publicKey)], pingIntervalMs: 100 });
    const key = new KeyClient(fake.url, keys);
    let hellos = 0;
    // Note(yoochan.kim): admin is per connection, so each new one starts without it until it proves again.
    key.socket.on('connect', () => {
      hellos++;
      key.state.isAdmin = false;
      key.hello();
    });
    key.socket.on('ready', () => key.prove());
    key.recording = true;
    try {
      await key.until(() => key.state.isAdmin === true);

      fake.refuse('moveVolume', 'flowActive', 1);
      key.invoke('moveVolume', { move: { to: 10, overMs: 0 } });
      await key.until(() => key.trace.includes('rejected moveVolume flowActive'));
      key.invoke('moveVolume', { move: { to: 10, overMs: 0 } });
      await key.until(() => key.state.volume === 10);

      let pings = 0;
      key.socket.on('ping', () => pings++);
      fake.silent();
      await pause(150);
      pings = 0;
      key.socket.emit('read', {});
      await pause(300);
      assert.equal(pings, 0, 'a silent fake sends no ping');
      fake.set({ volume: 70 });
      await pause(100);
      assert.equal(key.state.volume, 10, 'nor a patch, though its state moved');
      fake.silent(false);
      key.socket.emit('read', {});
      await key.until(() => key.state.volume === 70);

      fake.drop();
      await key.until(() => hellos === 2 && key.state.isAdmin === true, 10_000);
      fake.set({ playback: 'playing' });
      await key.until(() => key.state.playback === 'playing');
      fake.restart();
      await key.until(() => hellos === 3 && key.state.isAdmin === true && key.state.playback === 'paused', 10_000);
      assert.equal(fake.devices().filter((device) => device.connected).length, 1);
    } finally {
      key.socket.disconnect();
      await fake.close();
    }
  });

  test('the fake\'s desk can be held or switched off, and a run\'s track is told as the deck and the song again after, as on the server', async () => {
    const keys = deviceKeys();
    const now = new Date();
    const fake = await startFakeMediaServer({
      admins: [deviceIdOf(keys.publicKey)],
      schedule: [{
        id: 'music-now',
        name: '음악 시험',
        weekdays: WEEK,
        autoStart: false,
        lock: { at: clockOf(now), until: { kind: 'clock', at: clockOf(new Date(now.getTime() + 120_000)) } },
        parts: [{ kind: 'music', tracks: [{ id: 'prelude', volume: 40 }], endsAt: clockOf(new Date(now.getTime() + 60_000)) }],
      }],
    });
    const key = new KeyClient(fake.url, keys);
    key.socket.on('connect', () => key.hello());
    key.socket.on('ready', () => key.prove());
    key.recording = true;
    try {
      await key.until(() => key.state.isAdmin === true);

      fake.desk({ held: true });
      key.invoke('initializeConsole');
      await key.until(() => key.trace.includes('rejected initializeConsole consoleHeld'));

      // Note(yoochan.kim): held comes before switched off, as on the server.
      fake.desk({ answering: false });
      key.invoke('initializeConsole');
      await key.until(() => key.trace.filter((line) => line === 'rejected initializeConsole consoleHeld').length === 2);
      fake.desk({ held: false, answering: true });

      key.invoke('startScheduledFlow', { id: 'music-now' });
      await key.until(() => (key.state.flow as { phase: string }).phase === 'playing');
      assert.deepEqual(key.state.deck, { source: 'track', id: 'prelude' }, 'the run\'s track told as it starts');
      key.invoke('stopFlow');
      await key.until(() => (key.state.flow as { phase: string }).phase === 'idle');
      assert.deepEqual(key.state.deck, { source: 'song' }, 'and the song told again as the run gives the deck back');
    } finally {
      key.socket.disconnect();
      await fake.close();
    }
  });
});
