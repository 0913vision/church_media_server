import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import DeviceBook from '../../server/clients/DeviceBook.ts';
import type { SeenDevice } from '../../server/clients/DeviceBook.ts';

function book(kept: SeenDevice[] = []) {
  const clock = { at: new Date('2026-12-11T21:00:00.000') };
  const saved: (readonly SeenDevice[])[] = [];
  let told = 0;
  const devices = new DeviceBook(kept, () => clock.at, (list) => saved.push(list), () => { told += 1; });
  const later = (ms: number): void => { clock.at = new Date(clock.at.getTime() + ms); };
  return { devices, saved, later, told: () => told };
}

const named = (name: string) => ({ id: `name:${name}`, name, hasKey: false, showsChat: false });
const keyed = (id: string, name: string) => ({ id: `key:${id}`, name, hasKey: true, showsChat: true });

describe('Every device that has connected', () => {
  test('one entry per device, connected while any of its sockets is open, most recent first', () => {
    const { devices, later, told } = book();
    devices.arrived(keyed('aa', 'Pro14'), '::ffff:192.168.0.128', 's1');
    later(1000);
    devices.arrived(named('관리자 웹'), '::ffff:127.0.0.1', 's2');
    later(1000);
    devices.arrived(keyed('aa', 'Pro14'), '::ffff:192.168.0.130', 's3');

    const list = devices.list();
    assert.deepEqual(list.map((device) => [device.id, device.address, device.connected]),
      [['key:aa', '192.168.0.130', true], ['name:관리자 웹', '127.0.0.1', true]]);
    assert.equal(list[0]!.firstSeen, '2026-12-11T21:00:00.000', 'first seen stays the first');

    devices.left('s1');
    assert.equal(devices.list()[0]!.connected, true, 'still open on its other socket');
    later(1000);
    devices.left('s3');
    assert.equal(devices.list().find((device) => device.id === 'key:aa')!.connected, false);
    assert.equal(devices.list()[0]!.lastSeen, '2026-12-11T21:00:03.000', 'leaving counts as last seen');
    assert.ok(told() >= 5, 'every screen told of each change');
  });

  test('a renamed device with a key stays one entry, and two named alike stay two', () => {
    const { devices } = book();
    devices.arrived(keyed('aa', '효진의 S22'), '192.168.0.140', 's1');
    devices.arrived(keyed('aa', '효진 폰'), '192.168.0.140', 's2');
    devices.arrived(keyed('bb', '효진 폰'), '192.168.0.141', 's3');
    assert.deepEqual(devices.list().map((device) => [device.id, device.name]).sort(), [['key:aa', '효진 폰'], ['key:bb', '효진 폰']]);
  });

  test('a connection listed by its name moves to its key once proved, leaving the name row not connected', () => {
    const { devices } = book();
    devices.byName('효진 폰', '192.168.0.140', 's1');
    devices.arrived(keyed('aa', '효진 폰'), '192.168.0.140', 's1');
    const rows = Object.fromEntries(devices.list().map((device) => [device.id, device.connected]));
    assert.deepEqual(rows, { 'key:aa': true, 'name:효진 폰': false });
    devices.left('s1');
    assert.equal(devices.list().some((device) => device.connected), false);
  });

  test('only a device with a key can be granted admin; it is kept, and taken away again', () => {
    const { devices, saved } = book();
    devices.arrived(keyed('aa', 'Pro14'), '192.168.0.128', 's1');
    devices.arrived(named('옛 앱'), '192.168.0.150', 's2');
    assert.equal(devices.grant('name:옛 앱'), false, 'a name is only what a device says');
    assert.equal(devices.grant('key:zz'), false, 'not listed');
    assert.equal(devices.grant('key:aa'), true);
    assert.equal(devices.isAdmin('key:aa'), true);
    assert.equal(saved.at(-1)!.find((device) => device.id === 'key:aa')!.admin, true, 'written down');
    assert.deepEqual(devices.socketsOf('key:aa'), ['s1']);
    devices.arrived(keyed('aa', 'Pro14'), '192.168.0.128', 's9');
    assert.equal(devices.isAdmin('key:aa'), true, 'a new connection keeps the grant');
    assert.equal(devices.revoke('key:aa'), true);
    assert.equal(devices.isAdmin('key:aa'), false);
  });

  test('a device not connected is forgotten with its grant, and listed anew when it comes back', () => {
    const { devices, saved, later } = book();
    devices.arrived(keyed('aa', 'Pro14'), '192.168.0.128', 's1');
    devices.grant('key:aa');
    assert.equal(devices.forget('key:aa'), 'connected', 'never one still on the line');
    assert.equal(devices.forget('key:zz'), 'notListed');
    devices.left('s1');
    assert.equal(devices.forget('key:aa'), 'forgotten');
    assert.deepEqual(devices.list(), []);
    assert.deepEqual(saved.at(-1), [], 'written down');

    later(1000);
    devices.arrived(keyed('aa', 'Pro14'), '192.168.0.128', 's2');
    const back = devices.list()[0]!;
    assert.equal(back.firstSeen, '2026-12-11T21:00:01.000', 'first seen again');
    assert.equal(back.admin, false, 'its grant went with it');
  });

  test('what was kept comes back, not connected, and is written down as it changes', () => {
    const kept: SeenDevice[] = [{
      id: 'key:aa', name: '효진의 S22', address: '192.168.0.140', firstSeen: '2026-12-01T09:00:00.000',
      lastSeen: '2026-12-05T09:15:35.000', hasKey: true, admin: true, showsChat: false,
    }];
    const { devices, saved } = book(kept);
    assert.deepEqual(devices.list(), [{ ...kept[0], connected: false }]);
    devices.arrived(keyed('aa', '효진의 S22'), '192.168.0.141', 's9');
    assert.equal(saved.at(-1)![0]!.firstSeen, '2026-12-01T09:00:00.000');
    assert.equal(saved.at(-1)![0]!.admin, true, 'its grant kept');
  });

  test('at most 100, the oldest going first, never one granted admin', () => {
    const { devices, later } = book();
    devices.arrived(keyed('admin', 'Pro14'), '192.168.0.128', 'a');
    devices.grant('key:admin');
    for (let n = 0; n < 105; n++) {
      later(1000);
      devices.arrived(named(`phone ${n}`), '192.168.0.2', `s${n}`);
    }
    const ids = devices.list().map((device) => device.id);
    assert.equal(ids.length, 100);
    assert.ok(ids.includes('key:admin'), 'the granted device stays');
    assert.ok(!ids.includes('name:phone 0'), 'the oldest went');
  });
});
