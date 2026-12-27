# Writing a client for the media server

For a program that is not one of our apps: the LoveLight team's Stream Deck keys and the LoveLight Presenter
control window. Everything here is protocol v3. The full reference is `protocol/protocol.json` (generated into
`protocol/generated/PROTOCOL.md` and TypeScript/Python bindings, `protocol/generated/protocol.ts`); this page says
what a client has to do, and where the reference is silent on something a key depends on.

## 1. Connecting

- **Where:** `http://192.168.0.4:3000` (the Pi, on the church network).
- **What:** Socket.IO v4 (`socket.io-client` 4.x in Node). Default path `/socket.io/`: do not set `path`
  (`/api/socket` is refused). The default transports (long-polling, then upgrading to WebSocket) work, as does
  `transports: ['websocket']`. No auth on the connection itself: a device proves itself inside the protocol (§3).
- Leave `reconnection` on (the default). The server restarts in about 3 s (`pm2 restart`), and Wi-Fi drops happen.

```js
import { io } from 'socket.io-client';
const socket = io('http://192.168.0.4:3000');
socket.on('connect', () => socket.emit('hello', { client: '스트림덱', protocolVersion: 3, deviceKey: PUBLIC_KEY }));
```

## 2. The handshake, on every connection

1. On **every** `connect`, reconnects included, send `hello {client, protocolVersion: 3, deviceKey}`.
   `client` is the name the admin web's 기기 tab shows, so make it say what it is (`스트림덱`, `LLP 조작 창`).
2. The server answers `ready`, then a **full** `state` (every attribute, `isAdmin: false`):
   ```
   ready {protocolVersion: 3, accepted: true, attributes: string[], commands: string[],
          songs: [{id, title}], contact: {name, phone}, challenge: base64 of 32 bytes}
   ```
   `accepted: false` means another protocol version: show "update needed"; every write and invoke is then refused
   with `protocolMismatch`. `attributes` and `commands` are what this server implements; hide anything absent.
   `contact` is who to call as the hello was answered; the `contact` attribute, where `attributes` lists it, follows
   whoever is on duty (`{id, role, name, phone, chosen}`).
3. Prove the device key (§3). Admin arrives as `state {isAdmin: true}`, sent to this connection only.

Rules that follow from it:

- A `write` or `invoke` before `hello` is refused with `protocolMismatch`. `read` works at any time.
- `state` patches go to every connection, so one may arrive before your full state. Build your picture from the
  full state that follows `ready`; anything earlier is in it. Only `isAdmin`, `chat` and `roomChat` are told to one
  connection as its own.
- A reconnect is a new connection: nothing is replayed. Say hello again, prove again, and replace everything you
  held with the new full state. `isAdmin` is false until the new proof.

## 3. Admin by device key

Keys 2, 3 and 4 need admin, and key 1 needs it whenever the admin gate (`adminLock`) is on, which it is for the whole
of a service's run. A program gets admin by a key the user grants once, never by the password: the password would
have to be stored, and it crosses the Wi-Fi in the clear.

**Once, on first run:** make an EC P-256 key pair and keep the private half in a file only this program reads, outside
its install folder so an update keeps it. Never print it, log it, send it or commit it. The public key and the device
id are not secrets.

```js
import { generateKeyPairSync, createPrivateKey, createPublicKey, createHash, sign } from 'node:crypto';
const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pem = privateKey.export({ format: 'pem', type: 'pkcs8' });          // write to its file, mode 0600
// every start:
const key = createPrivateKey(pem);
const PUBLIC_KEY = createPublicKey(key).export({ format: 'der', type: 'spki' }).toString('base64');
const DEVICE_ID = 'key:' + createHash('sha256').update(Buffer.from(PUBLIC_KEY, 'base64')).digest('hex').slice(0, 16);
```

**Every connection:** send `PUBLIC_KEY` as `hello.deviceKey`, and within 10 s of `ready` sign its challenge:

