// A stand-in for church-media-server, protocol v3, for testing a client without the Pi.
//
// It speaks the same events with the same payloads, checks a device key the way the server does (the signature is
// verified for real), and runs the four Stream Deck keys' writes and commands with the server's refusals, in the
// server's order, sending its patches in the order the server sends them. It can also refuse anything, go silent,
// drop every connection, and restart. Only socket.io is needed. docs/CLIENTS.md says what a client must do; the
// contract test (tests/ut/fake-server.test.ts) runs one script against this and the real server and compares them.
//
// Not modelled: songs and tracks, the X32, level measurement, a run's countdown, the fade a run makes taking the deck.
// An attribute or a command this fake does not list in ready is one a client must treat as absent.
//
// In a test:   const fake = await startFakeMediaServer({ schedule: [...] }); ... await fake.close();
// By hand:     node fake-server/fake-media-server.mjs 3999   (then type help)

import { createServer } from 'node:http';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { Server } from 'socket.io';

export const PROTOCOL_VERSION = 3;

/** As on the server: a volume move steps every 50ms, and a device that gave a key has 10s to prove it. */
const MOVE_STEP_MS = 50;
const PROOF_WAIT_MS = 10_000;
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const DEFAULT_SONGS = [
  { id: 'fervent', title: '통성기도' },
  { id: 'calm', title: '피아노 찬송가' },
];
const DEFAULT_TRACKS = [
  { id: 'fervent', title: '통성기도', durationSec: 13_000 },
  { id: 'calm', title: '피아노 찬송가', durationSec: 3_600 },
  { id: 'prelude', title: '예배 전 찬양', durationSec: 60 },
];

