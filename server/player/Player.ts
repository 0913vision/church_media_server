import { PlaybackState, MuteState } from '../protocol.ts';
import type { DeckSource } from '../protocol.ts';
import type { SongId } from '../constants/songs.ts';
import type { PlayerConfig } from '../constants/playerConfig.ts';
import { PLAYER_TIMING, VOLUME_MOVES } from '../constants/playerConfig.ts';
import type { AudioOutput } from '../hardware/AudioOutput.ts';
import type { PersistedState } from '../state/StateStore.ts';
import { dbFromLevel } from '../hardware/loudness.ts';
import { log } from '../utils/logger.ts';
import { errorMessage } from '../utils/errors.ts';

class Player {
  private state: PlayerConfig;
  /** True while a library track occupies the deck rather than a song */
  private trackMode = false;
  private trackId = '';
  /** What the device is set to right now, mute aside. See getVolume. */
  private liveVolume: number;
  /** Note(yoochan.kim): the panel's songs run under a service without ending, so this resets when the gate opens. */
  private loop = true;
  /** When the panel's song last stopped sounding; null while it plays, or before it ever has. */
  private silentSince: number | null = null;
  /** A volume move under way, stepping until it lands or something else moves the deck; `ended` settles its promise. */
  private moving: { timer: NodeJS.Timeout; ended: () => void } | undefined;

  /** songVolumeOf is asked each time rather than held, so a level someone adjusts applies at the next selection. */
  constructor(
    private readonly device: AudioOutput,
    initialConfig: PlayerConfig,
    private readonly songVolumeOf: (song: SongId) => number,
    private readonly persist: (state: PersistedState) => void,
    private readonly timing: { rewindAfterPausedMs: number; now: () => number } = {
      rewindAfterPausedMs: PLAYER_TIMING.REWIND_AFTER_PAUSED_MS, now: Date.now,
    },
  ) {
    this.state = { ...initialConfig };
    this.liveVolume = this.state.serverVolume;
    this.device.setVolume(this.isMuted() ? 0 : this.state.serverVolume);
  }

  /** Enough of the deck for a log line to tell afterwards what the room heard. */
  private where(): Record<string, string> {
    const at = this.device.position();
    return {
      deck: this.trackMode ? `track ${this.trackId}` : `song ${this.state.currentSong}`,
      at: at === null ? 'unknown' : `${at.toFixed(1)}s`,
      level: this.levelText(),
    };
  }

  private levelText(): string {
    return this.isMuted()
      ? `muted (${this.liveVolume})`
      : `${this.liveVolume} (${dbFromLevel(this.liveVolume).toFixed(1)} dB)`;
  }

  /** No play/pause: a restart always comes back paused. */
  private snapshot(): PersistedState {
    return {
      serverVolume: this.state.serverVolume,
      muted: this.state.muted,
      currentSong: this.state.currentSong
    };
  }

  // --- volume ---
  /** What is sounding, not what the user set: a flow's or an admin's track plays at its own level meanwhile. */
  getVolume(): number {
    return this.liveVolume;
  }

  /** The level the user's own song comes back to. */
  getUserVolume(): number {
    return this.state.serverVolume;
  }

  setVolume(volume: number): void {
    this.stopMove();
    this.applyVolume(volume);
    this.persist(this.snapshot());
  }

  private applyVolume(volume: number): void {
    this.state.serverVolume = Math.round(volume);
    this.liveVolume = Math.round(volume);
    this.device.setVolume(this.isMuted() ? 0 : volume);
  }

  /**
   * Slides the volume to a level over a stretch of time, evenly along the 0-100 scale, which is the fader's shape.
   *
   * Note(yoochan.kim): a hand on a fader, kept as a preset (the user's list, 2026-12). `told` hears each whole level it
   * passes; a volume write, a song change or the deck being taken stops it where it is. Settles once it is over, landed
   * or stopped, which is how long the device is busy with it.
   */
  moveVolume(move: { to: number; overMs: number }, told: (volume: number) => void): Promise<void> {
    this.stopMove();
    const from = this.liveVolume;
    const started = this.timing.now();
    log.info('player', null, 'Volume moving', { from, to: move.to, over: `${move.overMs}ms` });
    const step = (): void => {
      const done = move.overMs <= 0 ? 1 : Math.min(1, (this.timing.now() - started) / move.overMs);
      const before = this.liveVolume;
      this.applyVolume(from + (move.to - from) * done);
      if (this.liveVolume !== before) told(this.liveVolume);
      if (done < 1) return;
      this.stopMove();
      this.persist(this.snapshot());
      log.info('player', null, 'Volume moved', { volume: this.liveVolume });
    };
    return new Promise((ended) => {
      this.moving = { timer: setInterval(step, VOLUME_MOVES.STEP_MS), ended };
      step();
    });
  }

