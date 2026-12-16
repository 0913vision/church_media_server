import { test, describe, before } from 'node:test';
import { strict as assert } from 'node:assert';
import { MuteState, PlaybackState } from '../../server/protocol.ts';
import { INITIAL_PLAYER_CONFIG } from '../../server/constants/playerConfig.ts';
import type { PlayerConfig } from '../../server/constants/playerConfig.ts';
import type { AudioOutput } from '../../server/hardware/AudioOutput.ts';
import type { PersistedState } from '../../server/state/StateStore.ts';

// Note(yoochan.kim): a fake output, since what the device is set to is never reported over the socket.

class FakeAudioOutput implements AudioOutput {
  readonly volumeCalls: number[] = [];
  pauseCalls = 0;

  setVolume(volume: number): void {
    this.volumeCalls.push(volume);
  }
  async resume(_fade?: boolean, onSounding?: () => void): Promise<void> {
    onSounding?.();
  }
  async pause(): Promise<void> {
    this.pauseCalls++;
  }
  isPartWay(): boolean {
    return false;
  }
  fadeInMs(): number {
    return 2000;
  }
  position(): number | null {
    return 0;
  }
  captureSongTime(): void {}
  /** In order: what was forgotten and what was sought, so a test reads where a song was put back to. */
  readonly places: string[] = [];
  forgetSongTime(song: string): void {
    this.places.push(`forget ${song}`);
  }
  loadSong(): void {}
  async loadLastSongTime(song: string): Promise<void> {
    this.places.push(`load ${song}`);
  }
  async playFileAt(): Promise<void> {}
  loadFile(): void {}
  async cueFileAt(): Promise<void> {}
  queueFile(): void {}
  clearQueue(): void {}
  playingFile(): string | null {
    return null;
  }
  setLoop(): void {}
  hasEnded(): boolean {
    return false;
  }

  get lastVolume(): number | undefined {
    return this.volumeCalls.at(-1);
  }
}

// Note(yoochan.kim): the logger checks LOG_LEVEL at load, so Player is imported once it is set.
type PlayerCtor = typeof import('../../server/player/Player.ts').default;
let Player: PlayerCtor;

before(async () => {
  process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? 'info';
  Player = (await import('../../server/player/Player.ts')).default;
});

// Note(yoochan.kim): the songs come from the manifest at boot, so a unit test declares its own.
const CALM = 'calm';
const FERVENT = 'fervent';
const SONG_VOLUMES: Record<string, number> = { [CALM]: 50, [FERVENT]: 35 };
const BASE_CONFIG: PlayerConfig = { ...INITIAL_PLAYER_CONFIG, currentSong: CALM };

function makePlayer(initial: PlayerConfig = BASE_CONFIG, clock = { now: 0 }) {
  const device = new FakeAudioOutput();
  const saved: PersistedState[] = [];
  const player = new Player(
    device, { ...initial }, (song) => SONG_VOLUMES[song] ?? 50, (s: PersistedState) => saved.push(s),
    { rewindAfterPausedMs: REWIND_AFTER_MS, now: () => clock.now },
  );
  return { device, saved, player, clock };
}

const REWIND_AFTER_MS = 3 * 60 * 60 * 1000;

describe('Player muted behavior (unit)', () => {
  test('volume change while muted stays silent but remembers the level', () => {
    const { device, player } = makePlayer();
    assert.strictEqual(device.lastVolume, 53, 'constructor applies initial volume');

    player.setMute(MuteState.MUTED);
    assert.strictEqual(device.lastVolume, 0, 'muting drops device to 0');

    player.setVolume(70);
    assert.strictEqual(device.lastVolume, 0, 'device stays silent while muted');
    assert.strictEqual(player.getVolume(), 70, 'remembered volume still updates');

    player.setMute(MuteState.UNMUTED);
    assert.strictEqual(device.lastVolume, 70, 'unmuting restores the remembered volume');
  });

  test('song change while muted keeps the device silent', async () => {
    const { device, player } = makePlayer();
    player.setMute(MuteState.MUTED);

    await player.changeSong(FERVENT);

    assert.strictEqual(player.getCurrentSong(), FERVENT);
    assert.strictEqual(device.lastVolume, 0, 'device stays silent through the song change');
    assert.strictEqual(player.getVolume(), 35, 'remembered volume becomes the new song default');
  });

  test('song change while unmuted applies the new song default volume', async () => {
    const { device, player } = makePlayer();

    await player.changeSong(FERVENT);

    assert.strictEqual(player.getCurrentSong(), FERVENT);
    assert.strictEqual(device.lastVolume, 35);
  });
});

describe('Player persistence (unit)', () => {
  test('persists preferences on volume, mute, and song changes', async () => {
    const { saved, player } = makePlayer();

    player.setVolume(42);
    assert.deepStrictEqual(saved.at(-1), { serverVolume: 42, muted: MuteState.UNMUTED, currentSong: CALM });

    player.setMute(MuteState.MUTED);
    assert.deepStrictEqual(saved.at(-1), { serverVolume: 42, muted: MuteState.MUTED, currentSong: CALM });

    await player.changeSong(FERVENT);
    assert.deepStrictEqual(saved.at(-1), { serverVolume: 35, muted: MuteState.MUTED, currentSong: FERVENT });
  });

  test('restores persisted preferences but boots silent when muted', () => {
    const restored: PlayerConfig = {
      serverVolume: 70,
      muted: MuteState.MUTED,
      currentSong: FERVENT,
      state: PlaybackState.PAUSED
    };
    const { device, player } = makePlayer(restored);

    assert.strictEqual(player.getVolume(), 70);
    assert.strictEqual(player.getCurrentSong(), FERVENT);
    assert.strictEqual(player.isMuted(), true);
    assert.strictEqual(device.lastVolume, 0, 'a muted restore must boot the device silent');
  });
});