/** The wire's one time shape, YYYY-MM-DDTHH:MM:SS.sss, church time (here the machine's own clock). */
export function formatInstant(date) {
  const two = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}T${two(date.getHours())}:`
    + `${two(date.getMinutes())}:${two(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`;
}

/** HH:MM or HH:MM:SS of a moment, as a calendar entry writes its times. */
export function clockOf(date) {
  const two = (n) => String(n).padStart(2, '0');
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

function onDay(now, clock) {
  const [hours, minutes, seconds = 0] = clock.split(':').map(Number);
  const at = new Date(now);
  at.setHours(hours, minutes, seconds, 0);
  return at;
}

function publicKeyOf(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > 512) return null;
  try {
    const key = createPublicKey({ key: Buffer.from(text, 'base64'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
  } catch {
    return null;
  }
}

function keyId(key) {
  const spki = key.export({ format: 'der', type: 'spki' });
  return `key:${createHash('sha256').update(spki).digest('hex').slice(0, 16)}`;
}

/** The id the server lists a device under once it has proved this public key (SPKI DER, base64). */
export function deviceIdOf(publicKey) {
  const key = publicKeyOf(publicKey);
  if (!key) throw new Error('not an EC P-256 public key as SPKI DER, base64');
  return keyId(key);
}

function signedBy(key, challenge, signature) {
  if (typeof signature !== 'string' || signature.length === 0) return false;
  try {
    return verify('sha256', Buffer.from(challenge, 'base64'), { key, dsaEncoding: 'der' }, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

function asObject(value) {
  return typeof value === 'object' && value !== null ? value : {};
}

function asVolumeMove(value) {
  const { to, overMs } = asObject(value);
  if (!Number.isInteger(to) || to < 0 || to > 100) return null;
  if (!Number.isInteger(overMs) || overMs < 0 || overMs > 60_000) return null;
  return { to, overMs };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts a fake media server. Every option may be left out.
 *
 * @param {object} [options]
 * @param {number} [options.port] 0 (the default) picks a free one; read it back from `port` or `url`
 * @param {string} [options.host] '127.0.0.1' by default; '0.0.0.0' to be reached from another machine
 * @param {{id: string, title: string}[]} [options.songs] ready.songs
 * @param {{id: string, title: string, durationSec: number}[]} [options.tracks] what a calendar entry's music may name
 * @param {object[]} [options.schedule] the calendar, ScheduleEntry[] as the protocol writes it
 * @param {object} [options.state] attributes to start from instead of the defaults (paused, 50, unmuted, ...)
 * @param {number} [options.fadeInMs] how long a play fades in, holding audioLock (the server: 2000)
 * @param {number} [options.fadeOutMs] how long a pause fades out, holding audioLock (the server: 2500)
 * @param {number} [options.pingIntervalMs] how often ping is sent (the server: 30000)
 * @param {string[]} [options.admins] device ids granted admin from the start, as the admin web's 기기 tab does
 */
export async function startFakeMediaServer(options = {}) {
  const host = options.host ?? '127.0.0.1';
  const songs = options.songs ?? DEFAULT_SONGS;
  const tracks = options.tracks ?? DEFAULT_TRACKS;
  const fadeInMs = options.fadeInMs ?? 2000;
  const fadeOutMs = options.fadeOutMs ?? 2500;

  const state = {
    playback: 'paused',
    volume: 50,
    mute: 'unmuted',
    adminLock: false,
    audioLock: false,
    flow: { phase: 'idle' },
    schedule: structuredClone(options.schedule ?? []),
    ...structuredClone(options.state ?? {}),
  };
  const attributes = [...Object.keys(state), 'isAdmin'];
  const commands = ['proveDevice', 'moveVolume', 'startScheduledFlow', 'stopFlow'];

  /** id → { id, name, hasKey, admin, sockets } */
  const devices = new Map();
  const granted = new Set(options.admins ?? []);
  const rules = [];
  const received = [];
  let silent = false;
  let closed = false;
  let moving;
  let run;

  const httpServer = createServer((_req, res) => res.writeHead(404).end());
  const io = new Server(httpServer, { cors: { origin: '*', methods: ['GET', 'POST'] } });

  const emitTo = (socket, event, payload) => {
    if (!silent && !closed) socket.emit(event, payload);
  };
  /** Changes state and tells every connection, as the server's patches do; a silent fake still changes. */
  const tell = (patch) => {
    Object.assign(state, patch);
    if (!silent && !closed) io.emit('state', patch);
  };
  const fullState = (socket) => ({ ...structuredClone(state), isAdmin: socket.data.admin === true });
  const isAdmin = (socket) => socket.data.admin === true;

  function device(id, name, hasKey) {
    const known = devices.get(id) ?? { id, name, hasKey, admin: granted.has(id), sockets: new Set() };
    known.name = name;
    devices.set(id, known);
    return known;
  }

  async function withAudioLock(work) {
    if (state.audioLock) return false;
    tell({ audioLock: true });
    try {
      await work();
    } finally {
      tell({ audioLock: false });
    }
    return true;
  }

  function stopMove() {
    if (!moving) return;
    clearInterval(moving.timer);
    const { ended } = moving;
    moving = undefined;
    ended();
  }

  /** Settles once the move is over, landed or stopped: as on the server, the device is busy that long. */
  function moveVolume({ to, overMs }) {
    stopMove();
    const from = state.volume;
    const started = Date.now();
    const step = () => {
      const done = overMs <= 0 ? 1 : Math.min(1, (Date.now() - started) / overMs);
      const level = Math.round(from + (to - from) * done);
      if (level !== state.volume) tell({ volume: level });
      if (done >= 1) stopMove();
    };
    return new Promise((ended) => {
      moving = { timer: setInterval(step, MOVE_STEP_MS), ended };
      step();
    });
  }

  // --- a calendar entry's run: the gate, the music's phases and the deck taken and given back, on the wall clock ---

  function planOf(entry, now) {
    const opensAt = onDay(now, entry.lock.at);
    let lastSound;
    let music;
    for (const part of entry.parts) {
      const ends = onDay(now, part.kind === 'music' ? part.endsAt : part.at);
      if (ends < opensAt) ends.setDate(ends.getDate() + 1);
      if (!lastSound || ends > lastSound) lastSound = ends;
      if (part.kind !== 'music') continue;
      const list = [];
      for (const scheduled of part.tracks) {
        const track = tracks.find((known) => known.id === scheduled.id);
        if (!track) return { ok: false, reason: 'unknownTrack' };
        list.push({ title: track.title, ms: track.durationSec * 1000, volume: scheduled.volume });
      }
      music = { endsAt: ends, tracks: list };
    }
    let closesAt = lastSound;
    if (entry.lock.until.kind === 'clock') {
      closesAt = onDay(now, entry.lock.until.at);
      if (closesAt <= opensAt) closesAt.setDate(closesAt.getDate() + 1);
    }
    if (!closesAt) return { ok: false, reason: 'invalidValue' };
    return { ok: true, plan: { id: entry.id, name: entry.name, opensAt, closesAt, music } };
  }

  function status() {
    if (!run) return { phase: 'idle' };
    const { id, name } = run.plan;
    if (run.playing) return { phase: 'playing', id, name, track: run.playing, endsAt: formatInstant(run.plan.music.endsAt) };
    if (run.lockEngaged) return { phase: 'holding', id, name, unlockAt: formatInstant(run.plan.closesAt), deckHeld: run.deckHeld };
    return { phase: 'waiting', id, name, startsAt: formatInstant(run.plan.opensAt) };
  }

  function begin(plan) {
    const current = { plan, lockEngaged: false, deckHeld: false, playing: undefined, timers: [], restoreVolume: state.volume };
    run = current;
    const at = (when, work) => current.timers.push(setTimeout(work, Math.max(0, when.getTime() - Date.now())));
    tell({ flow: status() });

    at(plan.opensAt, () => {
      current.lockEngaged = true;
      tell({ adminLock: true });
      tell({ flow: status() });
    });
    const { music } = plan;
    if (music) {
      const total = music.tracks.reduce((sum, track) => sum + track.ms, 0);
      const begins = Math.max(music.endsAt.getTime() - total, plan.opensAt.getTime());
      let start = music.endsAt.getTime() - total;
      music.tracks.forEach((track, index) => {
        const end = start + track.ms;
        if (end > begins) {
          at(new Date(Math.max(start, begins)), () => {
            if (!current.deckHeld) stopMove();
            current.deckHeld = true;
            current.playing = { title: track.title, index: index + 1, total: music.tracks.length };
            tell({ playback: 'playing', volume: track.volume, flow: status() });
          });
        }
        start = end;
      });
      at(music.endsAt, () => {
        current.deckHeld = false;
        current.playing = undefined;
        tell({ playback: 'paused', volume: current.restoreVolume, flow: status() });
      });
    }
    at(plan.closesAt, () => finish());
  }

  function finish() {
    if (!run) return;
    const ending = run;
    ending.timers.forEach(clearTimeout);
    if (ending.deckHeld) tell({ playback: 'paused', volume: ending.restoreVolume });
    run = undefined;
    if (ending.lockEngaged) tell({ adminLock: false });
    tell({ flow: status() });
  }

  // --- what a client may write and invoke, each refusal where the server makes it ---

  const deckTaken = () => (run?.deckHeld ? 'flowActive' : null);

  const WRITES = {
    playback: {
      audio: true,
      check: (value) => deckTaken() ?? (value === 'playing' || value === 'paused' ? null : 'invalidValue'),
      async apply(value) {
        if (value === state.playback) return {};
        if (value === 'playing') {
          tell({ playback: 'playing' });
          await sleep(fadeInMs);
          return {};
        }
        stopMove();
        await sleep(fadeOutMs);
        return { playback: 'paused' };
      },
    },
    volume: {
      check: (value) => deckTaken() ?? (state.audioLock ? 'deviceBusy'
        : typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? null : 'invalidValue'),
      async apply(value) {
        stopMove();
        return { volume: Math.round(value) };
      },
    },
    mute: {
      check: (value) => deckTaken() ?? (state.audioLock ? 'deviceBusy' : value === 'muted' || value === 'unmuted' ? null : 'invalidValue'),
      async apply(value) {
        return value === state.mute ? {} : { mute: value };
      },
    },
    adminLock: {
      admin: true,
      check: (value) => (typeof value !== 'boolean' ? 'invalidValue' : run?.lockEngaged ? 'flowActive' : null),
      async apply(value) {
        return value === state.adminLock ? {} : { adminLock: value };
      },
    },
  };

  const COMMANDS = {
    async proveDevice(args, socket) {
      const key = socket.data.key;
      const challenge = socket.data.challenge;
      if (!key || !challenge || !signedBy(key, challenge, args.signature)) {
        if (!socket.data.proven) byName(socket);
        return 'invalidValue';
      }
      clearTimeout(socket.data.proofWait);
      socket.data.challenge = undefined;
      socket.data.proven = true;
      const known = device(keyId(key), socket.data.client, true);
      known.sockets.add(socket);
      socket.data.deviceId = known.id;
      if (known.admin) {
        socket.data.admin = true;
        emitTo(socket, 'state', { isAdmin: true });
      }
      return null;
    },
    async moveVolume(args) {
      const move = asVolumeMove(args.move);
      if (!move) return 'invalidValue';
      if (run?.deckHeld) return 'flowActive';
      // As on the server: busy from the start of the move until it lands, so the deck refuses everything meanwhile.
      const ran = await withAudioLock(async () => {
        if (state.playback !== 'playing' && move.to > 0) {
          tell({ volume: 0 });
          tell({ playback: 'playing' });
        }
        await moveVolume(move);
      });
      return ran ? null : 'deviceBusy';
    },
    async startScheduledFlow(args) {
      if (typeof args.id !== 'string') return 'invalidValue';
      const entry = state.schedule.find((known) => known.id === args.id);
      if (!entry) return 'unknownFlow';
      const now = new Date();
      if (!entry.weekdays.includes(WEEKDAYS[(now.getDay() + 6) % 7])) return 'windowPassed';
      if (run) return 'flowActive';
      const planned = planOf(entry, now);
      if (!planned.ok) return planned.reason;
      if (planned.plan.closesAt <= now) return 'windowPassed';
      begin(planned.plan);
      return null;
    },
    async stopFlow() {
      if (!run) return 'noFlow';
      finish();
      return null;
    },
  };
  const ADMIN_COMMANDS = new Set(['moveVolume', 'startScheduledFlow', 'stopFlow']);

  /** A rule set by refuse(): the next writes or invokes of that target are refused, whatever the state. */
  function ruled(target) {
    const rule = rules.find((candidate) => candidate.target === target && candidate.left > 0);
    if (!rule) return null;
    rule.left -= 1;
    return rule.reason;
  }

  function byName(socket) {
    const known = device(`name:${socket.data.client}`, socket.data.client, false);
    known.sockets.add(socket);
    socket.data.deviceId = known.id;
  }

  io.on('connection', (socket) => {
    socket.data.admin = false;
    socket.onAny((event, payload) => received.push({ event, payload, client: socket.data.client ?? 'unknown' }));

    socket.on('hello', (payload) => {
      if (silent) return;
      const hello = asObject(payload);
      socket.data.client = typeof hello.client === 'string' ? hello.client : 'unknown';
      socket.data.accepted = hello.protocolVersion === PROTOCOL_VERSION;
      socket.data.key = publicKeyOf(hello.deviceKey) ?? undefined;
      socket.data.challenge = randomBytes(32).toString('base64');
      emitTo(socket, 'ready', {
        protocolVersion: PROTOCOL_VERSION,
        accepted: socket.data.accepted,
        attributes,
        commands,
        songs: structuredClone(songs),
        contact: { name: '가짜 서버', phone: '010-0000-0000' },
        challenge: socket.data.challenge,
      });
      emitTo(socket, 'state', fullState(socket));
      clearTimeout(socket.data.proofWait);
      if (!socket.data.key) byName(socket);
      else if (!socket.data.proven) {
        socket.data.proofWait = setTimeout(() => {
          if (socket.connected && !socket.data.proven) byName(socket);
        }, PROOF_WAIT_MS);
      }
    });

    socket.on('read', () => {
      if (!silent) emitTo(socket, 'state', fullState(socket));
    });

    socket.on('write', async (payload) => {
      if (silent) return;
      const { field, value } = asObject(payload);
      const target = typeof field === 'string' ? field : 'write';
      const refuse = (reason) => emitTo(socket, 'rejected', { target, reason });
      if (typeof field !== 'string') return refuse('invalidValue');
      if (!socket.data.accepted) return refuse('protocolMismatch');
      const rule = ruled(target);
      if (rule) return refuse(rule);
      const spec = WRITES[field];
      if (!spec) return refuse(attributes.includes(field) ? 'notWritable' : 'unknownTarget');
      if (spec.admin && !isAdmin(socket)) return refuse('notAdmin');
      const denied = spec.check(value);
      if (denied) return refuse(denied);
      if (state.adminLock && !isAdmin(socket)) return refuse('adminLocked');
      let patch = {};
      if (spec.audio) {
        const ran = await withAudioLock(async () => {
          patch = await spec.apply(value);
        });
        if (!ran) return refuse('deviceBusy');
      } else {
        patch = await spec.apply(value);
      }
      if (Object.keys(patch).length > 0) tell(patch);
    });

    socket.on('invoke', async (payload) => {
      if (silent) return;
      const { command, args } = asObject(payload);
      const target = typeof command === 'string' ? command : 'invoke';
      const refuse = (reason) => emitTo(socket, 'rejected', { target, reason });
      if (typeof command !== 'string') return refuse('invalidValue');
      if (!socket.data.accepted) return refuse('protocolMismatch');
      const rule = ruled(target);
      if (rule) return refuse(rule);
      const handler = COMMANDS[command];
      if (!handler) return refuse('unknownTarget');
      if (ADMIN_COMMANDS.has(command) && !isAdmin(socket)) return refuse('notAdmin');
      const reason = await handler(asObject(args), socket);
      if (reason) refuse(reason);
    });

    socket.on('disconnect', () => {
      clearTimeout(socket.data.proofWait);
      devices.get(socket.data.deviceId)?.sockets.delete(socket);
    });
  });

  const pinging = setInterval(() => {
    if (!silent && !closed) io.emit('ping', { at: formatInstant(new Date()), offsetSec: 0 });
  }, options.pingIntervalMs ?? 30_000);

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(options.port ?? 0, host, resolve);
  });
  const port = httpServer.address().port;

  return {
    port,
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`,
    /** Every event a client sent, in order, with the name it gave at hello. */
    received,
    /** The attributes as they stand now (isAdmin is per connection, so it is not here). */
    state: () => structuredClone(state),
    /** Changes attributes as if the server had, and tells every connection: a hand on the tablet, a run ending. */
    set: (patch) => tell(structuredClone(patch)),
    /** Every device that has connected, as the admin web's 기기 tab lists them. */
    devices: () => [...devices.values()].map(({ sockets, ...known }) => ({ ...known, connected: sockets.size > 0 })),
    /** Grants a device admin, as the 기기 tab's box does: at once on its proved connections, or from its first proof (false). */
    grant(id) {
      granted.add(id);
      const known = devices.get(id);
      if (!known?.hasKey) return false;
      known.admin = true;
      for (const socket of known.sockets) {
        socket.data.admin = true;
        emitTo(socket, 'state', { isAdmin: true });
      }
      return true;
    },
    revoke(id) {
      granted.delete(id);
      const known = devices.get(id);
      if (!known) return false;
      known.admin = false;
      for (const socket of known.sockets) {
        socket.data.admin = false;
        emitTo(socket, 'state', { isAdmin: false });
      }
      return true;
    },
    /** The next `times` writes or invokes of `target` are refused with `reason`, whatever the state. */
    refuse(target, reason, times = Infinity) {
      rules.push({ target, reason, left: times });
    },
    refuseNothing() {
      rules.length = 0;
    },
    /** Stops answering anything and sending pings or patches, the connection left open, as a server that hangs. */
    silent(on = true) {
      silent = on;
    },
    /** Closes every connection under the client, as a Wi-Fi drop does; socket.io-client reconnects by itself. */
    drop() {
      for (const socket of io.sockets.sockets.values()) socket.conn.close();
    },
    /** As the server restarting: paused, the gate open, no run, every connection closed; volume, mute and schedule kept. */
    restart() {
      stopMove();
      if (run) run.timers.forEach(clearTimeout);
      run = undefined;
      Object.assign(state, { playback: 'paused', audioLock: false, adminLock: false, flow: { phase: 'idle' } });
      for (const socket of io.sockets.sockets.values()) socket.conn.close();
    },
    async close() {
      closed = true;
      stopMove();
      if (run) run.timers.forEach(clearTimeout);
      clearInterval(pinging);
      await new Promise((resolve) => io.close(() => resolve()));
    },
  };
}

