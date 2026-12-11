import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { SocketTestHelper, ensureServer, stopServer, TEST_ADMIN_PASSWORD, SCRATCH_TRACK_ID } from './test-helpers.ts';
import { MuteState, PlaybackState, RejectReason } from '../../server/protocol.ts';

before(() => ensureServer());
after(() => stopServer());

// Note(yoochan.kim): a level is state an admin moves, so the test sets the one it asserts instead of mirroring a file.
const TEST_LEVEL = 37;

async function connectAuthedAdmin(): Promise<SocketTestHelper> {
  const admin = new SocketTestHelper();
  await admin.open('write-admin');
  const authed = admin.waitForState((patch) => patch.isAdmin !== undefined);
  admin.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
  await authed;
  return admin;
}

async function lockFree(socket: SocketTestHelper): Promise<void> {
  for (let tries = 0; tries < 80 && (await socket.read()).audioLock; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// Note(yoochan.kim): pins the write-to-state contract and the refusal reasons clients use to explain doing nothing.
describe('Write Tests', () => {
  test('a volume write reaches every client', async () => {
    const actor = new SocketTestHelper();
    const observer = new SocketTestHelper();

    try {
      await actor.open();
      await observer.open();

      const observed = observer.waitForState((patch) => patch.volume !== undefined);
      actor.write('volume', 37);

      assert.strictEqual((await observed).volume, 37);
    } finally {
      actor.disconnect();
      observer.disconnect();
    }
  });

  test('a mute write reaches every client', async () => {
    const actor = new SocketTestHelper();
    const observer = new SocketTestHelper();

    try {
      await actor.open();
      await observer.open();

      const current = (await actor.read()).mute;
      const target = current === MuteState.MUTED ? MuteState.UNMUTED : MuteState.MUTED;

      const observed = observer.waitForState((patch) => patch.mute !== undefined);
      actor.write('mute', target);

      assert.strictEqual((await observed).mute, target);
    } finally {
      actor.disconnect();
      observer.disconnect();
    }
  });

  test('a song write reports song, default volume and pause in one patch', async () => {
    const actor = new SocketTestHelper();

    try {
      await actor.open();

      // Note(yoochan.kim): server state is shared and persists, so switch to whichever song is not current.
      const current = (await actor.read()).song;
      const target = current === 'calm' ? 'fervent' : 'calm';

      const admin = await connectAuthedAdmin();
      const levelled = admin.waitForState((patch) => patch.tracks !== undefined);
      admin.invoke('setTrackVolume', { id: target, volume: TEST_LEVEL });
      await levelled;
      admin.disconnect();

      const observed = actor.waitForState((patch) => patch.song !== undefined);
      actor.write('song', target);

      // Note(yoochan.kim): one patch carries all three, so a client never renders a half-applied song change.
      const patch = await observed;
      assert.strictEqual(patch.song, target);
      assert.strictEqual(patch.volume, TEST_LEVEL, 'the level it was set to is the level it returns to');
      assert.strictEqual(patch.playback, PlaybackState.PAUSED);
    } finally {
      actor.disconnect();
    }
  });

  // Note(yoochan.kim): a lock per write would flicker every client's controls during a drag.
  test('a volume write leaves the audio lock alone', async () => {
    const actor = new SocketTestHelper();
    const observer = new SocketTestHelper();

    try {
      await actor.open();
      await observer.open();

      const collected = observer.collectStates(400);
      actor.write('volume', 55);
      const patches = await collected;

      assert.ok(patches.some((patch) => patch.volume === 55), 'the write itself lands');
      assert.ok(patches.every((patch) => patch.audioLock === undefined), 'no lock announcements');
    } finally {
      actor.disconnect();
      observer.disconnect();
    }
  });
});

describe('Write Rejection Tests', () => {
  test('an out-of-range volume is refused as an invalid value', async () => {
    const actor = new SocketTestHelper();
    try {
      await actor.open();
      const rejected = actor.waitForRejected('volume');
      actor.write('volume', 150);

      assert.strictEqual(await rejected, RejectReason.INVALID_VALUE);
    } finally {
      actor.disconnect();
    }
  });

  test('a non-numeric volume is refused as an invalid value', async () => {
    const actor = new SocketTestHelper();
    try {
      await actor.open();
      const rejected = actor.waitForRejected('volume');
      actor.write('volume', 'loud');

      assert.strictEqual(await rejected, RejectReason.INVALID_VALUE);
    } finally {
      actor.disconnect();
    }
  });

  test('an unknown song is refused as an invalid value', async () => {
    const actor = new SocketTestHelper();
    try {
      await actor.open();
      const rejected = actor.waitForRejected('song');
      actor.write('song', 'metal');

      assert.strictEqual(await rejected, RejectReason.INVALID_VALUE);
    } finally {
      actor.disconnect();
    }
  });

  test('an invalid playback value is refused as an invalid value', async () => {
    const actor = new SocketTestHelper();
    try {
      await actor.open();
      const rejected = actor.waitForRejected('playback');
      actor.write('playback', 2);

      assert.strictEqual(await rejected, RejectReason.INVALID_VALUE);
    } finally {
      actor.disconnect();
    }
  });

  test('an unknown attribute is refused as an unknown target', async () => {
    const actor = new SocketTestHelper();
    try {
      await actor.open();
      const rejected = actor.waitForRejected('tempo');
      actor.write('tempo', 120);

      assert.strictEqual(await rejected, RejectReason.UNKNOWN_TARGET);
    } finally {
      actor.disconnect();
    }
  });

  test('a read-only attribute is refused as not writable', async () => {
    const actor = new SocketTestHelper();
    try {
      await actor.open();
      const rejected = actor.waitForRejected('audioLock');
      actor.write('audioLock', true);

      assert.strictEqual(await rejected, RejectReason.NOT_WRITABLE);
    } finally {
      actor.disconnect();
    }
  });

  test('setting the admin lock without admin rights is refused', async () => {
    const actor = new SocketTestHelper();
    try {
      await actor.open();
      const rejected = actor.waitForRejected('adminLock');
      actor.write('adminLock', true);

      assert.strictEqual(await rejected, RejectReason.NOT_ADMIN);
    } finally {
      actor.disconnect();
    }
  });

  test('writing the song that is already current changes nothing, and is not an error', async () => {
    const actor = new SocketTestHelper();
    try {
      await actor.open();
      const current = (await actor.read()).song as string;

      const quiet = actor.expectNoState((patch) => patch.song !== undefined, 400);
      actor.write('song', current);

      assert.strictEqual(await quiet, true, 'a no-op write should not broadcast');
    } finally {
      actor.disconnect();
    }
  });

  // Note(yoochan.kim): played muted, so nothing reaches the speakers; a tap must not switch the music under the room.
  test('while the deck plays, another song or a track is refused with deckPlaying, and the same song is not', async () => {
    const admin = await connectAuthedAdmin();
    const before = await admin.read();
    try {
      if (before.mute !== MuteState.MUTED) {
        const muted = admin.waitForState((patch) => patch.mute !== undefined);
        admin.write('mute', MuteState.MUTED);
        await muted;
      }
      const playing = admin.waitForState((patch) => patch.playback === PlaybackState.PLAYING, 8000);
      admin.write('playback', PlaybackState.PLAYING);
      await playing;
      // Note(yoochan.kim): playing is told as the sound starts; the fade in holds the audio lock a while longer.
      await lockFree(admin);

      const current = (await admin.read()).song as string;
      admin.write('song', current === 'calm' ? 'fervent' : 'calm');
      assert.strictEqual(await admin.waitForRejected('song'), RejectReason.DECK_PLAYING);
      const quiet = admin.expectNoState((patch) => patch.song !== undefined, 300);
      admin.write('song', current);
      assert.strictEqual(await quiet, true, 'the song already on is no change, and no refusal either');

      const held = admin.waitForState((patch) => patch.adminLock === true);
      admin.write('adminLock', true);
      await held;
      admin.invoke('selectTrack', { id: SCRATCH_TRACK_ID });
      assert.strictEqual(await admin.waitForRejected('selectTrack'), RejectReason.DECK_PLAYING);
    } finally {
      admin.write('adminLock', false);
      await lockFree(admin);
      const paused = admin.waitForState((patch) => patch.playback === PlaybackState.PAUSED, 8000).catch(() => {});
      admin.write('playback', PlaybackState.PAUSED);
      await paused;
      if (before.mute === MuteState.UNMUTED) admin.write('mute', MuteState.UNMUTED);
      await new Promise((resolve) => setTimeout(resolve, 200));
      admin.disconnect();
    }
  });
});
