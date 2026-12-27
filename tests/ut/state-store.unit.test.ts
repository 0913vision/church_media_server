import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DeskUser, MuteState } from '../../server/protocol.ts';
import type { DeskNote } from '../../server/protocol.ts';
import { formatInstant } from '../../server/utils/instant.ts';

// Note(yoochan.kim): the logger and the device config read env as they load, so it is set before the store comes in.
process.env.LOG_LEVEL ??= 'error';
process.env.MPV_LIBRARY_PATH ??= '/opt/homebrew/lib/libmpv.dylib';
process.env.CONSOLE_MODE ??= 'MOCK';
process.env.X32_REMOTE_ADDRESS ??= '127.0.0.1';
process.env.X32_REMOTE_PORT ??= '10023';
const { default: FileStateStore } = await import('../../server/state/FileStateStore.ts');

const SETTINGS = { fadeInMs: 2000, fadeOutMs: 2500, volumePresets: [{ to: 0, overMs: 3000 }], countdownBuses: [6, 8], devices: [], contacts: null };

const at = formatInstant(new Date());
const NOTE: DeskNote = { id: 'n1', at, by: DeskUser.COUNTDOWN, moved: [{ strip: 'Aux 5', setting: 'Mute', at }] };
const PREFERENCES = { serverVolume: 47, muted: MuteState.UNMUTED, currentSong: 'prayer' };

function scratchFile(contents?: unknown): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cms-state-')), 'state.json');
  if (contents !== undefined) fs.writeFileSync(file, JSON.stringify(contents));
  return file;
}

describe('Desk notes in the state file', () => {
  test('a note written down is read back after a restart', () => {
    const file = scratchFile();
    new FileStateStore(file).save({ ...PREFERENCES, clockOffsetSec: -8.363, deskJournal: [], deskNotes: [NOTE], ...SETTINGS });
    assert.deepEqual(new FileStateStore(file).load()?.deskNotes, [NOTE]);
  });

  test('a file from before notes existed has none', () => {
    const loaded = new FileStateStore(scratchFile({ ...PREFERENCES, clockOffsetSec: 0, deskJournal: [] })).load();
    assert.deepEqual(loaded?.deskNotes, []);
  });

  test('a damaged list is dropped without costing the rest of the file', () => {
    const broken = [{ ...NOTE, by: 'someone' }];
    const loaded = new FileStateStore(scratchFile({ ...PREFERENCES, clockOffsetSec: 1.5, deskJournal: [], deskNotes: broken })).load();
    assert.deepEqual(loaded?.deskNotes, []);
    assert.equal(loaded?.serverVolume, 47);
    assert.equal(loaded?.clockOffsetSec, 1.5);
  });
});

describe('Fade lengths and volume presets in the state file', () => {
  test('what an admin set is read back after a restart', () => {
    const file = scratchFile();
    const set = { fadeInMs: 6000, fadeOutMs: 4000, volumePresets: [{ to: 30, overMs: 5000 }], countdownBuses: [3, 8] };
    new FileStateStore(file).save({ ...PREFERENCES, clockOffsetSec: 0, deskJournal: [], deskNotes: [], devices: [], contacts: null, ...set });
    const loaded = new FileStateStore(file).load();
    assert.deepEqual({
      fadeInMs: loaded?.fadeInMs, fadeOutMs: loaded?.fadeOutMs, volumePresets: loaded?.volumePresets, countdownBuses: loaded?.countdownBuses,
    }, set);
  });

  test('a file from before them has the room\'s fades and the user\'s own presets', () => {
    const loaded = new FileStateStore(scratchFile({ ...PREFERENCES, clockOffsetSec: 0, deskJournal: [] })).load();
    assert.equal(loaded?.fadeInMs, 2000);
    assert.equal(loaded?.fadeOutMs, 2500);
    assert.deepEqual(loaded?.volumePresets, [{ to: 0, overMs: 3000 }, { to: 40, overMs: 2000 }, { to: 70, overMs: 1000 }]);
    assert.deepEqual(loaded?.countdownBuses, [6, 8]);
  });

  test('a fade out of range or presets that are not moves are replaced, the rest of the file kept', () => {
    const loaded = new FileStateStore(scratchFile({
      ...PREFERENCES, clockOffsetSec: 2, deskJournal: [], fadeInMs: 99_000, fadeOutMs: 3000, volumePresets: [{ to: 120, overMs: 1 }],
      countdownBuses: [],
    })).load();
    assert.equal(loaded?.fadeInMs, 2000);
    assert.equal(loaded?.fadeOutMs, 3000);
    assert.equal(loaded?.volumePresets.length, 3);
    assert.deepEqual(loaded?.countdownBuses, [6, 8]);
    assert.equal(loaded?.clockOffsetSec, 2);
  });
});

describe('Devices in the state file', () => {
  test('the list is read back after a restart; a damaged one starts afresh', () => {
    const file = scratchFile();
    const device = { id: 'key:0123456789abcdef', name: 'Pro14', address: '192.168.0.128', firstSeen: at, lastSeen: at, hasKey: true, admin: true, showsChat: true };
    new FileStateStore(file).save({ ...PREFERENCES, clockOffsetSec: 0, deskJournal: [], deskNotes: [], ...SETTINGS, devices: [device] });
    assert.deepEqual(new FileStateStore(file).load()?.devices, [device]);
    const { showsChat: _, ...older } = device;
    const before = new FileStateStore(scratchFile({ ...PREFERENCES, clockOffsetSec: 0, deskJournal: [], devices: [older] })).load();
    assert.deepEqual(before?.devices, [{ ...older, showsChat: false }], 'one from before the chat keeps its grant');
    const damaged = new FileStateStore(scratchFile({ ...PREFERENCES, clockOffsetSec: 0, deskJournal: [], devices: [{ name: 3 }] })).load();
    assert.deepEqual(damaged?.devices, []);
    assert.equal(damaged?.serverVolume, 47);
  });
});