const HELP = `commands:
  state | devices | grant <id> | revoke <id>
  refuse <target> <reason> [times] | refuse off
  silent | loud | drop | restart | set <json patch> | quit`;

/** Run by hand: a gate-only entry runnable all day, so 자동진행 시작 has something to start. */
async function main() {
  const fake = await startFakeMediaServer({
    port: Number(process.argv[2] ?? 3999),
    host: '0.0.0.0',
    schedule: [{
      id: 'demo',
      name: '시험 예배',
      weekdays: WEEKDAYS,
      autoStart: false,
      lock: { at: '00:00', until: { kind: 'clock', at: '23:59:59' } },
      parts: [],
    }],
  });
  console.log(`fake media server listening on port ${fake.port}\n${HELP}`);
  const lines = createInterface({ input: process.stdin });
  lines.on('line', async (line) => {
    const [word, ...rest] = line.trim().split(/\s+/);
    try {
      if (word === 'state') console.log(fake.state());
      else if (word === 'devices') console.log(fake.devices());
      else if (word === 'grant') console.log(fake.grant(rest[0]));
      else if (word === 'revoke') console.log(fake.revoke(rest[0]));
      else if (word === 'refuse' && rest[0] === 'off') fake.refuseNothing();
      else if (word === 'refuse') fake.refuse(rest[0], rest[1], rest[2] ? Number(rest[2]) : Infinity);
      else if (word === 'silent') fake.silent(true);
      else if (word === 'loud') fake.silent(false);
      else if (word === 'drop') fake.drop();
      else if (word === 'restart') fake.restart();
      else if (word === 'set') fake.set(JSON.parse(rest.join(' ')));
      else if (word === 'quit') {
        await fake.close();
        process.exit(0);
      } else console.log(HELP);
    } catch (error) {
      console.log(String(error));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