```js
socket.on('ready', (ready) => {
  const signature = sign('sha256', Buffer.from(ready.challenge, 'base64'), { key, dsaEncoding: 'der' }).toString('base64');
  socket.emit('invoke', { command: 'proveDevice', args: { signature } });
});
```

- Proved: `state {chat}` with the device's own chat, which the LLP window ignores. Proved and granted: then
  `state {isAdmin: true, roomChat}` too. Proved and not granted: nothing more comes back; the device is listed in the
  기기 tab as `DEVICE_ID` with its name. A bad signature: `rejected {target: 'proveDevice', reason:
  'invalidValue'}`, and it is listed by its name, which can never be granted.
- **Granting** is the user's, in the admin web's 기기 tab: the row with this name and `DEVICE_ID`, the 관리자 box.
  `isAdmin: true` arrives at once on the open connection, and on every later one after its proof; it survives server
  restarts. Unticking sends `isAdmin: false` at once. Show `DEVICE_ID` somewhere (a settings page) so the user can
  find the row.
- One key per program: the Stream Deck plugin and the LLP window are two rows, granted and taken back apart.
- A new key (a lost file, a new PC) is a new device: grant it, and take the old row off with 삭제.

## 4. Messages

Client to server, each one object:

| Event | Payload |
|---|---|
| `hello` | `{client: string, protocolVersion: 3, deviceKey?: string, showsChat?: boolean}`: `showsChat` only for a client with a chat screen of its own (§6) |
| `read` | `{}`: the full state comes back as `state`, to you only |
| `write` | `{field: string, value: any}`: one attribute |
| `invoke` | `{command: string, args: object}`: one command |

Server to client:

| Event | Payload |
|---|---|
| `ready` | §2, once per `hello` |
| `state` | `{[attribute]: value, ...}`: only what changed; merge it. Absent means unchanged, never "no value" |
| `rejected` | `{target: string, reason: string}`: `target` is the attribute or command refused; to the sender only |
| `ping` | `{at: 'YYYY-MM-DDTHH:MM:SS.sss', offsetSec: number}` every 30 s: church time now |

- **There is no acknowledgement and no request id.** Success shows only as the state changing; failure as
  `rejected` naming the target. Pausing what is paused is accepted and sends only `{audioLock: true}` and at once
  `{audioLock: false}`, to every client: a `playback` or `song` write takes the lock even when it changes nothing, so
  another client's no-op shows up as a brief pair too. A volume move always sends
  `{audioLock: true}` as it starts and `{audioLock: false}` as it lands, even to the level already playing. Compare
  against the state you hold before waiting, and give up waiting after a while (the fade or move length plus a few
  seconds) rather than forever.
- **Times** are church time, in that one shape with no zone. Take "now" from `ping.at`, not the PC's clock.
- **Unknown tags** (a `flow.phase` you do not know, a reason you do not know) are faults: show "unknown, update",
  never a blank or the nearest familiar case.
- **Staleness:** Socket.IO notices a dead link within about 45 s (`disconnect`). Treat no `ping` for 65 s the same:
  draw the keys as not connected, and `read` once pings return.

Refusal reasons a key can meet (all of them: `RejectReason` in `PROTOCOL.md`):

