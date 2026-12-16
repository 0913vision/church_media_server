import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';
import { SocketTestHelper, ensureServer, stopServer, TEST_ADMIN_PASSWORD } from './test-helpers.ts';
import type { ScheduleEntry, StatePatch } from '../../server/protocol.ts';
import type * as FakeModule from '../../fake-server/fake-media-server.mjs';

// Note(yoochan.kim): loaded from its source folder, since tsc compiles only .ts into dist.
const { startFakeMediaServer, deviceIdOf, clockOf } = (await import(
  new URL('../../../fake-server/fake-media-server.mjs', import.meta.url).href
)) as typeof FakeModule;

before(() => ensureServer());
after(() => stopServer());

const MODELLED = ['playback', 'volume', 'mute', 'adminLock', 'audioLock', 'flow', 'isAdmin'] as const;
const KEY_COMMANDS = ['proveDevice', 'moveVolume', 'startScheduledFlow', 'stopFlow'];
const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** What a server under test needs done by hand: a person granting the key in the 기기 tab, and a calendar entry. */
interface Target {
  url: string;
  grant(id: string): Promise<void>;
  schedule(entry: ScheduleEntry): Promise<void>;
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

  hello(): void {
    this.socket.emit('hello', { client: 'contract-key', protocolVersion: 3, deviceKey: this.keys.publicKey });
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
      this.note('state (full)');
    } else if (kept.length === 1 && kept[0] === 'volume' && typeof this.state.volume === 'number') {
      const now = patch.volume as number;
      const way = now > this.state.volume ? 'volume ↑' : now < this.state.volume ? 'volume ↓' : 'volume =';
      if (this.way !== way) this.note(way);
      this.way = way;
    } else {
      if (kept.includes('audioLock')) this.way = undefined;
      for (const key of kept) {
        const value = patch[key];
        this.note(key === 'flow' ? `flow ${(value as { phase: string }).phase}` : `${key} ${String(value)}`);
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

    // Note(yoochan.kim): muted and paused at 20 before anything plays, so the real server's run is silent.
    key.recording = false;
    key.write('mute', 'muted');
    await key.until(() => key.state.mute === 'muted');
    if (key.state.playback === 'playing') key.write('playback', 'paused');
    await key.until(() => key.state.playback === 'paused');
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

    key.invoke('stopFlow');
    await key.until(() => (key.state.flow as { phase: string }).phase === 'idle' && key.state.adminLock === false);
    key.recording = false;
    return key.trace;
  } finally {
    other.disconnect();
    key.socket.disconnect();
  }
}

const EXPECTED = [
  '→ playback', 'rejected playback protocolMismatch',
  'ready', 'state (full)',
  '→ moveVolume', 'rejected moveVolume notAdmin',
  '→ proveDevice', 'isAdmin true',
  '→ moveVolume', 'audioLock true', 'volume ↓', 'playback playing', 'volume ↑', 'audioLock false',
  '→ moveVolume', 'audioLock true', 'volume ↑',
  '→ playback', 'rejected playback deviceBusy', '→ moveVolume', 'rejected moveVolume deviceBusy', 'audioLock false',
  '→ playback', 'audioLock true',
  '→ moveVolume', 'rejected moveVolume deviceBusy', 'audioLock false', 'playback paused',
  '→ startScheduledFlow', 'rejected startScheduledFlow unknownFlow',
  '→ stopFlow', 'rejected stopFlow noFlow',
  '→ startScheduledFlow', 'flow waiting', 'adminLock true', 'flow holding',
  'panel: rejected playback adminLocked',
  '→ stopFlow', 'adminLock false', 'flow idle',
];

describe('The fake media server against the real one', () => {
  test('the four keys get the same answers, in the same order, from the real server and the fake', async () => {
    const admin = new SocketTestHelper();
    await admin.open('contract-admin');
    const authed = admin.waitForState((patch) => patch.isAdmin === true);
    admin.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
    await authed;
    const before = await admin.read();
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
      }, keys);
      assert.deepEqual(trace, EXPECTED);
    } finally {
      admin.invoke('deleteFlow', { id: 'contract-gate' });
      admin.write('volume', before.volume);
      admin.write('mute', before.mute);
      admin.write('fadeOutMs', before.fadeOutMs);
      await pause(200);
      admin.invoke('forgetDevice', { id });
      await pause(100);
      admin.disconnect();
    }

    const fake = await startFakeMediaServer({ fadeInMs: 300, fadeOutMs: 500 });
    try {
      const trace = await runKeys({
        url: fake.url,
        async grant(device) {
          for (let tries = 0; tries < 40 && !fake.grant(device); tries++) await pause(50);
        },
        async schedule(entry) {
          fake.set({ schedule: [entry] });
        },
      });
      assert.deepEqual(trace, EXPECTED);
    } finally {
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
});
