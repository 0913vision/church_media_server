import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MuteState } from '../../server/protocol.ts';
import type { ContactOnDuty, ContactSetup } from '../../server/protocol.ts';

// Note(yoochan.kim): the logger and the device config read env as they load, so it is set before these come in.
process.env.LOG_LEVEL ??= 'error';
process.env.MPV_LIBRARY_PATH ??= '/opt/homebrew/lib/libmpv.dylib';
process.env.CONSOLE_MODE ??= 'MOCK';
process.env.X32_REMOTE_ADDRESS ??= '127.0.0.1';
process.env.X32_REMOTE_PORT ??= '10023';
const { default: Contacts } = await import('../../server/contacts/Contacts.ts');
const { asContactSetup } = await import('../../server/contacts/contactSetup.ts');
const { firstContacts } = await import('../../server/constants/contactConfig.ts');
const { default: FileStateStore } = await import('../../server/state/FileStateStore.ts');
type Values = ConstructorParameters<typeof Contacts>[0];

const LEAD = { name: '총괄님', phone: '010-0000-0000' };

/** The user's three services, each with somebody to call. */
function setup(): ContactSetup {
  const first = firstContacts(LEAD);
  return { ...first, services: first.services.map((service) => ({ ...service, person: { kind: 'known', name: `${service.role}님`, phone: '010-1111-1111' } })) };
}

// Note(yoochan.kim): 2026-12-28 is a Monday.
const day = { mon: 28, wed: 30 };
const on = (date: number, clock: string): Date => {
  const [hour, minute, second = 0] = clock.split(':').map(Number);
  return new Date(2026, 11, date, hour, minute, second);
};

function rig(values: Values = { setup: setup(), picked: null }, start = on(day.mon, '12:00')) {
  let now = start;
  const kept: Values[] = [];
  const told: ContactOnDuty[] = [];
  const contacts = new Contacts(values, () => now, (next) => kept.push(next), (contact) => told.push(contact));
  return { contacts, kept, told, at: (next: Date) => { now = next; return contacts.onDuty(); } };
}

describe('Who is on duty', () => {
  test('each service\'s own contact from its first second to its last, the lead outside them', () => {
    const { at } = rig();
    const cases: [number, string, string][] = [
      [28, '19:30', 'lead'],
      [30, '18:59:59', 'lead'], [30, '19:00', 'wed'], [30, '21:29:59', 'wed'], [30, '21:30', 'lead'],
      [32, '19:29:59', 'lead'], [32, '19:30', 'fri'], [32, '23:29:59', 'fri'], [32, '23:30', 'lead'],
      [34, '09:59:59', 'lead'], [34, '10:00', 'sun'], [34, '13:29:59', 'sun'], [34, '13:30', 'lead'],
    ];
    for (const [date, clock, id] of cases) assert.equal(at(on(date, clock)).id, id, `${date}일 ${clock}`);
    assert.deepEqual(at(on(30, '20:00')), { id: 'wed', role: '수요예배', name: '수요예배님', phone: '010-1111-1111', chosen: { kind: 'hours' } });
    assert.deepEqual(at(on(30, '22:00')), { id: 'lead', role: '총괄', ...LEAD, chosen: { kind: 'hours' } });
  });

  test('a service nobody has been given for leaves the lead on duty, and cannot be chosen', () => {
    const { contacts, at, kept } = rig({ setup: firstContacts(LEAD), picked: null });
    assert.equal(at(on(day.wed, '20:00')).id, 'lead');
    assert.equal(contacts.choose('wed'), false);
    assert.equal(contacts.choose('nobody'), false);
    assert.deepEqual(kept, []);
  });

  test('hours past midnight run into the next day, Sunday\'s into Monday', () => {
    const late = setup();
    late.services = [{ ...late.services[0]!, hours: [{ weekday: 'sun', from: '22:00', until: '01:00' }] }];
    const { at } = rig({ setup: late, picked: null });
    assert.equal(at(on(27, '23:00')).id, 'wed');
    assert.equal(at(on(28, '00:59')).id, 'wed');
    assert.equal(at(on(28, '01:00')).id, 'lead');
  });

  test('one chosen by hand is on until the hours next change, then the hours again', () => {
    const { contacts, at, told } = rig();
    assert.equal(contacts.choose('fri'), true);
    assert.deepEqual(told.at(-1)!.chosen, { kind: 'hand', until: '2026-12-30T19:00:00.000' });
    assert.equal(at(on(day.wed, '18:59')).id, 'fri');
    assert.equal(at(on(day.wed, '19:00')).id, 'wed', 'the service\'s own contact comes on');

    contacts.choose('lead');
    assert.deepEqual(contacts.onDuty().chosen, { kind: 'hand', until: '2026-12-30T21:30:00.000' });
    contacts.choose('wed');
    assert.deepEqual(contacts.onDuty().chosen, { kind: 'hours' }, 'choosing whoever the hours give is the hours again');
  });

  test('with no hours at all, a choice lasts a week', () => {
    const none = setup();
    none.services = none.services.map((service) => ({ ...service, hours: [] }));
    const { contacts } = rig({ setup: none, picked: null });
    contacts.choose('sun');
    assert.deepEqual(contacts.onDuty().chosen, { kind: 'hand', until: '2027-01-04T12:00:00.000' });
  });

  test('hours changed under a choice by hand: it stands until the new hours next change', () => {
    const { contacts } = rig();
    contacts.choose('sun');
    const next = setup();
    next.services[0]!.hours = [{ weekday: 'mon', from: '15:00', until: '16:00' }];
    contacts.save(next);
    assert.equal(contacts.onDuty().id, 'sun');
    assert.deepEqual(contacts.onDuty().chosen, { kind: 'hand', until: '2026-12-28T15:00:00.000' });
  });

  test('taking off the one chosen by hand gives the duty back to the hours', () => {
    const { contacts, told } = rig();
    contacts.choose('sun');
    const next = setup();
    contacts.save({ ...next, services: next.services.filter((service) => service.id !== 'sun') });
    assert.equal(told.at(-1)!.id, 'lead');
  });

  test('screens are told as the hours turn, once', async () => {
    const { contacts, told, at } = rig(undefined, on(day.wed, '18:59:59'));
    contacts.start();
    at(on(day.wed, '19:00'));
    await new Promise((resolve) => setTimeout(resolve, 2300));
    contacts.dispose();
    assert.deepEqual(told.map((contact) => contact.id), ['wed']);
  });
});