describe('Player handing the deck over (unit)', () => {
  test('taking the deck fades out what is sounding, unless told not to', async () => {
    const { device, player } = makePlayer();
    await player.play();

    // Note(yoochan.kim): a run passes false between its own tracks; a fade there would skip the next one's opening.
    await player.takeDeck(false);
    assert.strictEqual(device.pauseCalls, 0, 'no fade between a run\'s own tracks');

    await player.play();
    await player.takeDeck(true);
    assert.strictEqual(device.pauseCalls, 1, 'something else on the deck is brought down first');
  });

  test('nothing sounding means nothing to fade either way', async () => {
    const { device, player } = makePlayer();
    await player.takeDeck(true);
    assert.strictEqual(device.pauseCalls, 0);
  });
});

describe('Where a song starts (unit)', () => {
  test('a song changed starts from its beginning, and the one left forgets its place too', async () => {
    const { device, player } = makePlayer();
    await player.play();
    await player.pause();
    await player.changeSong(FERVENT);
    assert.deepStrictEqual(device.places, ['forget calm', 'forget fervent', 'load fervent']);
  });

  test('a song paused for hours plays from its beginning; one paused a while plays on from where it was', async () => {
    const { device, player, clock } = makePlayer();
    await player.play();
    clock.now = 1000;
    await player.pause();

    clock.now = 1000 + REWIND_AFTER_MS - 1;
    await player.play();
    assert.deepStrictEqual(device.places, [], 'just short of the hours: where it was');

    clock.now += 1000;
    await player.pause();
    clock.now += REWIND_AFTER_MS;
    await player.play();
    assert.deepStrictEqual(device.places, ['forget calm', 'load calm'], 'the hours: from its beginning');
  });

  test('a song taken by a run while playing counts its pause from then', async () => {
    const { device, player, clock } = makePlayer();
    await player.play();
    clock.now = 5000;
    await player.takeDeck(false);
    await player.restoreSong(false);
    clock.now = 5000 + REWIND_AFTER_MS;
    await player.play();
    assert.deepStrictEqual(device.places.slice(-2), ['forget calm', 'load calm']);
  });

  test('a run playing its own music over a song paused for hours still leaves the song to start from its beginning', async () => {
    const { device, player, clock } = makePlayer();
    await player.play();
    clock.now = 1000;
    await player.pause();

    clock.now = 1000 + REWIND_AFTER_MS + 10_000;
    await player.takeDeck(false);
    await player.cueTrackAt({ id: 'fervent', file: 'fervent.mka' }, 11478, 47);
    await player.play();
    clock.now += 25_000;
    await player.restoreSong(true);
    const restored = device.places.length;

    clock.now += 60_000;
    await player.play();
    assert.deepStrictEqual(device.places.slice(restored), ['forget calm', 'load calm']);
  });
});

describe('Moving the volume over time (unit)', () => {
  test('slides evenly to the level, telling each whole step, and is kept once it lands', async () => {
    const { device, player, saved, clock } = makePlayer({ ...BASE_CONFIG, serverVolume: 50 });
    const told: number[] = [];
    player.moveVolume({ to: 40, overMs: 200 }, (volume) => told.push(volume));
    for (let ms = 0; ms <= 300; ms += 50) {
      clock.now = ms;
      await new Promise((resolve) => setTimeout(resolve, 55));
    }
    assert.equal(player.getVolume(), 40);
    assert.equal(player.getUserVolume(), 40, 'the level it lands on is the panel\'s, like a volume write');
    assert.ok(told.length >= 3 && told.every((volume, i) => i === 0 || volume < told[i - 1]!), `stepped down: ${told}`);
    assert.equal(told.at(-1), 40);
    assert.equal(device.lastVolume, 40);
    assert.equal(saved.at(-1)?.serverVolume, 40, 'kept once it landed');
  });

  test('a volume write meanwhile takes over and the move stops where it is', async () => {
    const { player, clock } = makePlayer({ ...BASE_CONFIG, serverVolume: 50 });
    player.moveVolume({ to: 0, overMs: 1000 }, () => {});
    clock.now = 100;
    await new Promise((resolve) => setTimeout(resolve, 60));
    player.setVolume(65);
    clock.now = 2000;
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(player.getVolume(), 65);
  });

  test('pausing stops a move where it is and keeps that level, so nothing pushes the fade out back up', async () => {
    const { device, player, saved, clock } = makePlayer({ ...BASE_CONFIG, serverVolume: 50 });
    await player.play();
    player.moveVolume({ to: 80, overMs: 1000 }, () => {});
    clock.now = 300;
    await new Promise((resolve) => setTimeout(resolve, 60));
    await player.pause();
    const reached = player.getVolume();
    const setsAtPause = device.volumeCalls.length;
    clock.now = 2000;
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.ok(reached > 50 && reached < 80, `stopped part-way: ${reached}`);
    assert.equal(device.volumeCalls.length, setsAtPause, 'nothing set the level after the pause began');
    assert.equal(player.getVolume(), reached);
    assert.equal(saved.at(-1)?.serverVolume, reached, 'kept where it stopped');
  });

  test('over no time it is a plain volume change', () => {
    const { player } = makePlayer({ ...BASE_CONFIG, serverVolume: 50 });
    const told: number[] = [];
    player.moveVolume({ to: 20, overMs: 0 }, (volume) => told.push(volume));
    assert.equal(player.getVolume(), 20);
    assert.deepEqual(told, [20]);
  });
});
