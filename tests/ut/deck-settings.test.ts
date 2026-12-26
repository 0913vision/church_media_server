import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { SocketTestHelper, ensureServer, stopServer, TEST_ADMIN_PASSWORD, SCRATCH_TRACK_ID } from './test-helpers.ts';
import { MuteState, PlaybackState, RejectReason } from '../../server/protocol.ts';

before(() => ensureServer());
after(() => stopServer());

async function admin(name: string): Promise<SocketTestHelper> {
  const helper = new SocketTestHelper();
  await helper.open(name);
  const authed = helper.waitForState((patch) => patch.isAdmin !== undefined);
  helper.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
  await authed;
  return helper;
}

// Note(yoochan.kim): the deck is paused, or muted when a move starts it, so a volume moving changes nothing anyone hears.
describe('The deck\'s settings and moving the volume, over the wire', () => {
  test('fade lengths are an admin\'s to set within their range, and every screen is told', async () => {
    const person = await admin('settings-admin');
    const viewer = new SocketTestHelper();
    const before = await person.read();
    try {
      await viewer.open('settings-viewer');
      viewer.write('fadeInMs', 5000);
      assert.equal(await viewer.waitForRejected('fadeInMs'), RejectReason.NOT_ADMIN);

      const told = viewer.waitForState((patch) => patch.fadeInMs === 6000);
      person.write('fadeInMs', 6000);
      await told;
      person.write('fadeOutMs', 99_000);
      assert.equal(await person.waitForRejected('fadeOutMs'), RejectReason.INVALID_VALUE);
      person.write('fadeOutMs', 100);
      assert.equal(await person.waitForRejected('fadeOutMs'), RejectReason.INVALID_VALUE);
    } finally {
      person.write('fadeInMs', before.fadeInMs);
      await new Promise((resolve) => setTimeout(resolve, 100));
      person.disconnect();
      viewer.disconnect();
    }
  });

  test('presets are an admin\'s list of moves, at most eight, each a whole level over at most a minute', async () => {
    const person = await admin('presets-admin');
    const before = await person.read();
    try {
      assert.ok(Array.isArray(before.volumePresets));
      const moves = [{ to: 0, overMs: 3000 }, { to: 55, overMs: 10_000 }];
      const told = person.waitForState((patch) => patch.volumePresets !== undefined);
      person.write('volumePresets', moves);
      assert.deepEqual((await told).volumePresets, moves);

      for (const bad of [[{ to: 101, overMs: 0 }], [{ to: 10, overMs: 61_000 }], Array(9).fill({ to: 1, overMs: 1 }), 'loud']) {
        person.write('volumePresets', bad);
        assert.equal(await person.waitForRejected('volumePresets'), RejectReason.INVALID_VALUE);
      }
    } finally {
      person.write('volumePresets', before.volumePresets);
      await new Promise((resolve) => setTimeout(resolve, 100));
      person.disconnect();
    }
  });

  test('the buses a countdown goes to are an admin\'s choice of the ones offered, at least one, and every screen is told', async () => {
    const person = await admin('buses-admin');
    const viewer = new SocketTestHelper();
    const before = (await person.read()).countdownBuses ?? [];
    const chosen = (list: typeof before): number[] => list.filter((entry) => entry.on).map((entry) => entry.bus);
    try {
      await viewer.open('buses-viewer');
      assert.deepEqual(before.map((entry) => entry.bus), [1, 2, 3, 4, 5, 6, 7, 8]);
      assert.equal(before.find((entry) => entry.bus === 6)?.label, 'Drums Mixer');

      viewer.invoke('setCountdownBuses', { buses: [8] });
      assert.equal(await viewer.waitForRejected('setCountdownBuses'), RejectReason.NOT_ADMIN);

      const told = viewer.waitForState((patch) => patch.countdownBuses !== undefined);
      person.invoke('setCountdownBuses', { buses: [8, 3] });
      assert.deepEqual(chosen((await told).countdownBuses!), [3, 8]);

      for (const bad of [[], [9], [6, 6], ['8'], 8, undefined]) {
        person.invoke('setCountdownBuses', { buses: bad });
        assert.equal(await person.waitForRejected('setCountdownBuses'), RejectReason.INVALID_VALUE);
      }
      assert.deepEqual(chosen((await person.read()).countdownBuses ?? []), [3, 8]);
    } finally {
      person.invoke('setCountdownBuses', { buses: chosen(before) });
      await new Promise((resolve) => setTimeout(resolve, 100));
      person.disconnect();
      viewer.disconnect();
    }
  });

  test('a device that says hello is listed by its name as connected, and as not connected once it leaves', async () => {
    const watcher = new SocketTestHelper();
    const visitor = new SocketTestHelper();
    try {
      await watcher.open('devices-watcher');
      const listed = watcher.waitForState((patch) => patch.devices?.some((device) => device.name === 'devices-visitor' && device.connected) === true);
      await visitor.open('devices-visitor');
      const visiting = (await listed).devices!.find((device) => device.name === 'devices-visitor')!;
      assert.match(visiting.address, /127\.0\.0\.1|::1/);
      const gone = watcher.waitForState((patch) => patch.devices?.some((device) => device.name === 'devices-visitor' && !device.connected) === true);
      visitor.disconnect();
      await gone;
    } finally {
      visitor.disconnect();
      watcher.disconnect();
    }
  });

  // Note(yoochan.kim): muted before the first move, since a move now starts a paused deck.
  test('moving the volume starts a paused deck at 0 and slides to the level, every screen following, and a non-admin cannot', async () => {
    const person = await admin('move-admin');
    const viewer = new SocketTestHelper();
    const before = await person.read();
    try {
      await viewer.open('move-viewer');
      assert.notEqual(before.playback, PlaybackState.PLAYING, 'the deck must be paused for this test');
      const muted = person.waitForState((patch) => patch.mute !== undefined);
      person.write('mute', MuteState.MUTED);
      assert.equal((await muted).mute, MuteState.MUTED);
      viewer.invoke('moveVolume', { move: { to: 10, overMs: 100 } });
      assert.equal(await viewer.waitForRejected('moveVolume'), RejectReason.NOT_ADMIN);
      person.invoke('moveVolume', { move: { to: 101, overMs: 100 } });
      assert.equal(await person.waitForRejected('moveVolume'), RejectReason.INVALID_VALUE);

      if (before.volume === 0) {
        const raised = viewer.waitForState((patch) => patch.volume === 10);
        person.write('volume', 10);
        await raised;
      }
      const zero = viewer.waitForState((patch) => patch.volume === 0, 3000);
      person.invoke('moveVolume', { move: { to: 0, overMs: 100 } });
      await zero;
      assert.equal((await person.read()).playback, PlaybackState.PAUSED, 'a move to 0 only sets a paused deck\'s level');

      const target = 30;
      const started: number[] = [];
      const playing = viewer.waitForState((patch) => patch.playback === PlaybackState.PLAYING, 3000);
      const risen = viewer.waitForState((patch) => {
        if (patch.volume !== undefined) started.push(patch.volume);
        return patch.volume === target;
      }, 3000);
      person.invoke('moveVolume', { move: { to: target, overMs: 400 } });
      await Promise.all([playing, risen]);
      assert.ok(started.length >= 3 && started[0]! < 10, `a paused deck rose from 0: ${started}`);
      assert.equal((await person.read()).audioLock, false, 'no fade is left holding the deck');

      const next = 20;
      const seen: number[] = [];
      const landed = viewer.waitForState((patch) => {
        if (patch.volume !== undefined) seen.push(patch.volume);
        return patch.volume === next;
      }, 3000);
      person.invoke('moveVolume', { move: { to: next, overMs: 400 } });
      await landed;
      assert.ok(seen.length >= 2, `a deck playing slid rather than jumped: ${seen}`);
      const after = await person.read();
      assert.equal(after.volume, next);
      assert.equal(after.playback, PlaybackState.PLAYING);
    } finally {
      const paused = person.waitForState((patch) => patch.playback === PlaybackState.PAUSED, 8000);
      person.write('playback', PlaybackState.PAUSED);
      await paused.catch(() => {});
      person.write('volume', before.volume);
      person.write('mute', before.mute ?? MuteState.UNMUTED);
      await new Promise((resolve) => setTimeout(resolve, 100));
      person.disconnect();
      viewer.disconnect();
    }
  });

  // Note(yoochan.kim): play pressed while a paused deck slid to 0 once ran its fade in against the move's steps.
  test('a move holds the device until it lands, as a fade does: everything asked of the deck meanwhile is refused as busy', async () => {
    const person = await admin('busy-admin');
    const before = await person.read();
    try {
      assert.notEqual(before.playback, PlaybackState.PLAYING, 'the deck must be paused for this test');
      if (before.mute !== MuteState.MUTED) {
        const muted = person.waitForState((patch) => patch.mute === MuteState.MUTED);
        person.write('mute', MuteState.MUTED);
        await muted;
      }
      if (before.volume === 0) {
        const raised = person.waitForState((patch) => patch.volume === 10);
        person.write('volume', 10);
        await raised;
      }
      const gated = person.waitForState((patch) => patch.adminLock === true);
      person.write('adminLock', true);
      await gated;

      const busy = person.waitForState((patch) => patch.audioLock === true);
      person.invoke('moveVolume', { move: { to: 0, overMs: 1500 } });
      await busy;
      const free = person.waitForState((patch) => patch.audioLock === false, 4000);
      person.write('playback', PlaybackState.PLAYING);
      assert.equal(await person.waitForRejected('playback'), RejectReason.DEVICE_BUSY);
      person.write('volume', 30);
      assert.equal(await person.waitForRejected('volume'), RejectReason.DEVICE_BUSY);
      person.write('mute', MuteState.UNMUTED);
      assert.equal(await person.waitForRejected('mute'), RejectReason.DEVICE_BUSY);
      person.invoke('moveVolume', { move: { to: 30, overMs: 100 } });
      assert.equal(await person.waitForRejected('moveVolume'), RejectReason.DEVICE_BUSY);
      person.invoke('matchTrackLevel', { track: SCRATCH_TRACK_ID, meter: { kind: 'output' }, targetDb: -30, span: { kind: 'whole' } });
      assert.equal(await person.waitForRejected('matchTrackLevel'), RejectReason.DEVICE_BUSY);

      await free;
      const after = await person.read();
      assert.equal(after.volume, 0, 'the move landed, nothing having cut in');
      assert.equal(after.playback, PlaybackState.PAUSED);
      assert.equal(after.mute, MuteState.MUTED);
    } finally {
      const opened = person.waitForState((patch) => patch.adminLock === false, 3000);
      person.write('adminLock', false);
      await opened.catch(() => {});
      person.write('volume', before.volume);
      person.write('mute', before.mute ?? MuteState.UNMUTED);
      await new Promise((resolve) => setTimeout(resolve, 100));
      person.disconnect();
    }
  });
});
