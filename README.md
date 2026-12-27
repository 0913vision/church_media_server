# church-media-server

A Socket.IO server that lets several phones/tablets remotely control the
background worship music and the mixing console during a church service. It
plays audio through **libmpv** and drives a **Behringer X32** console over OSC.
Typically runs on a Raspberry Pi in the A/V booth; developed on macOS.

It manages two background songs (slow / fast) with smooth fades, per-song
volumes and position memory, volume/mute, and the pastor mic / aux on the X32 —
all kept in sync across every connected client.

> For architecture, the locking model, the socket protocol, and internals, see
> [DEVELOPMENT.md](DEVELOPMENT.md).

## Requirements

- **Node.js 22+** (developed on 24)
- **libmpv** on the host
  - macOS: `brew install mpv`
  - Debian / Raspberry Pi OS: `sudo apt install libmpv2` (or `libmpv-dev`)
- **Audio files** at `assets/audio/music_slow.mp3` and `assets/audio/music_fast.mp3`
- A reachable **X32 console** when `CONSOLE_MODE=X32` (use `MOCK` otherwise)

## Run

```bash
npm install
cp .env.example .env      # then edit (see Environment)
# put your two mp3s in assets/audio/
npm start                 # builds, then runs dist/main.js
```

Stop with `Ctrl-C` / `SIGTERM` (graceful shutdown).

## Environment

All variables are **required** — the server fails fast at startup naming any
missing or invalid one (no silent defaults). Copy `.env.example` and adjust.

| Variable | Meaning | Example |
|---|---|---|
| `PORT` | Socket.IO port | `4000` |
| `CONSOLE_MODE` | `X32` (real console) or `MOCK` (logs only) | `X32` |
| `ADMIN_PASSWORD_HASH` | scrypt hash of the admin password (`npm run hash-password`) | `scrypt$16384$8$1$…` |
| `LOG_LEVEL` | `debug` \| `info` \| `warn` \| `error` | `info` |
| `X32_REMOTE_ADDRESS` | X32 console IP | `192.168.0.3` |
| `X32_REMOTE_PORT` | X32 OSC port | `10023` |
| `MPV_LIBRARY_PATH` | libmpv shared library path | `/opt/homebrew/lib/libmpv.dylib` (macOS) · `/lib/arm-linux-gnueabihf/libmpv.so` (Pi) |
| `STATE_FILE_PATH` | Where player preferences are persisted | `./data/state.json` |
| `CHAT_FILE_PATH` | Where the chat between the app and the broadcast room is kept | `./data/chat.json` |
| `NTP_PORT` | UDP port answering NTP with church time | `123` |

## Church time for other devices

The server tells the time it runs services by: standard time plus the
correction set in the admin web's clock tab, so it matches the sanctuary wall
clock.

- **NTP** on `NTP_PORT`: set a computer's or a clock's time server to the Pi
  (e.g. `192.168.0.4`) and it follows church time. On Linux, port 123 has to be
  opened to the server's user first.
- **`GET /time`** on `PORT`: for programs that read the time without setting a
  clock. Answers `{ churchTime, churchEpochMs, standardTime, offsetSec }`, the
  times in ISO 8601 with their zone.

## Commands

| Command | Does |
|---|---|
| `npm start` | Build, then run `dist/main.js` |
| `npm run build` | Clean `dist/` and compile |
| `npm run build:watch` | `tsc --watch` |
| `npm run typecheck` | Type-check only (no emit) |
| `npm test` | Build, then run the test suite from `dist/` |
| `npm run test:watch` | Re-run tests from `dist/` on change |
| `npm run hash-password -- '<pw>'` | Print an `ADMIN_PASSWORD_HASH` value |

## Production (PM2)

On the Pi, PM2 runs the built server and restarts it on crash or reboot:

```bash
npm ci
npm run build
pm2 start ecosystem.config.cjs
pm2 save       # remember the running process
pm2 startup    # run the printed command once → auto-start on boot
```

`pm2 stop` / `pm2 restart` trigger a graceful shutdown;
`pm2 logs church-media-server` tails output.

## Notes

- **Preferences persist across restarts and reboots** (volume, mute, song — in
  `STATE_FILE_PATH`), but the server **always boots paused**: a reboot never
  auto-starts audio.
- **Audio files are gitignored** — provide your own `music_slow.mp3` /
  `music_fast.mp3` under `assets/audio/`.
- **`libmpv` must match the Node process architecture** (e.g. arm libmpv for
  the Pi); `MPV_LIBRARY_PATH` points at it.
- Use **`CONSOLE_MODE=MOCK`** to develop without an X32 (mixer actions are just
  logged).
- The admin password is stored as a **salted scrypt hash** (`ADMIN_PASSWORD_HASH`),
  never plaintext — generate it with `npm run hash-password -- 'your-password'`.
  It is still a single shared credential (a per-user admin page is planned).
- Clients connect on the **default Socket.IO path `/`** (not `/api/socket`).
