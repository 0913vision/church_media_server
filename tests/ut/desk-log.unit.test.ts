import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConsoleDevice } from '../../server/console/ConsoleDevice.ts';
import type { DeskValue } from '../../server/console/desk.ts';
import type { DeskRecordLine, RecordTiming } from '../../server/console/DeskLog.ts';
import type { HoldTiming } from '../../server/console/DeskHolds.ts';
import { DeskUser } from '../../server/protocol.ts';
import { testWatch } from './desk-watch.ts';

// Note(yoochan.kim): console config and logger read required env on load, hence env first and dynamic imports.
process.env.X32_REMOTE_ADDRESS ??= '127.0.0.1';
process.env.X32_REMOTE_PORT ??= '10023';
process.env.LOG_LEVEL ??= 'warn';

const { default: DeskLog } = await import('../../server/console/DeskLog.ts');
const { default: DeskHolds } = await import('../../server/console/DeskHolds.ts');
const { default: MixerConsole } = await import('../../server/console/MixerConsole.ts');
const { default: MockConsole } = await import('../../server/console/MockConsole.ts');
const { auxin, int, off } = await import('../../server/console/desk.ts');
const { faderFromDb } = await import('../../server/console/faderLevel.ts');
const { timestamp } = await import('../../server/utils/logger.ts');
const { actingAs } = await import('../../server/console/deskActor.ts');

const RECORD: RecordTiming = { KEEP_DAYS: 30, FOLD_QUIET_MS: 40, OWN_ECHO_MS: 150 };
const HOLD: HoldTiming = { CONFIRM_ATTEMPTS: 3, CONFIRM_GAP_MS: 5, RESTORE_RETRY_MS: 20 };

const AUX_ON = '/auxin/05/mix/on';
const AUX_FADER = '/auxin/05/mix/fader';
const CH1_ON = '/ch/01/mix/on';
const CH5_ON = '/ch/05/mix/on';

const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const DAY_MS = 24 * 60 * 60 * 1000;
const dayOf = (at: Date): string => timestamp(at).slice(0, 10);

function folder(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cms-desk-log-'));
}

/** Today's lines, as the admin web reads them. */
function lines(dir: string): DeskRecordLine[] {
  const file = path.join(dir, `${dayOf(new Date())}.jsonl`);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as DeskRecordLine);
}

/** The changes only, in a form a failure reads easily. */
function changes(dir: string): string[] {
  return lines(dir).flatMap((line) => {
    if ('answering' in line) return [];
    const from = line.from === undefined ? '?' : JSON.stringify(line.from);
    const extra = [line.restore ? 'restore' : '', line.client ?? '', line.overMs === undefined ? '' : 'drag'].filter(Boolean);
    return [`${line.by} ${line.address} ${from}->${JSON.stringify(line.to)}${extra.length > 0 ? ` (${extra.join(' ')})` : ''}`];
  });
}

/** A desk that answers and pushes only when told, so what is an answer and what is a push is the test's to say. */
class WireDesk implements ConsoleDevice {
  private readonly wire: ((address: string, value: DeskValue, asked: boolean) => void)[] = [];
  private readonly sends: ((address: string, value: DeskValue) => void)[] = [];

  push(address: string, value: DeskValue, asked: boolean): void {
    for (const listener of this.wire) listener(address, value, asked);
  }

  async query(): Promise<DeskValue> { return int(0); }
  async send(address: string, value: DeskValue): Promise<void> {
    for (const listener of this.sends) listener(address, value);
  }
  onWire(listener: (address: string, value: DeskValue, asked: boolean) => void): void { this.wire.push(listener); }
  onSend(listener: (address: string, value: DeskValue) => void): void { this.sends.push(listener); }
  watchMeters(): () => void { return () => {}; }
  async enable(): Promise<void> {}
  async setLevel(): Promise<void> {}
  async initialize(): Promise<void> {}
  read(): [] { return []; }
  onChange(): void {}
}