  private stopMove(): void {
    if (!this.moving) return;
    clearInterval(this.moving.timer);
    const { ended } = this.moving;
    this.moving = undefined;
    ended();
  }

  /** Stopped where it is and kept there, as a volume write would be; false when nothing was moving. */
  endMove(): boolean {
    if (!this.moving) return false;
    this.stopMove();
    this.persist(this.snapshot());
    log.info('player', null, 'Volume move stopped', { volume: this.liveVolume });
    return true;
  }

  fadeInMs(): number {
    return this.device.fadeInMs();
  }

  // --- state ---
  getState(): PlaybackState {
    return this.state.state;
  }

  /** `fadeFromStart`: the app's own songs always fade; onSounding fires as sound starts, not when the fade ends; `fadeMs` shortens the fade. */
  async play({ onSounding, fadeFromStart = false, fadeMs }: { onSounding?: () => void; fadeFromStart?: boolean; fadeMs?: number } = {}): Promise<void> {
    await this.rewindIfLongPaused();
    const fade = fadeFromStart || this.device.isPartWay();
    log.info('player', null, 'Play', { ...this.where(), fade: fade && fadeMs !== 0 ? 'in' : 'none' });
    try {
      await this.device.resume(fade, () => {
        this.state.state = PlaybackState.PLAYING;
        onSounding?.();
      }, fadeMs);
    } catch (error) {
      log.error('player', null, 'Failed to play audio', { error: errorMessage(error) });
      throw error;
    }
    this.state.state = PlaybackState.PLAYING;
    // Note(yoochan.kim): a track sounding is not the song; on 2026-12-16 a run in between left 통성기도, paused ten hours, playing on from 51 min.
    if (!this.trackMode) this.silentSince = null;
  }

  /** Note(yoochan.kim): a song left paused for hours starts again from its beginning (the user's list, 2026-12). */
  private async rewindIfLongPaused(): Promise<void> {
    if (this.trackMode || this.silentSince === null) return;
    const pausedMs = this.timing.now() - this.silentSince;
    if (pausedMs < this.timing.rewindAfterPausedMs) return;
    const song = this.state.currentSong;
    this.device.forgetSongTime(song);
    await this.device.loadLastSongTime(song);
    log.info('player', null, 'Back to the beginning after a long pause', { song, pausedFor: `${(pausedMs / 3_600_000).toFixed(1)}h` });
  }

  async pause(): Promise<void> {
    // Note(yoochan.kim): a move left running set the level back up under the fade out, every 50ms until it landed.
    this.endMove();
    log.info('player', null, 'Pause', { ...this.where(), fade: 'out' });
    try {
      await this.device.pause();
    } catch (error) {
      log.error('player', null, 'Failed to pause audio', { error: errorMessage(error) });
      throw error;
    }
    this.state.state = PlaybackState.PAUSED;
    if (!this.trackMode) this.silentSince = this.timing.now();
  }

  /** No fade: a run's notice cut short must stop at once, since a count fading away is still heard as a count. */
  async cut(): Promise<void> {
    if (!this.isPlaying()) return;
    this.endMove();
    log.info('player', null, 'Cut', { ...this.where(), fade: 'none' });
    try {
      await this.device.pause(false);
    } catch (error) {
      log.error('player', null, 'Failed to cut audio', { error: errorMessage(error) });
      throw error;
    }
    this.state.state = PlaybackState.PAUSED;
  }

  // --- mute ---
  getMute(): MuteState {
    return this.state.muted;
  }

