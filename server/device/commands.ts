import fs from 'node:fs';
import { PlaybackState, RejectReason } from '../protocol.ts';
import type { CommandName, StatePatch } from '../protocol.ts';
import { ADMIN_CONFIG } from '../constants/authConfig.ts';
import { verifyPassword } from '../auth/password.ts';
import type { ServerSocket } from '../constants/socketConfig.ts';
import type { ServerDeps } from '../deps.ts';
import { runsOn, validate } from '../schedule/Schedule.ts';
import { isYoutube } from '../tracks/Fetcher.ts';
import { asCountdownBuses, countdownBuses } from '../console/countdownDesk.ts';
import { DeskHeldError } from '../console/DeskHolds.ts';
import { DeskSilentError } from '../console/MixerConsole.ts';
import { asVolumeMove } from '../player/volumeMoves.ts';
import { keyId, publicKeyOf, signedBy } from '../clients/deviceKeys.ts';
import { asDraft } from '../chat/Chat.ts';
import { ownChat, tellAdmin, tellChat, tellRoom } from '../chat/chatTo.ts';
import { log } from '../utils/logger.ts';

/** Tagged, as the protocol is, so success and failure are both something the caller has to look at. */
export type CommandOutcome = { ok: true } | { ok: false; reason: RejectReason };

export const DONE: CommandOutcome = { ok: true };
export function refuse(reason: RejectReason): CommandOutcome {
  return { ok: false, reason };
}

/** Gating is per command: authenticate must work while the admin lock is held, or nobody could release it. */
export interface CommandSpec {
  run(args: unknown, deps: ServerDeps, socket: ServerSocket): Promise<CommandOutcome>;
}

function argsObject(args: unknown): Record<string, unknown> {
  return typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
}

/** The connections a device has open now, to grant or take admin on at once. */
function connectionsOf(id: string, deps: ServerDeps): ServerSocket[] {
  return deps.devices.socketsOf(id).flatMap((socketId) => deps.connections.get(socketId) ?? []);
}

/** Note(yoochan.kim): read before the calendar validates, so a missing track is unknownTrack, not invalidValue. */
function tracksNamedBy(entry: unknown): string[] {
  const parts = argsObject(entry).parts;
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((part) => {
    const tracks = argsObject(part).tracks;
    if (!Array.isArray(tracks)) return [];
    return tracks.map((track) => argsObject(track).id).filter((id): id is string => typeof id === 'string');
  });
}

function titleInUse(deps: ServerDeps, title: string, except?: string): boolean {
  const fetching = deps.fetcher.status();
  return deps.trackLibrary.titleTaken(title, except) || (fetching.kind === 'fetching' && fetching.title === title);
}

/** Makes a track of audio that has arrived, and tells every client in one patch. */
function addFrom(deps: ServerDeps, file: string, title: string, durationSec: number, alongside: StatePatch): CommandOutcome {
  const track = deps.trackLibrary.add(file, title, durationSec);
  deps.notifier.state({ ...alongside, tracks: deps.trackLibrary.list() });
  log.info('command', null, 'Track added', { id: track.id, title: track.title, durationSec: track.durationSec });
  return DONE;
}

