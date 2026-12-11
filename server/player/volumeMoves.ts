import type { VolumeMove } from '../protocol.ts';
import { VOLUME_MOVES } from '../constants/playerConfig.ts';

/** A move as the wire carries it: a whole level 0-100, over 0 to 60s. Null for anything else. */
export function asVolumeMove(value: unknown): VolumeMove | null {
  const { to, overMs } = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof to !== 'number' || !Number.isInteger(to) || to < 0 || to > 100) return null;
  if (typeof overMs !== 'number' || !Number.isInteger(overMs) || overMs < 0 || overMs > VOLUME_MOVES.MAX_OVER_MS) return null;
  return { to, overMs };
}

/** The presets as a whole, at most MAX_PRESETS of them; null if any one is not a move. */
export function asVolumePresets(value: unknown): VolumeMove[] | null {
  if (!Array.isArray(value) || value.length > VOLUME_MOVES.MAX_PRESETS) return null;
  const moves = value.map(asVolumeMove);
  return moves.every((move): move is VolumeMove => move !== null) ? moves : null;
}
