import type { VolumeMove } from '../protocol.ts';

export interface DeckSettingsValues {
  fadeInMs: number;
  fadeOutMs: number;
  volumePresets: readonly VolumeMove[];
  /** The X32 buses a countdown is heard on, in order */
  countdownBuses: readonly number[];
}

/** What an admin sets about the deck: how long its fades take, the volume moves kept at hand, and where a countdown is heard. */
class DeckSettings {
  private values: DeckSettingsValues;

  constructor(initial: DeckSettingsValues, private readonly keep: (values: DeckSettingsValues) => void) {
    this.values = { ...initial };
  }

  get(): DeckSettingsValues {
    return this.values;
  }

  /** Kept at once, so a restart comes back with what was set. */
  set(change: Partial<DeckSettingsValues>): void {
    this.values = { ...this.values, ...change };
    this.keep(this.values);
  }
}

export default DeckSettings;
