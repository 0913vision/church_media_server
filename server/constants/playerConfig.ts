import { PlaybackState, MuteState } from '../protocol.ts';
import type { SongId } from './songs.ts';

export interface PlayerConfig {
  serverVolume: number;
  muted: MuteState;
  state: PlaybackState;
  currentSong: SongId;
}

/** How long the deck may sit before it is put back on its own (the user's list, 2026-12). */
export const PLAYER_TIMING = {
  // Note(yoochan.kim): "멈춘 채로 장시간(몇 시간)": a song left paused this long plays from its beginning again. 3h is mine, to be confirmed.
  REWIND_AFTER_PAUSED_MS: 3 * 60 * 60 * 1000,
  // Note(yoochan.kim): "볼륨이 0으로 30분?": playing this long at volume 0 is stopped, and its level put back.
  SILENT_STOP_AFTER_MS: 30 * 60 * 1000,
  SILENT_CHECK_MS: 10 * 1000,
} as const;

/** A volume move: how finely it steps, and the presets an admin starts with (the user's own examples, 2026-12). */
export const VOLUME_MOVES = {
  STEP_MS: 50,
  MAX_OVER_MS: 60_000,
  // Note(yoochan.kim): six fit one row on a phone, where eight pushed the keys off the screen (mockup, 2026-12-11).
  MAX_PRESETS: 6,
  // Note(yoochan.kim): "0으로 3초 40으로 2초 70으로 1초" from the user's list; an admin edits them from there.
  FIRST_PRESETS: [{ to: 0, overMs: 3000 }, { to: 40, overMs: 2000 }, { to: 70, overMs: 1000 }],
} as const;

// Note(yoochan.kim): no starting song: the manifest names the deck's songs, so only the composition root can pick one.
export const INITIAL_PLAYER_CONFIG: Omit<PlayerConfig, 'currentSong'> = {
  serverVolume: 53,
  muted: MuteState.UNMUTED,
  state: PlaybackState.PAUSED
};
