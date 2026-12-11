import { test, describe, before } from 'node:test';
import { strict as assert } from 'node:assert';
import { MuteState, PlaybackState } from '../../server/protocol.ts';
import type { StatePatch } from '../../server/protocol.ts';
import type { AudioOutput } from '../../server/hardware/AudioOutput.ts';
import type Notifier from '../../server/notify/Notifier.ts';

// Note(yoochan.kim): a panel song left playing at volume 0, against a fake output, so nothing sounds.
type Modules = {
  Player: typeof import('../../server/player/Player.ts').default;
  QuietGuard: typeof import('../../server/player/QuietGuard.ts').default;
  LockCoordinator: typeof import('../../server/lock/LockCoordinator.ts').default;
};
let m: Modules;

before(async () => {
  process.env.LOG_LEVEL ??= 'warn';
  m = {
    Player: (await import('../../server/player/Player.ts')).default,
    QuietGuard: (await import('../../server/player/QuietGuard.ts')).default,
    LockCoordinator: (await import('../../server/lock/LockCoordinator.ts')).default,
  };
});

const TIMING = { SILENT_STOP_AFTER_MS: 200, SILENT_CHECK_MS: 20 };
const LEVEL = 47;

function rig(deckIsTaken = (): boolean => false) {
  const device = {
    setVolume: () => {}, resume: async (_f?: boolean, onSounding?: () => void) => { onSounding?.(); }, pause: async () => {},
    isPartWay: () => false, fadeInMs: () => 2000, position: () => 0, captureSongTime: () => {}, forgetSongTime: () => {}, setLoop: () => {},
    hasEnded: () => false, playFileAt: async () => {}, loadFile: () => {}, cueFileAt: async () => {}, queueFile: () => {},
    clearQueue: () => {}, playingFile: () => null, loadSong: () => {}, loadLastSongTime: async () => {},
  } satisfies AudioOutput;
  const told: StatePatch[] = [];
  const notifier = new Proxy({}, { get: (_, key) => (key === 'state' ? (patch: StatePatch) => told.push(patch) : () => {}) }) as unknown as Notifier;
  const player = new m.Player(device, { serverVolume: 0, muted: MuteState.UNMUTED, state: PlaybackState.PAUSED, currentSong: 'fervent' }, () => LEVEL, () => {});
  const guard = new m.QuietGuard(player, new m.LockCoordinator(notifier), notifier, () => LEVEL, deckIsTaken, TIMING);
  return { player, guard, told };
}

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('A panel song left playing at volume 0', () => {
  test('is paused once it has been that long, and its level put back', async (t) => {
    const { player, guard, told } = rig();
    t.after(() => guard.dispose());
    await player.play();
    await settle(TIMING.SILENT_STOP_AFTER_MS + 120);
    assert.equal(player.getState(), PlaybackState.PAUSED);
    assert.equal(player.getVolume(), LEVEL, 'the song\'s own level, not 0');
    assert.ok(told.some((patch) => patch.playback === PlaybackState.PAUSED && patch.volume === LEVEL), 'every screen told');
  });

  test('raised before then, it plays on and the count starts again', async (t) => {
    const { player, guard } = rig();
    t.after(() => guard.dispose());
    await player.play();
    await settle(TIMING.SILENT_STOP_AFTER_MS / 2);
    player.setVolume(5);
    await settle(30);
    player.setVolume(0);
    await settle(TIMING.SILENT_STOP_AFTER_MS * 0.7);
    assert.equal(player.getState(), PlaybackState.PLAYING);
    assert.equal(player.getVolume(), 0);
  });

  test('is left alone while a run or a measurement has the deck', async (t) => {
    const { player, guard } = rig(() => true);
    t.after(() => guard.dispose());
    await player.play();
    await settle(TIMING.SILENT_STOP_AFTER_MS + 120);
    assert.equal(player.getState(), PlaybackState.PLAYING);
  });
});
