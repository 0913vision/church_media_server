import fs from 'node:fs';
import path from 'node:path';
import { ATTRIBUTES, isDeskUser, isMuteState } from '../protocol.ts';
import { DEVICE_CONFIG } from '../constants/deviceConfig.ts';
import { VOLUME_MOVES } from '../constants/playerConfig.ts';
import { CONSOLE_CONFIG } from '../constants/consoleConfig.ts';
import { asCountdownBuses } from '../console/countdownDesk.ts';
import { asVolumePresets } from '../player/volumeMoves.ts';
import type { DeckSettingsValues } from '../player/DeckSettings.ts';
import type { SeenDevice } from '../clients/DeviceBook.ts';
import { asContactsValues } from '../contacts/Contacts.ts';
import type { ContactsValues } from '../contacts/Contacts.ts';
import type { DeskNote } from '../protocol.ts';
import { log } from '../utils/logger.ts';
import { errorMessage } from '../utils/errors.ts';
import { isWireInstant } from '../utils/instant.ts';
import type { StateStore, PersistedState, PersistedAll } from './StateStore.ts';
import type { DeskJournalEntry } from '../console/DeskHolds.ts';

class FileStateStore implements StateStore {
  constructor(private readonly filePath: string) {}

  load(): PersistedAll | null {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch {
      // Note(yoochan.kim): a missing file is the normal first boot.
      return null;
    }

    try {
      const parsed: unknown = JSON.parse(raw);
      if (!this.isValid(parsed)) {
        log.warn('stateStore', null, 'Persisted state invalid, ignoring', { filePath: this.filePath });
        return null;
      }
      const offset = (parsed as Record<string, unknown>).clockOffsetSec;
      return {
        serverVolume: parsed.serverVolume,
        muted: parsed.muted,
        currentSong: parsed.currentSong,
        // Note(yoochan.kim): a file written before the clock existed declares no correction, which is what 0 means.
        clockOffsetSec: typeof offset === 'number' && Number.isFinite(offset) ? offset : 0,
        deskJournal: this.deskJournal((parsed as Record<string, unknown>).deskJournal),
        deskNotes: this.deskNotes((parsed as Record<string, unknown>).deskNotes),
        ...this.deckSettings(parsed as Record<string, unknown>),
        devices: this.devices((parsed as Record<string, unknown>).devices),
        contacts: this.contacts((parsed as Record<string, unknown>).contacts),
      };
    } catch (error) {
      log.error('stateStore', null, 'Failed to read persisted state', { error: errorMessage(error) });
      return null;
    }
  }

