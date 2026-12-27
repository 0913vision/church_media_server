import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { SOCKET_CONFIG } from './constants/socketConfig.ts';
import type { ServerSocket, SocketData } from './constants/socketConfig.ts';
import type { ClientToServerEventsUnsafe, DeskNote, ServerToClientEvents } from './protocol.ts';
import { DEVICE_CONFIG } from './constants/deviceConfig.ts';
import { INITIAL_PLAYER_CONFIG, PLAYER_TIMING, VOLUME_MOVES } from './constants/playerConfig.ts';
import DeckSettings from './player/DeckSettings.ts';
import { countdownDesk } from './console/countdownDesk.ts';
import type { DeckSettingsValues } from './player/DeckSettings.ts';
import DeviceBook from './clients/DeviceBook.ts';
import type { SeenDevice } from './clients/DeviceBook.ts';
import Chat from './chat/Chat.ts';
import Contacts from './contacts/Contacts.ts';
import type { ContactsValues } from './contacts/Contacts.ts';
import { firstContacts } from './constants/contactConfig.ts';
import type { PlayerConfig } from './constants/playerConfig.ts';
import { PlaybackState } from './protocol.ts';
import Player from './player/Player.ts';
import MpvClient from './hardware/MpvClient.ts';
import AudioDevice from './hardware/AudioDevice.ts';
import LockCoordinator from './lock/LockCoordinator.ts';
import AdminSessionManager from './auth/AdminSessionManager.ts';
import MixerConsole from './console/MixerConsole.ts';
import X32Console from './console/X32Console.ts';
import MockConsole from './console/MockConsole.ts';
import DeskHolds from './console/DeskHolds.ts';
import DeskLog from './console/DeskLog.ts';
import type { DeskJournalEntry } from './console/DeskHolds.ts';
import { CONSOLE_CONFIG } from './constants/consoleConfig.ts';
import LevelMatcher from './level/LevelMatcher.ts';
import { LEVEL_CONFIG } from './constants/levelConfig.ts';
import TrackLibrary from './tracks/TrackLibrary.ts';
import Uploads from './tracks/Uploads.ts';
import Fetcher from './tracks/Fetcher.ts';
import { createUploadDoor } from './tracks/uploadDoor.ts';
import { TRACK_CONFIG } from './constants/trackConfig.ts';
import FlowRunner from './flow/FlowRunner.ts';
import { FLOW_CONFIG } from './constants/flowConfig.ts';
import Schedule from './schedule/Schedule.ts';
import AutoStarter from './schedule/AutoStarter.ts';
import AdminSession from './lock/AdminSession.ts';
import QuietGuard from './player/QuietGuard.ts';
import type { ConsoleDevice } from './console/ConsoleDevice.ts';
import Notifier from './notify/Notifier.ts';
import FileStateStore from './state/FileStateStore.ts';
import type { PersistedState } from './state/StateStore.ts';
import Clock from './clock/Clock.ts';
import NtpServer from './clock/NtpServer.ts';
import { createTimeDoor } from './clock/timeDoor.ts';
import { createMockView } from './console/mockView.ts';
import { serveApk } from './update/apkProxy.ts';
import AppVersions from './update/AppVersions.ts';
import { requestApk } from './update/fileServer.ts';
import { APK_CONFIG } from './constants/apkConfig.ts';
import { registerHandlers } from './handlers/index.ts';
import type { ServerDeps } from './deps.ts';
import { requireEnv, requireIntEnv } from './utils/env.ts';
import { log } from './utils/logger.ts';

type TypedServer = Server<ClientToServerEventsUnsafe, ServerToClientEvents, Record<string, never>, SocketData>;

class MediaServer {
  private io: TypedServer | null = null;
  private pingInterval: NodeJS.Timeout | null = null;
  private flowRunner: FlowRunner | null = null;
  private autoStarter: AutoStarter | null = null;
  private adminSession: AdminSession | null = null;
  private uploads: Uploads | null = null;
  private deskHolds: DeskHolds | null = null;
  private levelMatcher: LevelMatcher | null = null;
  private ntpServer: NtpServer | null = null;
  private quietGuard: QuietGuard | null = null;
  private appVersions: AppVersions | null = null;
  private contacts: Contacts | null = null;

