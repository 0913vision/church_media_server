import { PlaybackState } from '../protocol.ts';
import type Player from './Player.ts';
import type LockCoordinator from '../lock/LockCoordinator.ts';
import type Notifier from '../notify/Notifier.ts';
import type { SongId } from '../constants/songs.ts';
import { log } from '../utils/logger.ts';
import { errorMessage } from '../utils/errors.ts';

export interface QuietTiming {
  readonly SILENT_STOP_AFTER_MS: number;
  readonly SILENT_CHECK_MS: number;
}

/**
 * A panel song left playing at volume 0 is stopped after a while, and its level put back.
 *
 * Note(yoochan.kim): the user's list (2026-12): a phone turned all the way down instead of paused plays on unheard for
 * hours, and the next person to press play gets silence. Putting the level back happens only here.
 */
class QuietGuard {
  private since: number | null = null;
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly player: Player,
    private readonly lockCoordinator: LockCoordinator,
    private readonly notifier: Notifier,
    private readonly levelOf: (song: SongId) => number,
    /** A run or a measurement has the deck: what it plays at is its own business. */
    private readonly deckIsTaken: () => boolean,
    private readonly timing: QuietTiming,
    private readonly now: () => number = Date.now,
  ) {
    this.timer = setInterval(() => void this.check(), timing.SILENT_CHECK_MS);
  }

  dispose(): void {
    clearInterval(this.timer);
  }

  private async check(): Promise<void> {
    const silent = this.player.getState() === PlaybackState.PLAYING && this.player.getDeck().source === 'song'
      && this.player.getVolume() === 0 && !this.deckIsTaken();
    if (!silent) {
      this.since = null;
      return;
    }
    const now = this.now();
    this.since ??= now;
    if (now - this.since < this.timing.SILENT_STOP_AFTER_MS) return;

    this.since = null;
    const song = this.player.getCurrentSong();
    const level = this.levelOf(song);
    try {
      const ran = await this.lockCoordinator.withAudioLock(true, async () => {
        await this.player.pause();
        this.player.setVolume(level);
      });
      if (!ran) return;
    } catch (error) {
      log.error('quietGuard', null, 'Could not stop a song left playing at volume 0', { error: errorMessage(error) });
      return;
    }
    log.info('quietGuard', null, 'Stopped a song left playing at volume 0, its level put back', {
      song, after: `${Math.round(this.timing.SILENT_STOP_AFTER_MS / 60_000)}min`, level,
    });
    this.notifier.state({ playback: PlaybackState.PAUSED, volume: level });
  }
}

export default QuietGuard;
