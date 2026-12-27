import type Notifier from './notify/Notifier.ts';
import type Player from './player/Player.ts';
import type LockCoordinator from './lock/LockCoordinator.ts';
import type AdminSessionManager from './auth/AdminSessionManager.ts';
import type MixerConsole from './console/MixerConsole.ts';
import type TrackLibrary from './tracks/TrackLibrary.ts';
import type Uploads from './tracks/Uploads.ts';
import type Fetcher from './tracks/Fetcher.ts';
import type FlowRunner from './flow/FlowRunner.ts';
import type Schedule from './schedule/Schedule.ts';
import type AutoStarter from './schedule/AutoStarter.ts';
import type AdminSession from './lock/AdminSession.ts';
import type Clock from './clock/Clock.ts';
import type LevelMatcher from './level/LevelMatcher.ts';
import type DeckSettings from './player/DeckSettings.ts';
import type DeviceBook from './clients/DeviceBook.ts';
import type Chat from './chat/Chat.ts';
import type Contacts from './contacts/Contacts.ts';
import type AppVersions from './update/AppVersions.ts';
import type { ServerSocket } from './constants/socketConfig.ts';

/** Own module, so the attribute and command tables use it without importing the handlers that register them. */
export interface ServerDeps {
  /** Single owner of all S2C emission */
  notifier: Notifier;
  player: Player;
  lockCoordinator: LockCoordinator;
  adminSessionManager: AdminSessionManager;
  mixerConsole: MixerConsole;
  trackLibrary: TrackLibrary;
  /** Audio sent to POST /uploads, waiting for addTrack */
  uploads: Uploads;
  /** Fetches a YouTube video's audio for addTrack, one at a time */
  fetcher: Fetcher;
  /** Runs the one flow this server may have in flight */
  flowRunner: FlowRunner;
  /** The weekly calendar: which flows exist and when they may run */
  schedule: Schedule;
  autoStarter: AutoStarter;
  /** Everything about a gate a person holds that runs on a clock */
  adminSession: AdminSession;
  /** Church time — every instant on the wire is read against it */
  clock: Clock;
  /** Measures a track on the desk and moves its level onto a target */
  levelMatcher: LevelMatcher;
  /** How long the deck's fades take, and the volume moves an admin keeps */
  deckSettings: DeckSettings;
  /** Every device that has connected, by its key or, without one, its name */
  devices: DeviceBook;
  /** What each device and the broadcast room have written to each other; sent only through chat/chatTo.ts */
  chat: Chat;
  /** Who a client tells the user to call, by the hours or by hand */
  contacts: Contacts;
  /** Which app version the file server holds for each device */
  appVersions: AppVersions;
  /** Every connection open now, by socket id, so a grant reaches a device's connections at once */
  connections: ReadonlyMap<string, ServerSocket>;
}