  start(): void {
    log.info('server', null, 'Socket is initializing');

    // Note(yoochan.kim): built first, because the HTTP door has to know whether a mock is behind it.
    const mockConsole = DEVICE_CONFIG.CONSOLE_MODE === 'MOCK' ? new MockConsole() : null;
    const consoleDevice: ConsoleDevice = mockConsole ?? new X32Console();
    // Note(yoochan.kim): listening before anything can send, a hold left from before a restart putting back included.
    new DeskLog(consoleDevice, requireEnv('X32_LOG_DIR'), CONSOLE_CONFIG.RECORD);
    // Note(yoochan.kim): a page that can move the masters must not exist when they are real.
    const serveMockDesk = mockConsole ? createMockView(mockConsole) : null;

    // Note(yoochan.kim): built before the HTTP server, because the upload door has to exist from the first request.
    const trackLibrary = new TrackLibrary(requireEnv('TRACKS_MANIFEST_PATH'), requireEnv('TRACKS_AUDIO_DIR'));
    const uploads = new Uploads(TRACK_CONFIG.UPLOAD_TTL_MS);
    this.uploads = uploads;
    const serveUploads = createUploadDoor(trackLibrary, uploads);
    const fetcher = new Fetcher(requireEnv('YTDLP_PATH'));

    // Note(yoochan.kim): built before the HTTP server too, since the time door reads the clock from the first request.
    const stateStore = new FileStateStore(requireEnv('STATE_FILE_PATH'));
    const restored = stateStore.load();
    // Note(yoochan.kim): the clock correction describes the building, not the run, so it outlives a power cut.
    const clock = new Clock(restored?.clockOffsetSec ?? 0);
    const serveTime = createTimeDoor(clock);
    this.ntpServer = new NtpServer(clock, requireIntEnv('NTP_PORT'));

    // Note(yoochan.kim): HTTP moves files and tells the time; everything that changes the device speaks the socket protocol.
    const httpServer = createServer((req, res) => {
      if (serveMockDesk?.(req, res)) return;
      if (serveUploads(req, res)) return;
      if (serveTime(req, res)) return;
      void serveApk(req, res);
    });
    const io: TypedServer = new Server<
      ClientToServerEventsUnsafe,
      ServerToClientEvents,
      Record<string, never>,
      SocketData
    >(httpServer, {
      cors: SOCKET_CONFIG.CORS,
    });
    httpServer.listen(SOCKET_CONFIG.PORT);
    this.io = io;

    // Note(yoochan.kim): only the Notifier touches io directly; everything else speaks domain.
    const notifier = new Notifier(io);

    const schedule = new Schedule(requireEnv('SCHEDULE_FILE_PATH'));
    // Note(yoochan.kim): a song since dropped from the manifest cannot be loaded, so the deck takes the first.
    const restoredSong = trackLibrary.isDeckSong(restored?.currentSong) ? restored!.currentSong : undefined;
    const initialConfig: PlayerConfig = {
      ...INITIAL_PLAYER_CONFIG,
      ...(restored ?? {}),
      currentSong: restoredSong ?? trackLibrary.defaultSong(),
      // Note(yoochan.kim): always paused at boot, so a reboot never starts sound in the room.
      state: PlaybackState.PAUSED
    };

    let preferences: PersistedState = {
      serverVolume: initialConfig.serverVolume,
      muted: initialConfig.muted,
      currentSong: initialConfig.currentSong,
    };
    let deskJournal: readonly DeskJournalEntry[] = restored?.deskJournal ?? [];
    let deskNotes: readonly DeskNote[] = restored?.deskNotes ?? [];
    // Note(yoochan.kim): a file from before these settings is filled in by the store, so this fallback is a missing file's.
    let deckValues: DeckSettingsValues = {
      fadeInMs: restored?.fadeInMs ?? DEVICE_CONFIG.FADE_IN_MS,
      fadeOutMs: restored?.fadeOutMs ?? DEVICE_CONFIG.FADE_OUT_MS,
      volumePresets: restored?.volumePresets ?? VOLUME_MOVES.FIRST_PRESETS.map((move) => ({ ...move })),
      countdownBuses: restored?.countdownBuses ?? CONSOLE_CONFIG.COUNTDOWN.FIRST_BUSES,
    };
    // Note(yoochan.kim): read even when the file has them, so a missing variable is found at boot and not on a new machine.
    const firstLead = { name: requireEnv('ADMIN_CONTACT_NAME'), phone: requireEnv('ADMIN_CONTACT_PHONE') };
    let contactsValues: ContactsValues = restored?.contacts ?? { setup: firstContacts(firstLead), picked: null };
    let seenDevices: readonly SeenDevice[] = restored?.devices ?? [];
    const persist = (): void => stateStore.save({
      ...preferences, clockOffsetSec: clock.offset(), deskJournal, deskNotes, ...deckValues, devices: seenDevices,
      contacts: contactsValues,
    });
    clock.onChange(persist);
    const deckSettings = new DeckSettings(deckValues, (values) => {
      deckValues = values;
      persist();
    });
    const devices: DeviceBook = new DeviceBook(seenDevices, () => clock.now(), (kept) => {
      seenDevices = kept;
      persist();
    }, () => notifier.state({ devices: devices.list() }));
    const contacts = new Contacts(contactsValues, () => clock.now(), (values) => {
      contactsValues = values;
      persist();
    }, (contact) => notifier.state({ contact }));
    this.contacts = contacts;
    contacts.start();
    const connections = new Map<string, ServerSocket>();
    const chat = new Chat(requireEnv('CHAT_FILE_PATH'), () => clock.now());

    const player = new Player(
      new AudioDevice(new MpvClient(), initialConfig.currentSong, trackLibrary.songFiles(), () => ({
        inMs: deckSettings.get().fadeInMs, outMs: deckSettings.get().fadeOutMs,
      })),
      initialConfig,
      (song) => trackLibrary.volumeOf(song),
      (snapshot) => {
        preferences = snapshot;
        persist();
      }
    );
    // Note(yoochan.kim): positions are lost on restart; the fades are logged once so a later fade=in line has a length.
    log.info('player', null, 'Player restored', {
      song: initialConfig.currentSong,
      volume: initialConfig.serverVolume,
      mute: initialConfig.muted,
      at: 'every song at its beginning',
      fadeIn: `${deckValues.fadeInMs}ms from ${DEVICE_CONFIG.FADE_EDGE_DB} dB`,
      fadeOut: `${deckValues.fadeOutMs}ms to ${DEVICE_CONFIG.FADE_OUT_SILENT_DB} dB`,
    });

    const adminSessionManager = new AdminSessionManager();
    const lockCoordinator = new LockCoordinator(notifier);
    // Note(yoochan.kim): a hold's journal from before a stop is handed back here and restored once the desk answers.
    const deskHolds = new DeskHolds(consoleDevice, CONSOLE_CONFIG.HOLD, (entries) => {
      deskJournal = entries;
      persist();
    }, deskJournal, {
      now: () => clock.now(),
      notes: deskNotes,
      keep: (notes) => {
        deskNotes = [...notes];
        persist();
      },
      // Note(yoochan.kim): a hold left from before a restart can report once it starts putting back, after this line.
      changed: () => { if (this.deskHolds) notifier.state({ deskUse: this.deskHolds.use() }); },
    });
    this.deskHolds = deskHolds;
    const mixerConsole = new MixerConsole(consoleDevice, deskHolds);
    mixerConsole.onChange(() => notifier.state({ console: mixerConsole.read() }));
    const flowRunner = new FlowRunner(
      player, trackLibrary, lockCoordinator, notifier, clock, mixerConsole,
      () => {
        const { block, open } = countdownDesk(deckSettings.get().countdownBuses);
        return [...block, ...open];
      },
      FLOW_CONFIG.TIMING,
    );
    this.flowRunner = flowRunner;
    const levelMatcher = new LevelMatcher(
      player, trackLibrary, lockCoordinator, notifier, mixerConsole, flowRunner,
      {
        output: CONSOLE_CONFIG.MEASURE_OUTPUT,
        mainMuted: CONSOLE_CONFIG.MEASURE_MAIN_MUTED,
      },
      LEVEL_CONFIG.TIMING,
    );
    this.levelMatcher = levelMatcher;
    const adminSession = new AdminSession(player, lockCoordinator, notifier, clock, levelMatcher);
    this.adminSession = adminSession;
    // Note(yoochan.kim): a gate a run leaves to a person is theirs from here, with the hour a person's hold has.
    flowRunner.onGateHandedOver(() => {
      adminSession.engage();
      notifier.state({ adminHold: adminSession.adminHold(), musicEndsAt: adminSession.musicEndsAt() });
    });
    const autoStarter = new AutoStarter(schedule, clock, flowRunner);
    this.autoStarter = autoStarter;
    autoStarter.start();
    this.quietGuard = new QuietGuard(
      player, lockCoordinator, notifier, (song) => trackLibrary.volumeOf(song),
      () => flowRunner.ownsDeck() || levelMatcher.ownsDeck(), PLAYER_TIMING,
    );

    const appVersions: AppVersions = new AppVersions(
      requestApk, () => notifier.state({ appVersions: appVersions.read() }), APK_CONFIG.VERSIONS,
    );
    this.appVersions = appVersions;

    const deps: ServerDeps = {
      notifier,
      player,
      lockCoordinator,
      adminSessionManager,
      mixerConsole,
      trackLibrary,
      uploads,
      fetcher,
      flowRunner,
      schedule,
      autoStarter,
      adminSession,
      clock,
      levelMatcher,
      deckSettings,
      devices,
      chat,
      contacts,
      appVersions,
      connections,
    };

    this.pingInterval = setInterval(() => {
      notifier.ping(clock.now(), clock.offset());
    }, SOCKET_CONFIG.PING_INTERVAL_MS);

    io.on('connection', (socket) => {
      // Note(yoochan.kim): a client stuck on long-polling feels slow, and nothing else in the log shows the transport.
      log.info('server', socket, 'Socket connected', {
        ip: socket.handshake.address,
        transport: socket.conn.transport.name,
      });
      socket.conn.on('upgrade', (transport) => {
        log.info('server', socket, 'Transport upgraded', { transport: transport.name });
      });

      connections.set(socket.id, socket);
      registerHandlers(socket, deps);

      socket.on('disconnect', (reason) => {
        // Note(yoochan.kim): the admin lock is global and outlives a disconnect; only the admin session is dropped.
        log.info('server', socket, 'Socket disconnected', { reason });
        connections.delete(socket.id);
        clearTimeout(socket.data.proofWait);
        deps.devices.left(socket.id);
      });
    });
  }