describe('The desk\'s record', () => {
  test('the server\'s changes say who made them: x32 초기화 by its command and who pressed, a countdown, and its putting back', async () => {
    const dir = folder();
    const desk = new MockConsole();
    new DeskLog(desk, dir, RECORD);
    const holds = new DeskHolds(desk, HOLD, () => {}, [], testWatch());
    const mixer = new MixerConsole(desk, holds);

    // Note(yoochan.kim): as the handler wraps every client's write and command.
    await actingAs({ by: 'initializeConsole', client: '유찬의 S25' }, () => mixer.initialize());
    await mixer.holding(DeskUser.COUNTDOWN, [off(auxin(5))], async () => {});

    const made = changes(dir);
    assert.ok(made.includes(`initializeConsole ${CH1_ON} ?->true (유찬의 S25)`), made.join('\n'));
    assert.ok(made.includes(`initializeConsole ${AUX_ON} ?->true (유찬의 S25)`), made.join('\n'));
    assert.deepEqual(made.filter((line) => line.startsWith('countdown')), [
      `countdown ${AUX_ON} true->false`,
      `countdown ${AUX_ON} false->true (restore)`,
    ]);
    const named = lines(dir).find((line) => line.by === 'countdown');
    assert.ok(named && 'address' in named);
    assert.equal(named.strip, 'Aux 5');
    assert.equal(named.setting, 'Mute');
    assert.equal(named.kind, 'switch');
    holds.dispose();
  });

  test('a hand on the desk is a line, a drag on a fader one line from where it was to where it rested', async () => {
    const dir = folder();
    const desk = new MockConsole();
    new DeskLog(desk, dir, RECORD);
    const mixer = new MixerConsole(desk, new DeskHolds(desk, HOLD, () => {}, [], testWatch()));
    await mixer.enable('aux');

    for (const db of [-20, -15, -10]) {
      desk.set(AUX_FADER, faderFromDb(db));
      await settle(10);
    }
    // Note(yoochan.kim): a switch arriving mid-drag closes the drag first, so the file stays in order.
    desk.set(CH1_ON, 1);
    await settle(RECORD.FOLD_QUIET_MS * 3);

    const made = changes(dir).filter((line) => line.startsWith('desk'));
    assert.deepEqual(made, [`desk ${AUX_FADER} 0->-10 (drag)`, `desk ${CH1_ON} ?->true`]);
    const drag = lines(dir).find((line) => line.by === 'desk');
    assert.ok(drag && 'address' in drag && drag.overMs !== undefined && drag.overMs >= 15, JSON.stringify(drag));
  });

  test('외부입력 dragged on a screen is one line a channel, with who moved it, as a hand\'s drag is', async () => {
    const dir = folder();
    const desk = new MockConsole();
    new DeskLog(desk, dir, RECORD);
    const mixer = new MixerConsole(desk, new DeskHolds(desk, HOLD, () => {}, [], testWatch()));

    for (const db of [-30, -20, -12]) {
      await actingAs({ by: 'setConsoleInputLevel', client: '관리자 웹' }, () => mixer.setLevel('ext', db));
      await settle(10);
    }
    await settle(RECORD.FOLD_QUIET_MS * 3);

    assert.deepEqual(changes(dir), [
      'setConsoleInputLevel /auxin/03/mix/fader ?->-12 (관리자 웹 drag)',
      'setConsoleInputLevel /auxin/04/mix/fader ?->-12 (관리자 웹 drag)',
    ]);

    // Note(yoochan.kim): dragged away and back, it is where it was, and the record says nothing.
    for (const db of [-30, -12]) {
      await actingAs({ by: 'setConsoleInputLevel', client: '관리자 웹' }, () => mixer.setLevel('ext', db));
      await settle(10);
    }
    await settle(RECORD.FOLD_QUIET_MS * 3);
    assert.equal(changes(dir).length, 2);
  });

  test('the old value read back just after the server sent is not a hand; the same value moved later is', async () => {
    const dir = folder();
    const desk = new WireDesk();
    new DeskLog(desk, dir, RECORD);

    desk.push(AUX_ON, int(1), true);
    await desk.send(AUX_ON, int(0));
    desk.push(AUX_ON, int(1), true);
    assert.deepEqual(changes(dir), [`server ${AUX_ON} true->false`]);

    await settle(RECORD.OWN_ECHO_MS + 50);
    desk.push(AUX_ON, int(1), false);
    assert.deepEqual(changes(dir), [`server ${AUX_ON} true->false`, `desk ${AUX_ON} false->true`]);
  });

  test('the first answer about an address is where the desk was, and the first push about one is a change', async () => {
    const dir = folder();
    const desk = new WireDesk();
    new DeskLog(desk, dir, RECORD);

    desk.push(CH1_ON, int(1), true);
    desk.push(CH1_ON, int(1), true);
    desk.push(CH5_ON, int(0), false);
    await desk.send(CH1_ON, int(1));

    assert.deepEqual(changes(dir), [`desk ${CH5_ON} ?->false`]);
  });

  test('the desk falling silent and answering again are lines of their own', async () => {
    const dir = folder();
    const desk = new MockConsole();
    new DeskLog(desk, dir, RECORD);

    desk.power(false);
    desk.power(true);

    assert.deepEqual(lines(dir).map((line) => ('answering' in line ? line.answering : line.by)), [true, false, true]);
  });

  test('a file a day, and a day older than thirty deleted as the record starts', () => {
    const dir = folder();
    const now = Date.now();
    const old = path.join(dir, `${dayOf(new Date(now - 30 * DAY_MS))}.jsonl`);
    const kept = path.join(dir, `${dayOf(new Date(now - 29 * DAY_MS))}.jsonl`);
    const other = path.join(dir, 'notes.txt');
    for (const file of [old, kept, other]) fs.writeFileSync(file, '');

    new DeskLog(new MockConsole(), dir, RECORD);

    assert.equal(fs.existsSync(old), false);
    assert.equal(fs.existsSync(kept), true);
    assert.equal(fs.existsSync(other), true);
    assert.equal(lines(dir).length, 1, 'the mock answering as the record starts');
  });
});