  setMute(muted: MuteState): void {
    this.state.muted = muted;
    if (muted === MuteState.MUTED) {
      this.device.setVolume(0);
    } else {
      // Note(yoochan.kim): what was sounding, not the user's setting, while a flow or an admin's track has the deck.
      this.device.setVolume(this.liveVolume);
    }
    this.persist(this.snapshot());
  }

  // --- song ---
  getCurrentSong(): SongId {
    return this.state.currentSong;
  }

  async changeSong(newSong: SongId): Promise<void> {
    this.stopMove();
    const currentSong = this.state.currentSong;
    const wasPlaying = this.isPlaying();

    if (wasPlaying) {
      try {
        await this.device.pause();
      } catch (error) {
        log.error('player', null, 'Failed to pause during song change', { error: errorMessage(error) });
        throw error;
      }
    }

    try {
      // Note(yoochan.kim): a song changed starts from its beginning, and so does the one left (the user's list, 2026-12).
      this.device.forgetSongTime(currentSong);
      this.device.forgetSongTime(newSong);
      this.trackMode = false;
      this.device.loadSong(newSong);
    } catch (error) {
      log.error('player', null, 'Failed to change song', { currentSong, newSong, error: errorMessage(error) });
      throw error;
    }

    const newVolume = this.songVolumeOf(newSong);

    try {
      this.device.setVolume(this.isMuted() ? 0 : newVolume);
    } catch (error) {
      log.error('player', null, 'Failed to set volume during song change', { newVolume, error: errorMessage(error) });
      throw error;
    }

    this.state.currentSong = newSong;
    this.state.state = PlaybackState.PAUSED;
    this.silentSince = null;
    this.state.serverVolume = newVolume;
    this.liveVolume = newVolume;
    this.persist(this.snapshot());

    try {
      await this.device.loadLastSongTime(newSong);
    } catch (error) {
      log.error('player', null, 'Failed to load last song time', { newSong, error: errorMessage(error) });
      throw error;
    }
    log.info('player', null, 'Song changed', {
      from: currentSong,
      ...this.where(),
      fade: wasPlaying ? 'out' : 'none',
    });
  }

  /** Apart from playTrackAt: a fade takes seconds, and the caller works out where its timeline is after it. */
  async takeDeck(fade = true): Promise<void> {
    this.stopMove();
    // Note(yoochan.kim): captured once, since a track's position must never be written into a song's memory.
    if (!this.trackMode) {
      log.info('player', null, 'Deck taken from the song', {
        ...this.where(),
        fade: fade && this.isPlaying() ? 'out' : 'none',
      });
      this.device.captureSongTime(this.state.currentSong);
      if (this.isPlaying()) this.silentSince = this.timing.now();
      this.trackMode = true;
    }
    if (fade && this.isPlaying()) {
      try {
        await this.device.pause();
      } catch (error) {
        log.error('player', null, 'Failed to fade out before a flow took the deck', { error: errorMessage(error) });
        throw error;
      }
      this.state.state = PlaybackState.PAUSED;
    }
  }

  /** Leaves serverVolume alone so restoreSong brings the user's level back; muted stays silent even for a flow. */
  async playTrackAt(
    track: { id: string; file: string }, offsetSec: number, volume: number, loop = false, fadeLimitMs?: number,
  ): Promise<void> {
    try {
      // Note(yoochan.kim): the caller has taken the deck; a fade here would put seconds between a run's tracks.
      await this.takeDeck(false);
      this.device.setVolume(this.isMuted() ? 0 : volume);
      this.liveVolume = volume;
      await this.device.playFileAt(track.file, offsetSec, loop, fadeLimitMs);
    } catch (error) {
      log.error('player', null, 'Failed to play track', { track: track.id, offsetSec, volume, error: errorMessage(error) });
      throw error;
    }
    this.trackId = track.id;
    this.state.state = PlaybackState.PLAYING;
  }

  /** Loaded paused so starting it on its second is only an unpause; the caller has already taken the deck. */
  async cueTrack(track: { id: string; file: string }, volume: number): Promise<void> {
    try {
      await this.takeDeck(false);
      this.device.setVolume(this.isMuted() ? 0 : volume);
      this.liveVolume = volume;
      this.device.loadFile(track.file, false);
    } catch (error) {
      log.error('player', null, 'Failed to cue track', { track: track.id, volume, error: errorMessage(error) });
      throw error;
    }
    this.trackId = track.id;
    this.state.state = PlaybackState.PAUSED;
  }

