import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { SocketTestHelper, ensureServer, stopServer, TEST_ADMIN_PASSWORD } from './test-helpers.ts';
import { PlaybackState, RejectReason } from '../../server/protocol.ts';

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

// Note(yoochan.kim): the deck stays paused throughout, so a volume moving changes nothing anyone hears.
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

  test('moving the volume slides it to the level, every screen following, and a non-admin cannot', async () => {
    const person = await admin('move-admin');
    const viewer = new SocketTestHelper();
    const before = await person.read();
    try {
      await viewer.open('move-viewer');
      assert.notEqual(before.playback, PlaybackState.PLAYING, 'the deck must be paused for this test');
      viewer.invoke('moveVolume', { move: { to: 10, overMs: 100 } });
      assert.equal(await viewer.waitForRejected('moveVolume'), RejectReason.NOT_ADMIN);
      person.invoke('moveVolume', { move: { to: 101, overMs: 100 } });
      assert.equal(await person.waitForRejected('moveVolume'), RejectReason.INVALID_VALUE);

      const target = before.volume === 20 ? 30 : 20;
      const seen: number[] = [];
      const landed = viewer.waitForState((patch) => {
        if (patch.volume !== undefined) seen.push(patch.volume);
        return patch.volume === target;
      }, 3000);
      person.invoke('moveVolume', { move: { to: target, overMs: 400 } });
      await landed;
      assert.ok(seen.length >= 2, `it slid rather than jumped: ${seen}`);
      assert.equal((await person.read()).volume, target);
    } finally {
      person.write('volume', before.volume);
      await new Promise((resolve) => setTimeout(resolve, 100));
      person.disconnect();
      viewer.disconnect();
    }
  });
});
