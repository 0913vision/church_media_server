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

describe('Every device that has connected', () => {
  test('one entry per name, connected while any of its sockets is open, most recent first', () => {
    const { devices, later, told } = book();
    devices.arrived('Pro14', '::ffff:192.168.0.128', 's1');
    later(1000);
    devices.arrived('관리자 웹', '::ffff:127.0.0.1', 's2');
    later(1000);
    devices.arrived('Pro14', '::ffff:192.168.0.130', 's3');

    const list = devices.list();
    assert.deepEqual(list.map((device) => [device.name, device.address, device.connected]),
      [['Pro14', '192.168.0.130', true], ['관리자 웹', '127.0.0.1', true]]);
    assert.equal(list[0]!.firstSeen, '2026-12-11T21:00:00.000', 'first seen stays the first');

    devices.left('s1');
    assert.equal(devices.list()[0]!.connected, true, 'still open on its other socket');
    later(1000);
    devices.left('s3');
    assert.equal(devices.list().find((device) => device.name === 'Pro14')!.connected, false);
    assert.equal(devices.list()[0]!.lastSeen, '2026-12-11T21:00:03.000', 'leaving counts as last seen');
    assert.ok(told() >= 5, 'every screen told of each change');
  });

  test('what was kept comes back, not connected, and is written down as it changes', () => {
    const kept = [{ name: '효진의 S22', address: '192.168.0.140', firstSeen: '2026-12-01T09:00:00.000', lastSeen: '2026-12-05T09:15:35.000' }];
    const { devices, saved } = book(kept);
    assert.deepEqual(devices.list(), [{ ...kept[0], connected: false }]);
    devices.arrived('효진의 S22', '192.168.0.141', 's9');
    assert.equal(saved.at(-1)![0]!.firstSeen, '2026-12-01T09:00:00.000');
    assert.equal(saved.at(-1)![0]!.address, '192.168.0.141');
  });
});
