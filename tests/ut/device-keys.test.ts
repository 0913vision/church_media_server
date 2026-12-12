import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { generateKeyPairSync, sign } from 'node:crypto';
import type { KeyObject } from 'node:crypto';
import { SocketTestHelper, ensureServer, stopServer, TEST_ADMIN_PASSWORD } from './test-helpers.ts';
import { RejectReason } from '../../server/protocol.ts';
import type { KnownDevice, StatePatch } from '../../server/protocol.ts';

before(() => ensureServer());
after(() => stopServer());

/** A device's key pair as an Android Keystore would hold it: EC P-256, the public half as SPKI DER, base64. */
function deviceKeys(): { publicKey: string; privateKey: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), privateKey };
}

const signed = (privateKey: KeyObject, challenge: string): string =>
  sign('sha256', Buffer.from(challenge, 'base64'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');

async function admin(name: string): Promise<SocketTestHelper> {
  const helper = new SocketTestHelper();
  await helper.open(name);
  const authed = helper.waitForState((patch) => patch.isAdmin !== undefined);
  helper.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
  await authed;
  return helper;
}

/** Says hello with its key and proves it, as the app will. */
async function proven(name: string, keys: { publicKey: string; privateKey: KeyObject }, watcher: SocketTestHelper): Promise<{ device: SocketTestHelper; listed: KnownDevice }> {
  const device = new SocketTestHelper();
  const listedP = watcher.waitForState((patch) => patch.devices?.some((d) => d.name === name && d.hasKey && d.connected) === true);
  const { ready } = await device.open(name, keys.publicKey);
  device.invoke('proveDevice', { signature: signed(keys.privateKey, ready.challenge) });
  const listed = (await listedP).devices!.find((d) => d.name === name && d.hasKey)!;
  return { device, listed };
}

describe('A device known by its key', () => {
  test('proves its key, is listed by it, and an admin\'s grant makes it admin now and on every later connection', async () => {
    const person = await admin('keys-admin');
    const keys = deviceKeys();
    let device: SocketTestHelper | undefined;
    try {
      const first = await proven('keyed-tablet', keys, person);
      device = first.device;
      assert.match(first.listed.id, /^key:[0-9a-f]{16}$/);
      assert.equal(first.listed.admin, false);
      assert.equal((await device.read()).isAdmin, false, 'no admin until granted');

      const nowAdmin = device.waitForState((patch) => patch.isAdmin === true);
      person.invoke('grantDeviceAdmin', { id: first.listed.id });
      await nowAdmin;
      device.disconnect();

      const again = new SocketTestHelper();
      device = again;
      const { ready } = await again.open('keyed-tablet', keys.publicKey);
      const admitted = again.waitForState((patch: StatePatch) => patch.isAdmin === true);
      again.invoke('proveDevice', { signature: signed(keys.privateKey, ready.challenge) });
      await admitted;

      const dropped = again.waitForState((patch) => patch.isAdmin === false);
      person.invoke('revokeDeviceAdmin', { id: first.listed.id });
      await dropped;
    } finally {
      device?.disconnect();
      person.disconnect();
    }
  });

  test('a signature by another key, a challenge used twice, or no key at all proves nothing', async () => {
    const keys = deviceKeys();
    const other = deviceKeys();
    const device = new SocketTestHelper();
    const keyless = new SocketTestHelper();
    try {
      const { ready } = await device.open('keyed-phone', keys.publicKey);
      device.invoke('proveDevice', { signature: signed(other.privateKey, ready.challenge) });
      assert.equal(await device.waitForRejected('proveDevice'), RejectReason.INVALID_VALUE, 'another key');
      device.invoke('proveDevice', { signature: signed(keys.privateKey, ready.challenge) });
      await new Promise((resolve) => setTimeout(resolve, 100));
      device.invoke('proveDevice', { signature: signed(keys.privateKey, ready.challenge) });
      assert.equal(await device.waitForRejected('proveDevice'), RejectReason.INVALID_VALUE, 'the same challenge twice');

      const { ready: plain } = await keyless.open('keyless-phone');
      keyless.invoke('proveDevice', { signature: signed(keys.privateKey, plain.challenge) });
      assert.equal(await keyless.waitForRejected('proveDevice'), RejectReason.INVALID_VALUE, 'no key given at hello');
    } finally {
      device.disconnect();
      keyless.disconnect();
    }
  });

  test('a key not proved is listed by its name, which cannot be granted; a proved one stays its key', async () => {
    const person = await admin('keys-admin-3');
    const refused = new SocketTestHelper();
    const silent = new SocketTestHelper();
    const opened: SocketTestHelper[] = [];
    try {
      const byName = (name: string) => person.waitForState((patch) => patch.devices?.some((d) => d.id === `name:${name}` && d.connected) === true, 15000);

      const refusedListed = byName('bad-signature-phone');
      const { ready } = await refused.open('bad-signature-phone', deviceKeys().publicKey);
      refused.invoke('proveDevice', { signature: signed(deviceKeys().privateKey, ready.challenge) });
      const listed = (await refusedListed).devices!.find((d) => d.id === 'name:bad-signature-phone')!;
      assert.equal(listed.hasKey, false, 'a refused signature: listed by its name at once');
      person.invoke('grantDeviceAdmin', { id: listed.id });
      assert.equal(await person.waitForRejected('grantDeviceAdmin'), RejectReason.INVALID_VALUE, 'and a name cannot be granted');

      const silentListed = byName('no-proof-phone');
      await silent.open('no-proof-phone', deviceKeys().publicKey);
      await silentListed;

      const { device, listed: proved } = await proven('proved-phone', deviceKeys(), person);
      opened.push(device);
      device.invoke('proveDevice', { signature: 'not-a-signature' });
      assert.equal(await device.waitForRejected('proveDevice'), RejectReason.INVALID_VALUE);
      const devices = (await person.read()).devices!;
      assert.equal(devices.find((d) => d.id === proved.id)?.connected, true, 'a failed second proof leaves it its key');
      assert.equal(devices.some((d) => d.id === 'name:proved-phone'), false, 'and lists no name for it');
    } finally {
      for (const helper of [refused, silent, ...opened, person]) helper.disconnect();
    }
  });

  test('a device is forgotten only by an admin and only once it has left, and every screen is told', async () => {
    const person = await admin('keys-admin-4');
    const watcher = new SocketTestHelper();
    const keys = deviceKeys();
    let device: SocketTestHelper | undefined;
    try {
      await watcher.open('forget-watcher');
      const first = await proven('forgotten-phone', keys, person);
      device = first.device;
      watcher.invoke('forgetDevice', { id: first.listed.id });
      assert.equal(await watcher.waitForRejected('forgetDevice'), RejectReason.NOT_ADMIN);
      person.invoke('forgetDevice', { id: first.listed.id });
      assert.equal(await person.waitForRejected('forgetDevice'), RejectReason.DEVICE_CONNECTED);

      const left = person.waitForState((patch) => patch.devices?.some((d) => d.id === first.listed.id && !d.connected) === true);
      device.disconnect();
      await left;
      const gone = watcher.waitForState((patch) => patch.devices !== undefined && !patch.devices.some((d) => d.id === first.listed.id));
      person.invoke('forgetDevice', { id: first.listed.id });
      await gone;
      person.invoke('forgetDevice', { id: first.listed.id });
      assert.equal(await person.waitForRejected('forgetDevice'), RejectReason.INVALID_VALUE, 'no longer listed');
    } finally {
      device?.disconnect();
      watcher.disconnect();
      person.disconnect();
    }
  });

  test('a device known by name cannot be granted admin, and only an admin grants', async () => {
    const person = await admin('keys-admin-2');
    const viewer = new SocketTestHelper();
    try {
      await viewer.open('name-only-phone');
      viewer.invoke('grantDeviceAdmin', { id: 'name:name-only-phone' });
      assert.equal(await viewer.waitForRejected('grantDeviceAdmin'), RejectReason.NOT_ADMIN);
      person.invoke('grantDeviceAdmin', { id: 'name:name-only-phone' });
      assert.equal(await person.waitForRejected('grantDeviceAdmin'), RejectReason.INVALID_VALUE);
      person.invoke('grantDeviceAdmin', { id: 'key:0000000000000000' });
      assert.equal(await person.waitForRejected('grantDeviceAdmin'), RejectReason.INVALID_VALUE);
    } finally {
      viewer.disconnect();
      person.disconnect();
    }
  });
});