  /** Loaded paused at a point in it, for a run joining it part-way on the moment it names; the caller has taken the deck. */
  async cueTrackAt(track: { id: string; file: string }, offsetSec: number, volume: number): Promise<void> {
    try {
      await this.takeDeck(false);
      this.device.setVolume(this.isMuted() ? 0 : volume);
      this.liveVolume = volume;
      await this.device.cueFileAt(track.file, offsetSec);
    } catch (error) {
      log.error('player', null, 'Failed to cue track', { track: track.id, offsetSec, volume, error: errorMessage(error) });
      throw error;
    }
    this.trackId = track.id;
    this.state.state = PlaybackState.PAUSED;
  }

  /** A run's next track after the one playing, so it starts the moment that one ends; the deck still names the one playing. */
  queueTrack(track: { file: string }): void {
    this.device.queueFile(track.file);
  }

  clearQueue(): void {
    this.device.clearQueue();
  }

  /** Whether mpv has run on into this track. */
  isOn(track: { file: string }): boolean {
    return this.device.playingFile() === track.file;
  }

  /** mpv has run on into a run's next track: the deck names it and takes its level. */
  ranOnInto(track: { id: string }, volume: number): void {
    this.device.setVolume(this.isMuted() ? 0 : volume);
    this.liveVolume = volume;
    this.trackId = track.id;
    this.state.state = PlaybackState.PLAYING;
  }

  /** Note(yoochan.kim): chosen, not started, like picking a panel song: pressing a name says which, not go. */
  async selectTrack(track: { id: string; file: string }, volume: number, loop: boolean): Promise<void> {
    try {
      await this.takeDeck();
      this.device.setVolume(this.isMuted() ? 0 : volume);
      this.liveVolume = volume;
      this.device.loadFile(track.file, loop);
    } catch (error) {
      log.error('player', null, 'Failed to select track', { track: track.id, error: errorMessage(error) });
      throw error;
    }
    this.trackId = track.id;
    this.state.state = PlaybackState.PAUSED;
    // Note(yoochan.kim): no position: the file is still loading and mpv would report the previous one's.
    log.info('player', null, 'Track put on the deck', { deck: `track ${track.id}`, level: this.levelText(), loop });
  }

  getDeck(): DeckSource {
    return this.trackMode ? { source: 'track', id: this.trackId } : { source: 'song' };
  }

  async restoreSong(fade = true): Promise<void> {
    if (!this.trackMode) return;
    this.stopMove();

    const wasPlaying = this.isPlaying();
    try {
      if (wasPlaying) {
        // Note(yoochan.kim): music at its own end has no cut to cover, and fading it costs seconds of silence.
        await this.device.pause(fade);
      }
      // Note(yoochan.kim): the flow played at its own level; the user's comes back with their song.
      this.device.setVolume(this.isMuted() ? 0 : this.state.serverVolume);
      this.liveVolume = this.state.serverVolume;
      this.device.loadSong(this.state.currentSong);
      await this.device.loadLastSongTime(this.state.currentSong);
    } catch (error) {
      log.error('player', null, 'Failed to restore song after track playback', { error: errorMessage(error) });
      throw error;
    }
    this.state.state = PlaybackState.PAUSED;
    this.trackMode = false;
    this.trackId = '';
    this.loop = true;
    log.info('player', null, 'Deck back to the song', {
      ...this.where(),
      fade: wasPlaying && fade ? 'out' : 'none',
    });
  }

  getLoop(): boolean {
    return this.loop;
  }

  /** Never true for the panel's songs, which loop. */
  hasEnded(): boolean {
    return this.device.hasEnded();
  }

  setLoop(loop: boolean): void {
    this.loop = loop;
    this.device.setLoop(loop);
  }

  // --- utility ---

  isPlaying(): boolean {
    return this.state.state === PlaybackState.PLAYING;
  }

  isMuted(): boolean {
    return this.state.muted === MuteState.MUTED;
  }
}

export default Player;