| Reason | Meaning |
|---|---|
| `protocolMismatch` | No `hello` on this connection yet, or `ready.accepted` was false |
| `notAdmin` | The write or command is an admin's; this connection is not (not proved, or not granted) |
| `adminLocked` | The admin gate is on and this connection is not admin |
| `flowActive` | A run has the deck (`flow.phase` `playing`, or `holding` with `deckHeld: true`), or one is already in flight |
| `levelMatching` | A level measurement has the deck (an admin's tool; rare) |
| `deviceBusy` | The deck is changing (`audioLock: true`): a fade, or a volume move until it lands; press again when it ends |
| `invalidValue` | A value or argument out of its range or shape |
| `unknownTarget` | No such attribute or command on this server |
| `unknownFlow` | No calendar entry with that id |
| `windowPassed` | That entry does not run today, or today's window has closed |
| `noFlow` | Nothing to stop |
| `countdownUnderway` | Started inside the entry's countdown block (10 s before its first notice to zero) |
| `consoleHeld` | A countdown or a level measurement holds part of the X32 that x32 초기화 would change |
| `consoleSilent` | The X32 is not answering (every `console` input reads `unknown`): switched off or out of reach |

## 5. The four keys

### Key 1: 노래 끄기

```
write {field: 'playback', value: 'paused'}
```

- **Then:** `state {audioLock: true}`, then `fadeOutMs` later (2.5 s now; admin-set, 0.5 to 10 s)
  `state {audioLock: false}` and `state {playback: 'paused'}`.
- **Already paused:** accepted; `{audioLock: true}` and at once `{audioLock: false}`, to every client, and no
  `playback` patch.
- **Refused:** `flowActive`, `levelMatching`, `deviceBusy` (a fade under way, or key 2 or 3 still moving: the server
  lets nothing cut into a change of the deck, the user's rule of 2026-12-17), `adminLocked` (gate on, not admin),
  `protocolMismatch`. Anyone may write `playback`, but the gate is on for a whole service, so the key should have
  admin.

### Keys 2 and 3: 노래 47으로 1초간 켜기, 노래 80으로 3초간 켜기

```
invoke {command: 'moveVolume', args: {move: {to: 47, overMs: 1000}}}
invoke {command: 'moveVolume', args: {move: {to: 80, overMs: 3000}}}
```

- **Paused:** `state {audioLock: true}`, `{volume: 0}`, `{playback: 'playing'}`, then `{volume: n}` for each whole
  level on the way, about every 50 ms, the last one `{volume: 47}`, then `{audioLock: false}`. The song plays on
  from where it was paused (from its beginning after a song change, or after three hours paused).
- **Playing:** `{audioLock: true}`, the `{volume: n}` steps from where it is, `{audioLock: false}`. **Already at that
  level:** `{audioLock: true}`, and `overMs` later `{audioLock: false}`, with no volume.
- **While it moves** the deck is busy, as during a fade: key 1, key 2 or 3 again, and any write to `playback`,
  `volume`, `mute` or `song` from anyone are refused with `deviceBusy` until `{audioLock: false}`. Only a run taking
  the deck stops it part-way, the level reached kept.
- **Muted** (`mute: 'muted'`): the same, and nothing is heard; `mute` is not changed. Whether a key also unmutes is
  the user's call (a separate `write {field: 'mute', value: 'unmuted'}`, before the move); the user has not said.
- **Refused:** `notAdmin`, `invalidValue` (`to` a whole number 0 to 100, `overMs` a whole number 0 to 60000),
  `flowActive`, `levelMatching`, `deviceBusy` (a fade or another move under way, e.g. within 2.5 s of key 1),
  `protocolMismatch`. Not `adminLocked`: admins pass the gate.

### Key 4: 자동진행 시작

```
invoke {command: 'startScheduledFlow', args: {id: '<a calendar entry id>'}}
```

- **Which id:** the calendar is the `schedule` attribute, `ScheduleEntry[]`:
  `{id, name, weekdays: ['mon'..'sun'], autoStart, lock: {at: 'HH:MM[:SS]', until: {kind: 'music'} | {kind: 'clock', at}}, parts}`.
  There is no "today's service" command (see §8). The key has to name an entry: a setting picked from `schedule` by
  `name`, or worked out as the one entry whose `weekdays` include today (by `ping.at`) and whose window has not
  closed; with two, it has to ask.
- **Then:** at once `state {flow: {phase: 'waiting', id, name, startsAt}}`. At `lock.at` (at once, if pressed after
  it): `{adminLock: true}` and `{flow: {phase: 'holding', id, name, unlockAt, deckHeld: false}}`. With music:
  `{flow: {phase: 'playing', id, name, track: {title, index, total}, endsAt}}` while it sounds, with `playback` and
  `volume` following the run's tracks and `deck` naming each as it starts (`{source: 'track', id}`), and `holding`
  with `deckHeld: true` in the quiet between a run's sounds. When it gives the deck back: `playback`, `volume`, `song`
  and `deck: {source: 'song'}` in one patch, the song and level it had. At its end: `{adminLock: false}` and
  `{flow: {phase: 'idle'}}`.
- **Refused:** `notAdmin`, `invalidValue` (no id), `unknownFlow`, `windowPassed` (not one of its weekdays today, or
  today's window has closed), `flowActive` (any run already in flight, an auto-started one included),
  `countdownUnderway`. A saved entry is checked when it is saved, so `unknownTrack`, `musicOutsideLock`,
  `noticeMissing` and the countdown reasons mean the library or the calendar changed under it.
- Stopping a run is `invoke {command: 'stopFlow', args: {}}` (admin; `noFlow` when none). The admin web's [중단]
  sends it at once, with no confirmation; the phone app has no stop.

### The other keys of the user's layout

- **시작/정지 toggle:** `write {field: 'playback', value: 'playing' | 'paused'}`. Start fades in over `fadeInMs` (2.0 s
  on the Pi) at `state.volume`, the level the deck keeps across pauses and restarts: `{audioLock: true}`,
  `{playback: 'playing'}` as the sound starts, `{audioLock: false}` once the fade is over. Stop is key 1.
- **The song a key is for:** `song` is the panel's song, one of `ready.songs` (`'calm'` 피아노 찬송가 and `'fervent'`
  통성기도 on the Pi). Match by id: a panel song cannot be renamed over the protocol. It is on the deck when `deck` is
  `{source: 'song'}`; `{source: 'track', id}` is a library track an admin put on, which a move or a play acts on just
  the same, or a run's own track, told as each starts. A run holds the deck a moment before its first sound (taking
  it, fading a person's song out, loading the first track: `deckHeld` is told then, `deck` only as it sounds). So a
  key for one song checks `deck.source === 'song' && song === id` and that no run holds the deck.
- **x32 초기화** (the app's own, a two-finger hold and [네]): `invoke {command: 'initializeConsole', args: {}}`, open to
  anyone the gate lets through. It switches 외부입력 (`ext`, aux in 3/4) off with its faders at
  −∞, then 음악 재생기 (`aux`, aux in 5) and 목사님 마이크 (`mic`, ch 1 and 2) on with their faders back (0, −2.5 and
  +3.5 dB), releases mute group 1, sets matrix 1 to −9 dB and on, then 500 ms later the main
  LR to +0.7 dB and on, about 0.6 s in all; nothing else on the desk. Afterwards `console` reads `aux` and `mic` on and `ext` off, told
  only if that is a change, so judge it by the reading and not by a patch arriving. Refused at
  once, before anything is sent, with
  `adminLocked` (gate on, not admin), then `consoleHeld` (a countdown or a level measurement holds part of it), then
  `consoleSilent` (the X32 is not answering). Otherwise nothing answers: `console` is the only sign, told when the
  reading changes. The server asks the X32 every 2 s, and an answer older than 7 s no longer counts, so each input is
  `{kind: 'read', on, db}` while the desk answers and `{kind: 'unknown'}` from 5 to 7 s after it stops. **Every
  input `unknown` is the X32 switched off or out of reach**, the test the app shows "음향 장비 응답 없음" by and the
  server refuses by, so a key drawn from it never disagrees with the server; the refusal covers the seconds before
  the reading lapses. A press refused is never kept: the X32 switched on again is not changed by it. The app says
  "본당 음향을 예배와 동일하게 맞췄습니다" when it is done.
- **외부입력's level** (no key asks for it yet): `invoke {command: 'setConsoleInputLevel', args: {input: 'ext', db}}`,
  `db` from −90 (the X32's −∞) to +10, for an input whose `console` entry has `adjustable: true` — only 외부입력, aux
  in 3 and 4 together. Gated and refused as x32 초기화 is; any other input, or a level outside that, is
  `invalidValue`. It moves the faders only: a muted input stays muted. The reading follows in `console` within a
  second. `enableConsoleInput` on 외부입력 switches it on at the level it was left at, never at its `nominalDb`.

### What a key needs to draw itself

| Attribute | Use |
|---|---|
| connected, `ready.accepted`, last `ping` | Whether the server is there at all |
| `isAdmin` | Keys 2 to 4 need it; key 1 needs it while `adminLock` is true |
| `playback` | `'playing'` or `'paused'` |
| `volume` | The level sounding now, 0 to 100 on the X32 fader's shape (100 = 0 dB, 70 = −9, 50 = −20). During a run, the run's level |
| `mute` | `'muted'` or `'unmuted'` |
| `song`, `deck` | The panel's song, and what is on the deck: that song, a library track, or a run's track |
| `console` | 음악 재생기, 목사님 마이크 and 외부입력 as the X32 last answered, or `unknown` while it does not. Every input `unknown`: x32 초기화 would be `consoleSilent` |
| `audioLock` | A fade or a move under way: keys 1 to 3 would be `deviceBusy`. After key 2 or 3, its `false` is the move landing |
| `flow.phase` | 자동진행: `'idle'` is off; `'waiting'`, `'holding'`, `'playing'` are on, `flow.id` saying which entry. `playing`, or `holding` with `deckHeld`, means keys 1 to 3 are refused |
| `schedule` | Entry names and ids for key 4 |
| `adminLock` | The gate: on for a run's window, or an admin's own hold |

## 6. The broadcast room's chat

People write from the phone app to the broadcast room, and the broadcast room answers, or writes first. The room's side
is the admin web and the LLP window: any admin connection sees every device's chat, so what one of them confirms or
answers shows in the other. No phone sees another's.

- **`roomChat`**, sent to each connection as its own: `{kind: 'notAdmin'}` until this connection is admin, then
  `{kind: 'threads', threads: [{device, name, offDashboard, messages}]}`, the one written in last first. It arrives in the same patch
  as `isAdmin`, and again whole on every change to anyone's chat: replace what you held.
- **A message** is `{from: 'device', id, text, at, confirmed}`, or `{from: 'room', id, text, at, confirmed}`; oldest first, `at` in
  church time, `text` with the line breaks as typed. Messages are kept 30 days, at most 300 a device. A thread with none
  left is not listed.
- **Not yet read by the room:** the `device` messages with `confirmed: false`. A `room` message's `confirmed` is the phone's
  side of it: `true` once its person has had the conversation open.
- **Read:** `invoke {command: 'confirmChat', args: {device, upTo}}`, `upTo` the `id` of the last `device` message
  the person was shown. That one and the ones before it become `confirmed: true`, which the phone is told; a message
  that arrived meanwhile stays unconfirmed. Sent by itself while the conversation is open in front of a
  person (its window shown and in use), once for each new last message; nobody presses for it. A list or a preview showing the last line does not count.
- **Taking a chat off a short list:** `invoke {command: 'dismissChat', args: {device, upTo}}`, `upTo` the `id` of the
  last message shown, whichever side wrote it. The thread's `offDashboard` becomes `true` on every screen of the room and
  `false` again when the device next writes. Nothing is confirmed, the phone is told nothing and the thread stays in
  `roomChat`; the admin web leaves such a thread off its dashboard and keeps it in its chat tab. Something the device wrote after
  `upTo` keeps the thread on.
- **Answering:** `invoke {command: 'sendChatTo', args: {device, id, text}}`. `id` is yours, 1 to 64 characters and new for
  each message (`crypto.randomUUID()`); sending the same one again after a dropped connection adds nothing twice. `text`
  is 1 to 500 characters once trimmed. An answer also confirms everything the device wrote before it. It has landed when
  `roomChat` holds your `id`.
- **Writing first** is the same command. Only a device that shows its chat can be written to: `showsChat: true` in the
  `devices` attribute (`{id, name, connected, showsChat, ...}`).
- **Refused:** `notAdmin`; `invalidValue` for an empty or too long text, a bad id, a device that is not listed or does not
  show its chat, or an `upTo` that is not one of its messages (for `confirmChat`, one the device wrote). The admin gate and `audioLock` do not matter here.
- The LLP window is not a phone: leave `showsChat` out of its `hello`. `chat`, `sendChat` and `confirmOwnChat` are the phone app's side of
  the same thing (`PROTOCOL.md`).

## 7. The fake server

`fake-server/fake-media-server.mjs`: one file, Node 18 or later, needs only `socket.io`. It speaks the same events and
payloads, verifies device keys for real, and answers the four keys with the server's refusals in the server's order.
`fake-server/fake-media-server.d.mts` has its types. `tests/ut/fake-server.test.ts` runs one script (handshake, proof,
the four keys, their refusals) and one of the chat against the real server and the fake and requires the same answers in the same order,
so the fake cannot drift from the server unnoticed.

```js
import { startFakeMediaServer, deviceIdOf, clockOf } from './fake-media-server.mjs';
const fake = await startFakeMediaServer({ fadeOutMs: 300, schedule: [entry] });  // port 0: a free one
const socket = io(fake.url);
fake.grant(deviceIdOf(PUBLIC_KEY));   // as the 기기 tab's box; also works before the device first proves
fake.refuse('moveVolume', 'flowActive', 1);  // the next one refused with that reason, whatever the state
fake.silent();        // answers nothing, sends no ping or patch, keeps the connection; fake.silent(false) to resume
fake.drop();          // closes every connection as a Wi-Fi drop does; socket.io-client reconnects by itself
fake.restart();       // as the server restarting: paused, gate open, no run, connections closed
fake.desk({ answering: false });  // the X32 switched off (consoleSilent); { held: true } a countdown holding it; { on: { aux: false } } a hand at it
fake.phoneWrites('본당 태블릿', '화면이 안 나옵니다');  // a phone writing to the room; returns its device id, for sendChatTo and confirmChat
fake.set({ flow: { phase: 'idle' } });  // change attributes as the server would on its own, telling everyone
fake.state(); fake.devices(); fake.received;  // what it holds, who connected, everything clients sent
await fake.close();
```

Options: `port`, `host` (`'0.0.0.0'` to reach it from another machine), `songs` (each with the `volume` a song change
sets; by default the Pi's two, 67 and 47), `tracks` (what an entry's music may
name, with lengths), `schedule`, `state` (attributes to start from), `fadeInMs`/`fadeOutMs` (2000/2500 as on the
server), `pingIntervalMs` (30000), `admins` (device ids granted from the start).

By hand, for trying a real Stream Deck against it: `node fake-server/fake-media-server.mjs 3999`, then type `help`.
It starts with one gate-only entry, `demo`, runnable all day.

It models `playback`, `volume`, `mute`, `song`, `deck`, `loop` (read only), `adminLock`, `audioLock`, `isAdmin`,
`flow`, `schedule`, `console`, `chat` and `roomChat`, and the commands `proveDevice`, `moveVolume`, `startScheduledFlow`,
`stopFlow`, `initializeConsole`, `sendChat`, `sendChatTo`, `confirmChat`, `confirmOwnChat` and `dismissChat`. A run's gate, its music phases and the deck taken and given back follow the entry's times on the
machine's clock, a read during its music reporting its track as the server does. Every play fades in over
`fadeInMs` (the server does so for its songs, and for a track only when picked up part-way). The fade a run makes
taking the deck, a countdown, the `devices` attribute, the track library, the desk beyond its three inputs' switches, 외부입력's level and the
rest are not modelled and are not listed in its `ready`.

## 8. Gaps and open questions

1. **Which entry key 4 starts** is the client's to work out (§5). If the user wants one press to mean "today's
   service", the server can take a command for it; it is not built, since nobody has asked.
2. **Keys 2 and 3 on a muted deck** play without sound. Whether they unmute is the user's to say.
3. **No acknowledgement.** A key that wants to show "done" compares the state it expected; see §4. For keys 2 and 3,
   `{audioLock: false}` after the press is the move's end.
