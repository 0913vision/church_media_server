import { log } from '../utils/logger.ts';
import { errorMessage } from '../utils/errors.ts';
import { CONSOLE_CONFIG } from '../constants/consoleConfig.ts';
import type { ConsoleInput, DeskUse, DeskUser, LevelMeter } from '../protocol.ts';
import type { ConsoleDevice } from './ConsoleDevice.ts';
import type { DeskChange } from './desk.ts';
import { dbFromFader } from './faderLevel.ts';
import { DeskHeldError } from './DeskHolds.ts';
import { actingAs } from './deskActor.ts';
import type DeskHolds from './DeskHolds.ts';
import type { HeldDesk } from './DeskHolds.ts';

const { MUTE_GROUP_ADDRESS, MATRIX, MAIN } = CONSOLE_CONFIG.INITIALIZE;

function inputAddresses(inputId: string): string[] {
  const input = CONSOLE_CONFIG.INPUTS.find((candidate) => candidate.ID === inputId);
  return (input?.CHANNELS ?? []).flatMap((channel) => [channel.ON_ADDRESS, channel.FADER_ADDRESS]);
}

const INITIALIZE_ADDRESSES = [
  ...CONSOLE_CONFIG.INPUTS.filter((input) => input.AT_SERVICE_START).flatMap((input) => inputAddresses(input.ID)),
  MUTE_GROUP_ADDRESS,
  MATRIX.ADDRESS,
  MATRIX.ON_ADDRESS,
  MAIN.ADDRESS,
  MAIN.ON_ADDRESS,
];

/** The desk is not answering, so a person's change was not sent; nothing is kept to send later. */
export class DeskSilentError extends Error {
  constructor() {
    super('The desk is not answering');
  }
}

const refused = (error: unknown): boolean => error instanceof DeskHeldError || error instanceof DeskSilentError;

/** High-level console controller; the backend (X32 or Mock) is the composition root's pick. */
class MixerConsole {
  constructor(
    private readonly console: ConsoleDevice,
    private readonly holds: DeskHolds,
  ) {}

  /** Refused with DeskHeldError while a hold has any address the input drives, then DeskSilentError. client is who pressed. */
  async enable(inputId: string, client: string): Promise<void> {
    const write = (): Promise<void> => actingAs({ by: 'enable', client }, () => this.console.enable(inputId));
    try {
      await this.holds.writing(inputAddresses(inputId), () => this.whenAnswering(write));
    } catch (error) {
      if (!refused(error)) {
        log.error('mixerConsole', null, 'Error enabling console input', { input: inputId, error: errorMessage(error) });
      }
      throw error;
    }
  }

  /** An adjustable input's faders to a level, refused as enable is. client is who moved it. */
  async setLevel(inputId: string, db: number, client: string): Promise<void> {
    const input = CONSOLE_CONFIG.INPUTS.find((candidate) => candidate.ID === inputId);
    const faders = (input?.CHANNELS ?? []).map((channel) => channel.FADER_ADDRESS);
    const write = (): Promise<void> => actingAs({ by: 'level', client }, () => this.console.setLevel(inputId, db));
    try {
      await this.holds.writing(faders, () => this.whenAnswering(write));
    } catch (error) {
      if (!refused(error)) {
        log.error('mixerConsole', null, 'Error setting a console input level', { input: inputId, db, error: errorMessage(error) });
      }
      throw error;
    }
  }

  /** Refused with DeskHeldError while a hold has any address it would write, then DeskSilentError — nothing is sent. */
  async initialize(client: string): Promise<void> {
    const write = (): Promise<void> => actingAs({ by: 'initialize', client }, () => this.console.initialize());
    try {
      await this.holds.writing(INITIALIZE_ADDRESSES, () => this.whenAnswering(write));
    } catch (error) {
      if (!refused(error)) {
        log.error('mixerConsole', null, 'Error initializing console', { error: errorMessage(error) });
      }
      throw error;
    }
  }

  // Note(yoochan.kim): silent is every input unknown, the test a screen shows it by, so the two never disagree.
  private async whenAnswering(write: () => Promise<void>): Promise<void> {
    if (!this.read().some((input) => input.state.kind === 'read')) throw new DeskSilentError();
    await write();
  }

  /** Sets part of the desk aside for the body and puts it back afterwards — see DeskHolds. */
  holding<T>(by: DeskUser, changes: readonly DeskChange[], body: (desk: HeldDesk) => Promise<T>): Promise<T> {
    return this.holds.holding(by, changes, body);
  }

  /** What the server holds on the desk now, and the notes it keeps — see DeskHolds. */
  use(): DeskUse {
    return this.holds.use();
  }

  dismissNote(id: string): boolean {
    return this.holds.dismiss(id);
  }

  watchMeters(meter: LevelMeter['kind'], listener: (levels: readonly number[]) => void): () => void {
    return this.console.watchMeters(meter, listener);
  }

  /** What lies between a meter and what it stands for: the main fader for the main, nothing for the output. */
  async meterGainDb(meter: LevelMeter['kind']): Promise<number> {
    const gain = meter === 'main' ? CONSOLE_CONFIG.METERS.MAIN.GAIN : CONSOLE_CONFIG.METERS.OUTPUT.GAIN;
    return gain === null ? 0 : dbFromFader((await this.console.query(gain)).value);
  }

  has(inputId: unknown): inputId is string {
    return typeof inputId === 'string' && this.read().some((input) => input.id === inputId);
  }

  /** Whether a person may set this input's level. */
  adjustable(inputId: unknown): inputId is string {
    return typeof inputId === 'string' && this.read().some((input) => input.id === inputId && input.adjustable);
  }

  read(): ConsoleInput[] {
    return this.console.read();
  }

  onChange(listener: () => void): void {
    this.console.onChange(listener);
  }
}

export default MixerConsole;