  save(state: PersistedAll): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      // Note(yoochan.kim): temp file then rename, so a crash mid-write cannot corrupt the file.
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (error) {
      // Note(yoochan.kim): Persistence is best-effort: a write failure must never break playback.
      log.error('stateStore', null, 'Failed to persist state', { error: errorMessage(error) });
    }
  }

  /** A damaged journal is reported and dropped rather than costing the preferences beside it. */
  private deskJournal(value: unknown): DeskJournalEntry[] {
    if (value === undefined) return [];
    const isEntry = (entry: unknown): entry is DeskJournalEntry => {
      const e = entry as Record<string, unknown> | null;
      const original = e?.original as Record<string, unknown> | undefined;
      return typeof e?.address === 'string'
        && e.address.startsWith('/')
        && (original?.type === 'i' || original?.type === 'f')
        && typeof original.value === 'number'
        && Number.isFinite(original.value);
    };
    if (Array.isArray(value) && value.every(isEntry)) return value;
    log.error('stateStore', null, 'Desk journal unreadable; the desk may not be where it was', { filePath: this.filePath });
    return [];
  }

  /**
   * A file from before these settings existed holds none, so the fades are the lengths the room had (2.0s in, 2.5s out)
   * the presets the user's own examples, and a countdown on the buses it first went to; one out of range or damaged is reported and replaced the same way.
   */
  private deckSettings(parsed: Record<string, unknown>): DeckSettingsValues {
    const fade = (value: unknown, range: { min: number; max: number }, fallback: number, name: string): number => {
      if (value === undefined) return fallback;
      if (typeof value === 'number' && Number.isInteger(value) && value >= range.min && value <= range.max) return value;
      log.error('stateStore', null, 'A fade length unreadable; the usual one is used', { setting: name, value: String(value) });
      return fallback;
    };
    const presets = parsed.volumePresets === undefined ? null : asVolumePresets(parsed.volumePresets);
    if (parsed.volumePresets !== undefined && presets === null) {
      log.error('stateStore', null, 'Volume presets unreadable; the first ones are used', { filePath: this.filePath });
    }
    const buses = parsed.countdownBuses === undefined ? null : asCountdownBuses(parsed.countdownBuses);
    if (parsed.countdownBuses !== undefined && buses === null) {
      log.error('stateStore', null, 'Countdown buses unreadable; the first ones are used', { filePath: this.filePath });
    }
    return {
      fadeInMs: fade(parsed.fadeInMs, ATTRIBUTES.fadeInMs.range, DEVICE_CONFIG.FADE_IN_MS, 'fadeInMs'),
      fadeOutMs: fade(parsed.fadeOutMs, ATTRIBUTES.fadeOutMs.range, DEVICE_CONFIG.FADE_OUT_MS, 'fadeOutMs'),
      volumePresets: presets ?? VOLUME_MOVES.FIRST_PRESETS.map((move) => ({ ...move })),
      countdownBuses: buses ?? CONSOLE_CONFIG.COUNTDOWN.FIRST_BUSES,
    };
  }

  /** A file from before the list existed has none; a damaged one is reported and started afresh. */
  private devices(value: unknown): SeenDevice[] {
    if (value === undefined) return [];
    const isDevice = (device: unknown): device is SeenDevice => {
      const d = device as Record<string, unknown> | null;
      return typeof d?.id === 'string' && typeof d.name === 'string' && typeof d.address === 'string'
        && isWireInstant(d.firstSeen) && isWireInstant(d.lastSeen) && typeof d.hasKey === 'boolean' && typeof d.admin === 'boolean';
    };
    // Note(yoochan.kim): a device kept from before the chat says at its next hello whether it shows one.
    if (Array.isArray(value) && value.every(isDevice)) return value.map((device) => ({ ...device, showsChat: device.showsChat === true }));
    log.error('stateStore', null, 'Device list unreadable; started afresh', { filePath: this.filePath });
    return [];
  }

  /** Null in a file from before they could be set; damaged ones are reported and set up afresh. */
  private contacts(value: unknown): ContactsValues | null {
    if (value === undefined || value === null) return null;
    const contacts = asContactsValues(value);
    if (!contacts) log.error('stateStore', null, 'Contacts unreadable; set up afresh', { filePath: this.filePath });
    return contacts;
  }

  /** A file from before notes existed has none; a damaged list is reported and dropped like the journal. */
  private deskNotes(value: unknown): DeskNote[] {
    if (value === undefined) return [];
    const text = (field: unknown): field is string => typeof field === 'string';
    const isNote = (note: unknown): note is DeskNote => {
      const n = note as Record<string, unknown> | null;
      return text(n?.id) && isWireInstant(n.at) && isDeskUser(n.by) && Array.isArray(n.moved)
        && n.moved.every((move: Record<string, unknown> | null) => text(move?.strip) && text(move.setting) && isWireInstant(move.at));
    };
    if (Array.isArray(value) && value.every(isNote)) return value;
    log.error('stateStore', null, 'Desk notes unreadable; dropped', { filePath: this.filePath });
    return [];
  }

  private isValid(value: unknown): value is PersistedState {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const v = value as Record<string, unknown>;
    return typeof v.serverVolume === 'number'
      && Number.isFinite(v.serverVolume)
      && v.serverVolume >= 0 && v.serverVolume <= 100
      && isMuteState(v.muted)
      // Note(yoochan.kim): checked against the manifest at boot, so a rewritten manifest cannot void the whole file.
      && typeof v.currentSong === 'string';
  }
}

export default FileStateStore;