describe('What may be set', () => {
  const change = (edit: (setup: ContactSetup) => void): ContactSetup | null => {
    const next = setup();
    edit(next);
    return asContactSetup(next);
  };

  test('the first setup and one touching another are fine, spaces around a name dropped', () => {
    assert.deepEqual(asContactSetup(setup()), setup());
    assert.ok(change((s) => { s.services[1]!.hours = [{ weekday: 'wed', from: '21:30', until: '23:00' }]; }));
    assert.equal(change((s) => { s.lead.name = ' 김 '; })?.lead.name, '김');
  });

  test('refused: no lead, a number that is none, one role or id twice, 총괄 again, bad hours', () => {
    const bad: ((setup: ContactSetup) => void)[] = [
      (s) => { delete (s as Partial<ContactSetup>).lead; },
      (s) => { s.lead.name = ' '; },
      (s) => { s.lead.phone = '전화'; },
      (s) => { s.lead.phone = '- -'; },
      (s) => { s.services[0]!.person = { kind: 'known', name: '김', phone: '' }; },
      (s) => { s.services[0]!.role = '금요예배'; },
      (s) => { s.services[0]!.role = '총괄'; },
      (s) => { s.services[0]!.id = 'fri'; },
      (s) => { s.services[0]!.id = 'lead'; },
      (s) => { s.services[0]!.hours = [{ weekday: 'someday', from: '19:00', until: '20:00' }]; },
      (s) => { s.services[0]!.hours = [{ weekday: 'wed', from: '19:00', until: '19:00' }]; },
      (s) => { s.services[0]!.hours = [{ weekday: 'wed', from: '25:00', until: '19:00' }]; },
    ];
    for (const [i, edit] of bad.entries()) assert.equal(change(edit), null, `case ${i}`);
    for (const value of [null, undefined, [], 'x', {}]) assert.equal(asContactSetup(value), null);
  });

  test('refused: two on duty at one time, past midnight and over the week\'s end included', () => {
    assert.equal(change((s) => { s.services[1]!.hours = [{ weekday: 'wed', from: '21:29', until: '22:00' }]; }), null);
    assert.equal(change((s) => {
      s.services[0]!.hours = [{ weekday: 'thu', from: '00:00', until: '02:00' }];
      s.services[1]!.hours = [{ weekday: 'wed', from: '23:00', until: '01:00' }];
    }), null);
    assert.equal(change((s) => {
      s.services[0]!.hours = [{ weekday: 'mon', from: '00:00', until: '02:00' }];
      s.services[2]!.hours = [{ weekday: 'sun', from: '23:00', until: '01:00' }];
    }), null);
  });
});

describe('Contacts in the state file', () => {
  const PREFERENCES = { serverVolume: 47, muted: MuteState.UNMUTED, currentSong: 'prayer', clockOffsetSec: 0, deskJournal: [], deskNotes: [] };
  const SETTINGS = { fadeInMs: 2000, fadeOutMs: 2500, volumePresets: [], countdownBuses: [8], devices: [] };
  const file = (contents?: unknown): string => {
    const at = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cms-contacts-')), 'state.json');
    if (contents !== undefined) fs.writeFileSync(at, JSON.stringify(contents));
    return at;
  };

  test('read back after a restart, the one chosen by hand included', () => {
    const at = file();
    const contacts = { setup: setup(), picked: { id: 'fri', until: '2026-12-30T19:00:00.000' } };
    new FileStateStore(at).save({ ...PREFERENCES, ...SETTINGS, contacts });
    assert.deepEqual(new FileStateStore(at).load()?.contacts, contacts);
  });

  test('none in an older file; damaged ones dropped without costing the rest', () => {
    assert.equal(new FileStateStore(file(PREFERENCES)).load()?.contacts, null);
    const loaded = new FileStateStore(file({ ...PREFERENCES, contacts: { setup: { lead: 1 } } })).load();
    assert.equal(loaded?.contacts, null);
    assert.equal(loaded?.serverVolume, 47);
  });
});