/** Only implemented commands appear, since ready lists these keys and clients hide whatever is missing. */
export const COMMAND_IMPL: Partial<Record<CommandName, CommandSpec>> = {
  authenticate: {
    async run(args, deps, socket) {
      const password = argsObject(args).password;
      if (typeof password !== 'string') return refuse(RejectReason.INVALID_VALUE);

      if (!verifyPassword(password, ADMIN_CONFIG.ADMIN_PASSWORD_HASH)) {
        log.warn('command', socket, 'Socket failed admin authentication');
        return refuse(RejectReason.INVALID_PASSWORD);
      }

      deps.adminSessionManager.addAdminSocket(socket);
      // Note(yoochan.kim): isAdmin is per-connection, so it goes only to the client it describes.
      tellAdmin(deps, socket);
      log.info('command', socket, 'Socket authenticated as admin');
      return DONE;
    },
  },

  enableConsoleInput: {
    async run(args, deps, socket) {
      const input = argsObject(args).input;
      if (!deps.mixerConsole.has(input)) return refuse(RejectReason.INVALID_VALUE);

      // Note(yoochan.kim): no audio lock: the desk holds no protected state and its OSC bursts are instant.
      const isAdmin = deps.adminSessionManager.isAdminSocket(socket);
      try {
        const allowed = await deps.lockCoordinator.withAdminGate(isAdmin, async () => {
          await deps.mixerConsole.enable(input);
        });
        if (!allowed) {
          log.warn('command', socket, 'Console input blocked (admin lock)', { input });
          return refuse(RejectReason.ADMIN_LOCKED);
        }
      } catch (error) {
        if (error instanceof DeskSilentError) {
          log.warn('command', socket, 'Console input blocked (desk not answering)', { input });
          return refuse(RejectReason.CONSOLE_SILENT);
        }
        if (!(error instanceof DeskHeldError)) throw error;
        log.warn('command', socket, 'Console input blocked (desk held)', { input, address: error.address });
        return refuse(RejectReason.CONSOLE_HELD);
      }
      return DONE;
    },
  },

  initializeConsole: {
    async run(_args, deps, socket) {
      // Note(yoochan.kim): gated like enableConsoleInput: the admin gate only, no audio lock.
      const isAdmin = deps.adminSessionManager.isAdminSocket(socket);
      try {
        const allowed = await deps.lockCoordinator.withAdminGate(isAdmin, async () => {
          // Note(yoochan.kim): the pacing between the desk's steps is the console's own, not added here.
          await deps.mixerConsole.initialize();
        });
        if (!allowed) {
          log.warn('command', socket, 'Console initialize blocked (admin lock)');
          return refuse(RejectReason.ADMIN_LOCKED);
        }
      } catch (error) {
        if (error instanceof DeskSilentError) {
          log.warn('command', socket, 'Console initialize blocked (desk not answering)');
          return refuse(RejectReason.CONSOLE_SILENT);
        }
        if (!(error instanceof DeskHeldError)) throw error;
        log.warn('command', socket, 'Console initialize blocked (desk held)', { address: error.address });
        return refuse(RejectReason.CONSOLE_HELD);
      }
      return DONE;
    },
  },

  setConsoleInputLevel: {
    async run(args, deps, socket) {
      const { input, db } = argsObject(args);
      if (!deps.mixerConsole.adjustable(input)) return refuse(RejectReason.INVALID_VALUE);
      if (typeof db !== 'number' || !Number.isFinite(db) || db < -90 || db > 10) return refuse(RejectReason.INVALID_VALUE);

      // Note(yoochan.kim): gated like enableConsoleInput: the admin gate only, no audio lock.
      const isAdmin = deps.adminSessionManager.isAdminSocket(socket);
      try {
        const allowed = await deps.lockCoordinator.withAdminGate(isAdmin, async () => {
          await deps.mixerConsole.setLevel(input, db);
        });
        if (!allowed) {
          log.warn('command', socket, 'Console level blocked (admin lock)', { input });
          return refuse(RejectReason.ADMIN_LOCKED);
        }
      } catch (error) {
        if (error instanceof DeskSilentError) {
          log.warn('command', socket, 'Console level blocked (desk not answering)', { input });
          return refuse(RejectReason.CONSOLE_SILENT);
        }
        if (!(error instanceof DeskHeldError)) throw error;
        log.warn('command', socket, 'Console level blocked (desk held)', { input, address: error.address });
        return refuse(RejectReason.CONSOLE_HELD);
      }
      return DONE;
    },
  },

  startFlow: {
    // Note(yoochan.kim): the whole plan arrives with the call, and none of it is kept once the run is over.
    async run(args, deps) {
      return deps.flowRunner.start(args);
    },
  },

  stopFlow: {
    async run(_args, deps) {
      return deps.flowRunner.stop();
    },
  },

  extendAdminHold: {
    async run(_args, deps) {
      if (deps.flowRunner.ownsAdminLock()) return refuse(RejectReason.FLOW_ACTIVE);
      if (!deps.adminSession.extend()) return refuse(RejectReason.ADMIN_UNLOCKED);

      deps.notifier.state({ adminHold: deps.adminSession.adminHold() });
      return DONE;
    },
  },

  saveFlow: {
    async run(args, deps) {
      const entry = argsObject(args).flow;
      // Note(yoochan.kim): the calendar checks the rest; only whether each track exists needs the library.
      const named = tracksNamedBy(entry);
      for (const id of named) {
        if (!deps.trackLibrary.get(id)) return refuse(RejectReason.UNKNOWN_TRACK);
        if (deps.trackLibrary.isCountdownTrack(id)) return refuse(RejectReason.NOTICE_TRACK);
      }

      const checked = validate(entry);
      if (checked.ok) {
        // Note(yoochan.kim): a countdown's block depends on its audio's length, so today is tried as a start would.
        const fits = deps.flowRunner.check(deps.schedule.toRunArgs(checked.value, deps.clock.now()));
        if (!fits.ok) return refuse(fits.reason);
      }

      const saved = deps.schedule.save(entry);
      if (!saved.ok) {
        log.warn('command', null, 'Refused a calendar entry', { reason: saved.reason });
        return refuse(RejectReason.INVALID_VALUE);
      }

      deps.notifier.state({ schedule: deps.schedule.list() });
      return DONE;
    },
  },

  deleteFlow: {
    async run(args, deps) {
      const id = argsObject(args).id;
      if (typeof id !== 'string') return refuse(RejectReason.INVALID_VALUE);
      if (!deps.schedule.remove(id)) return refuse(RejectReason.UNKNOWN_FLOW);

      deps.notifier.state({ schedule: deps.schedule.list() });
      return DONE;
    },
  },

  startScheduledFlow: {
    async run(args, deps) {
      const id = argsObject(args).id;
      if (typeof id !== 'string') return refuse(RejectReason.INVALID_VALUE);

      const entry = deps.schedule.get(id);
      if (!entry) return refuse(RejectReason.UNKNOWN_FLOW);

      // Note(yoochan.kim): which day a bare "19:30" means is judged against the day somebody pressed start.
      const now = deps.clock.now();
      if (!runsOn(entry, now)) return refuse(RejectReason.WINDOW_PASSED);

      return deps.flowRunner.start(deps.schedule.toRunArgs(entry, now));
    },
  },

  skipFlow: {
    async run(args, deps) {
      const id = argsObject(args).id;
      if (typeof id !== 'string') return refuse(RejectReason.INVALID_VALUE);
      if (!deps.schedule.get(id)) return refuse(RejectReason.UNKNOWN_FLOW);

      deps.autoStarter.skip(id);
      return DONE;
    },
  },

  setTrackVolume: {
    async run(args, deps) {
      const { id, volume } = argsObject(args);
      if (typeof id !== 'string') return refuse(RejectReason.INVALID_VALUE);
      if (typeof volume !== 'number' || !Number.isInteger(volume) || volume < 0 || volume > 100) {
        return refuse(RejectReason.INVALID_VALUE);
      }
      if (!deps.trackLibrary.get(id)) return refuse(RejectReason.UNKNOWN_TRACK);

      deps.trackLibrary.setVolume(id, volume);
      deps.notifier.state({ tracks: deps.trackLibrary.list() });
      return DONE;
    },
  },

  addTrack: {
    async run(args, deps) {
      const { title, source } = argsObject(args);
      // Note(yoochan.kim): checked before the upload is claimed, so a refused title leaves it for another try.
      if (typeof title !== 'string' || title.trim().length === 0) return refuse(RejectReason.INVALID_VALUE);
      const named = title.trim();
      if (titleInUse(deps, named)) return refuse(RejectReason.TITLE_TAKEN);
      const from = argsObject(source);

      if (from.kind === 'upload') {
        if (typeof from.upload !== 'string') return refuse(RejectReason.INVALID_VALUE);
        const upload = deps.uploads.take(from.upload);
        if (!upload) return refuse(RejectReason.UNKNOWN_UPLOAD);
        return addFrom(deps, upload.file, named, upload.durationSec, {});
      }

      if (from.kind === 'youtube') {
        if (typeof from.url !== 'string' || !isYoutube(from.url)) return refuse(RejectReason.INVALID_VALUE);
        if (deps.fetcher.busy()) return refuse(RejectReason.FETCH_BUSY);

        // Note(yoochan.kim): fetch() claims the slot before it first waits, so this status already says fetching.
        const tell = (): void => deps.notifier.state({ trackFetch: deps.fetcher.status() });
        const fetching = deps.fetcher.fetch(from.url, named, deps.trackLibrary.stagingBase(), tell);
        tell();
        const fetched = await fetching;
        if (!fetched.ok) {
          deps.notifier.state({ trackFetch: deps.fetcher.status() });
          return refuse(fetched.reason);
        }
        // Note(yoochan.kim): minutes have passed, and a rename meanwhile may have taken the title.
        if (deps.trackLibrary.titleTaken(named)) {
          fs.rmSync(fetched.file, { force: true });
          deps.notifier.state({ trackFetch: deps.fetcher.status() });
          return refuse(RejectReason.TITLE_TAKEN);
        }
        // Note(yoochan.kim): idle rides with the new track, so no screen sees a fetch end with nothing to show.
        return addFrom(deps, fetched.file, named, fetched.durationSec, { trackFetch: deps.fetcher.status() });
      }

      return refuse(RejectReason.INVALID_VALUE);
    },
  },

  renameTrack: {
    async run(args, deps) {
      const { id, title } = argsObject(args);
      if (typeof id !== 'string' || typeof title !== 'string') return refuse(RejectReason.INVALID_VALUE);
      const named = title.trim();
      if (named.length === 0) return refuse(RejectReason.INVALID_VALUE);
      if (!deps.trackLibrary.get(id)) return refuse(RejectReason.UNKNOWN_TRACK);
      // Note(yoochan.kim): a panel reads song names once from ready.songs, so a rename would never reach it.
      if (deps.trackLibrary.isDeckSong(id)) return refuse(RejectReason.DECK_SONG);
      if (deps.trackLibrary.isCountdownTrack(id)) return refuse(RejectReason.NOTICE_TRACK);
      if (titleInUse(deps, named, id)) return refuse(RejectReason.TITLE_TAKEN);

      deps.trackLibrary.rename(id, named);
      deps.notifier.state({ tracks: deps.trackLibrary.list() });
      return DONE;
    },
  },

  deleteTrack: {
    async run(args, deps) {
      const id = argsObject(args).id;
      if (typeof id !== 'string') return refuse(RejectReason.INVALID_VALUE);
      if (!deps.trackLibrary.get(id)) return refuse(RejectReason.UNKNOWN_TRACK);
      if (deps.trackLibrary.isDeckSong(id)) return refuse(RejectReason.DECK_SONG);
      if (deps.trackLibrary.isCountdownTrack(id)) return refuse(RejectReason.NOTICE_TRACK);

      const deck = deps.player.getDeck();
      const onDeck = deck.source === 'track' && deck.id === id;
      if (deps.schedule.usedBy(id).length > 0 || deps.flowRunner.uses(id) || onDeck) {
        return refuse(RejectReason.TRACK_IN_USE);
      }

      deps.trackLibrary.remove(id);
      deps.notifier.state({ tracks: deps.trackLibrary.list() });
      log.info('command', null, 'Track deleted', { id });
      return DONE;
    },
  },

  selectTrack: {
    async run(args, deps) {
      const id = argsObject(args).id;
      if (typeof id !== 'string') return refuse(RejectReason.INVALID_VALUE);
      // Note(yoochan.kim): an open panel shows the song it thinks is playing; a track it never chose makes that a lie.
      if (!deps.lockCoordinator.getLockState().admin) return refuse(RejectReason.ADMIN_UNLOCKED);
      // Note(yoochan.kim): a run holds the gate too, so the check above alone would let this in mid-service.
      if (deps.flowRunner.ownsDeck()) return refuse(RejectReason.FLOW_ACTIVE);
      if (deps.levelMatcher.ownsDeck()) return refuse(RejectReason.LEVEL_MATCHING);
      // Note(yoochan.kim): as with a song, a track is put on only over a deck that is paused (the user's list, 2026-12).
      if (deps.player.isPlaying()) return refuse(RejectReason.DECK_PLAYING);

      const track = deps.trackLibrary.get(id);
      if (!track) return refuse(RejectReason.UNKNOWN_TRACK);
      if (deps.trackLibrary.isCountdownTrack(id)) return refuse(RejectReason.NOTICE_TRACK);

      // Note(yoochan.kim): a panel song runs under a service, so it repeats; anything else plays once.
      const loop = deps.trackLibrary.isDeckSong(id);
      const ran = await deps.lockCoordinator.withAudioLock(true, async () => {
        deps.player.setLoop(loop);
        await deps.player.selectTrack(track, track.volume, loop);
      });
      if (!ran) return refuse(RejectReason.DEVICE_BUSY);

      deps.adminSession.sync();
      deps.notifier.state({
        deck: deps.player.getDeck(),
        playback: deps.player.getState(),
        volume: deps.player.getVolume(),
        loop: deps.player.getLoop(),
      });
      return DONE;
    },
  },

  // Note(yoochan.kim): answers once accepted; a measurement runs for minutes, and levelMatch reports how it goes.
  matchTrackLevel: {
    async run(args, deps) {
      return deps.levelMatcher.start(args);
    },
  },

  stopLevelMatch: {
    async run(_args, deps) {
      return deps.levelMatcher.stop();
    },
  },

  resumeLevelMatch: {
    async run(_args, deps) {
      return deps.levelMatcher.resume();
    },
  },

  applyLevelMatch: {
    async run(_args, deps) {
      return deps.levelMatcher.apply();
    },
  },

  cancelLevelMatch: {
    async run(_args, deps) {
      return deps.levelMatcher.cancel();
    },
  },

  revertLevelMatch: {
    async run(_args, deps) {
      return deps.levelMatcher.revert();
    },
  },

  // Note(yoochan.kim): a device with a key is admin by an admin's grant rather than the password (the user, 2026-12-11).
  proveDevice: {
    async run(args, deps, socket) {
      const key = publicKeyOf(socket.data.deviceKey);
      const challenge = socket.data.challenge;
      if (!key || !challenge || !signedBy(key, challenge, argsObject(args).signature)) {
        log.warn('command', socket, 'A device did not prove its key');
        // Note(yoochan.kim): still listed, by the name it gave, which can never be granted admin (the user, 2026-12-11).
        if (!socket.data.proven && socket.data.client !== undefined) {
          clearTimeout(socket.data.proofWait);
          deps.devices.byName(socket.data.client, socket.handshake.address, socket.id);
        }
        return refuse(RejectReason.INVALID_VALUE);
      }
      clearTimeout(socket.data.proofWait);
      socket.data.challenge = undefined;
      socket.data.proven = true;
      const id = keyId(key);
      deps.devices.arrived({
        id, name: socket.data.client ?? 'unknown', hasKey: true, showsChat: socket.data.showsChat === true,
      }, socket.handshake.address, socket.id);
      deps.notifier.stateTo(socket, { chat: ownChat(deps, socket) });
      log.info('command', socket, 'Device proved its key', { id });
      if (deps.devices.isAdmin(id)) {
        deps.adminSessionManager.addAdminSocket(socket);
        tellAdmin(deps, socket);
        log.info('command', socket, 'Socket admin by its device\'s grant', { id });
      }
      return DONE;
    },
  },

  grantDeviceAdmin: {
    async run(args, deps) {
      const id = argsObject(args).id;
      if (typeof id !== 'string' || !deps.devices.grant(id)) return refuse(RejectReason.INVALID_VALUE);
      for (const socket of connectionsOf(id, deps)) {
        deps.adminSessionManager.addAdminSocket(socket);
        tellAdmin(deps, socket);
      }
      log.info('command', null, 'Device granted admin', { id });
      return DONE;
    },
  },

  revokeDeviceAdmin: {
    async run(args, deps) {
      const id = argsObject(args).id;
      if (typeof id !== 'string' || !deps.devices.revoke(id)) return refuse(RejectReason.INVALID_VALUE);
      for (const socket of connectionsOf(id, deps)) {
        deps.adminSessionManager.removeAdminSocket(socket);
        tellAdmin(deps, socket);
      }
      log.info('command', null, 'Device admin taken away', { id });
      return DONE;
    },
  },

  forgetDevice: {
    async run(args, deps) {
      const id = argsObject(args).id;
      const outcome = typeof id === 'string' ? deps.devices.forget(id) : 'notListed';
      if (outcome === 'notListed') return refuse(RejectReason.INVALID_VALUE);
      if (outcome === 'connected') return refuse(RejectReason.DEVICE_CONNECTED);
      log.info('command', null, 'Device forgotten', { id });
      return DONE;
    },
  },

  sendChat: {
    async run(args, deps, socket) {
      const { id, text } = argsObject(args);
      const draft = asDraft(id, text);
      const device = deps.devices.deviceOf(socket.id);
      if (!draft || !device?.hasKey) return refuse(RejectReason.INVALID_VALUE);
      deps.chat.fromDevice(device, draft);
      tellChat(deps, device.id);
      return DONE;
    },
  },

  sendChatTo: {
    async run(args, deps) {
      const { device: to, id, text } = argsObject(args);
      const draft = asDraft(id, text);
      const device = typeof to === 'string' ? deps.devices.get(to) : undefined;
      if (!draft || !device?.showsChat) return refuse(RejectReason.INVALID_VALUE);
      deps.chat.fromRoom(device, draft);
      tellChat(deps, device.id);
      return DONE;
    },
  },

  confirmChat: {
    async run(args, deps) {
      const { device, upTo } = argsObject(args);
      if (typeof device !== 'string' || typeof upTo !== 'string') return refuse(RejectReason.INVALID_VALUE);
      if (!deps.chat.confirmUpTo(device, 'device', upTo)) return refuse(RejectReason.INVALID_VALUE);
      tellChat(deps, device);
      return DONE;
    },
  },

  confirmOwnChat: {
    async run(args, deps, socket) {
      const { upTo } = argsObject(args);
      const device = deps.devices.deviceOf(socket.id);
      if (typeof upTo !== 'string' || !device?.hasKey) return refuse(RejectReason.INVALID_VALUE);
      if (!deps.chat.confirmUpTo(device.id, 'room', upTo)) return refuse(RejectReason.INVALID_VALUE);
      tellChat(deps, device.id);
      return DONE;
    },
  },

  dismissChat: {
    async run(args, deps) {
      const { device, upTo } = argsObject(args);
      if (typeof device !== 'string' || typeof upTo !== 'string') return refuse(RejectReason.INVALID_VALUE);
      if (!deps.chat.dismissUpTo(device, upTo)) return refuse(RejectReason.INVALID_VALUE);
      tellRoom(deps);
      return DONE;
    },
  },

  // Note(yoochan.kim): a hand sliding the fader, kept as a preset or typed in (the user's list, 2026-12).
  moveVolume: {
    async run(args, deps) {
      const move = asVolumeMove(argsObject(args).move);
      if (!move) return refuse(RejectReason.INVALID_VALUE);
      if (deps.flowRunner.ownsDeck()) return refuse(RejectReason.FLOW_ACTIVE);
      if (deps.levelMatcher.ownsDeck()) return refuse(RejectReason.LEVEL_MATCHING);
      // Note(yoochan.kim): busy for the whole move, as for a fade, so the server alone says what may happen meanwhile (the user, 2026-12-17).
      const ran = await deps.lockCoordinator.withAudioLock(true, async () => {
        // Note(yoochan.kim): a paused deck starts at 0 and rises, "꺼져 있으면 0부터 커지는 거" (the user, 2026-12-16); a move to 0 only sets it.
        if (!deps.player.isPlaying() && move.to > 0) {
          deps.player.setVolume(0);
          deps.notifier.state({ volume: 0 });
          await deps.player.play({ onSounding: () => deps.notifier.state({ playback: PlaybackState.PLAYING }), fadeMs: 0 });
        }
        await deps.player.moveVolume(move, (volume) => deps.notifier.state({ volume }));
      });
      if (!ran) return refuse(RejectReason.DEVICE_BUSY);
      return DONE;
    },
  },

  chooseContact: {
    async run(args, deps) {
      const id = argsObject(args).id;
      if (typeof id !== 'string' || !deps.contacts.choose(id)) return refuse(RejectReason.INVALID_VALUE);
      return DONE;
    },
  },

  // Note(yoochan.kim): a run already going takes it too, unless its countdown has the desk by then.
  setCountdownBuses: {
    async run(args, deps) {
      const buses = asCountdownBuses(argsObject(args).buses);
      if (!buses) return refuse(RejectReason.INVALID_VALUE);
      deps.deckSettings.set({ countdownBuses: buses });
      deps.notifier.state({ countdownBuses: countdownBuses(buses) });
      return DONE;
    },
  },

  // Note(yoochan.kim): only the note goes; the move it records was put back on the desk when the hold ended.
  dismissDeskNote: {
    async run(args, deps) {
      const id = argsObject(args).id;
      if (typeof id !== 'string' || !deps.mixerConsole.dismissNote(id)) return refuse(RejectReason.INVALID_VALUE);
      return DONE;
    },
  },
};

export const IMPLEMENTED_COMMANDS: readonly string[] = Object.keys(COMMAND_IMPL);