  /** Leaves mpv to be released when the process exits. */
  stop(): void {
    log.info('server', null, 'Shutting down');

    // Note(yoochan.kim): Cancel a run in flight so its timers cannot outlive the process.
    if (this.flowRunner) {
      this.flowRunner.dispose();
      this.flowRunner = null;
    }
    if (this.autoStarter) {
      this.autoStarter.dispose();
      this.autoStarter = null;
    }
    if (this.adminSession) {
      this.adminSession.dispose();
      this.adminSession = null;
    }
    if (this.uploads) {
      this.uploads.dispose();
      this.uploads = null;
    }
    if (this.levelMatcher) {
      this.levelMatcher.dispose();
      this.levelMatcher = null;
    }
    if (this.deskHolds) {
      this.deskHolds.dispose();
      this.deskHolds = null;
    }
    if (this.quietGuard) {
      this.quietGuard.dispose();
      this.quietGuard = null;
    }
    if (this.ntpServer) {
      this.ntpServer.dispose();
      this.ntpServer = null;
    }
    if (this.appVersions) {
      this.appVersions.dispose();
      this.appVersions = null;
    }
    if (this.contacts) {
      this.contacts.dispose();
      this.contacts = null;
    }
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
    if (this.io) {
      this.io.close();
      this.io = null;
    }
  }
}

export default MediaServer;
