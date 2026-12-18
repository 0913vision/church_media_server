import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { SocketTestHelper, ensureServer, stopServer, ownsServer, TEST_ADMIN_PASSWORD } from './test-helpers.ts';
import { MuteState, PlaybackState } from '../../server/protocol.ts';
import type { DeskRecordLine } from '../../server/console/DeskLog.ts';

before(() => ensureServer());
after(() => stopServer());

// Note(yoochan.kim): a post-mortem has only the log to say who pressed what and what the deck did; muted, so silent.
describe('Reading back what happened from the log', () => {
  test('a volume dragged then play pressed: who, the run of values, the press, and how the deck started', async (t) => {
    if (!ownsServer() || ['warn', 'error'].includes(process.env.LOG_LEVEL ?? '')) {
      t.skip('needs the in-process server logging at info');
      return;
    }
    const lines: string[] = [];
    const print = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.join(' ')); print(...args); };
    const panel = new SocketTestHelper();
    try {
      await panel.open('로그 시험 패널');
      const muted = panel.waitForState((patch) => patch.mute !== undefined);
      panel.write('mute', MuteState.MUTED);
      await muted;
      const before = await panel.read();
      const start = before.volume === undefined || before.volume > 90 ? 50 : before.volume;

      for (const step of [1, 2, 3]) {
        const moved = panel.waitForState((patch) => patch.volume === start + step);
        panel.write('volume', start + step);
        await moved;
      }
      const freed = panel.waitForState((patch) => patch.audioLock === false, 8000);
      panel.write('playback', PlaybackState.PLAYING);
      await freed;

      const find = (what: string, ...parts: string[]): number => {
        const at = lines.findIndex((line) => parts.every((part) => line.includes(part)));
        assert.ok(at >= 0, `no line for ${what} among:\n${lines.join('\n')}`);
        return at;
      };
      const drag = find('the drag', '] Write [', 'client=로그 시험 패널', 'field=volume',
        `value=${start + 3}`, `from=${start + 1}`, 'steps=3');
      const press = find('the press', '] Write [', 'client=로그 시험 패널', 'field=playback', 'value=playing');
      const play = find('what the deck did', '] Play [', 'deck=song ', 'at=', 'level=muted', 'fade=in');
      assert.ok(drag < press && press < play, `in order: drag ${drag}, press ${press}, play ${play}`);

      const paused = panel.waitForState((patch) => patch.playback === PlaybackState.PAUSED, 8000);
      panel.write('playback', PlaybackState.PAUSED);
      await paused;
      find('the pause', '] Pause [', 'deck=song ', 'fade=out');
    } finally {
      console.log = print;
      if (panel.socket?.connected) {
        const unmuted = panel.waitForState((patch) => patch.mute !== undefined);
        panel.write('mute', MuteState.UNMUTED);
        await unmuted.catch(() => {});
      }
      panel.disconnect();
    }
  });

  test('any write or command dragged is one line, and what it changes on the desk is recorded as that client\'s', async (t) => {
    if (!ownsServer() || ['warn', 'error'].includes(process.env.LOG_LEVEL ?? '')) {
      t.skip('needs the in-process server logging at info');
      return;
    }
    const lines: string[] = [];
    const print = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.join(' ')); print(...args); };
    const person = new SocketTestHelper();
    let fadeInMs: number | undefined;
    try {
      await person.open('기록 시험');
      const authed = person.waitForState((patch) => patch.isAdmin !== undefined);
      person.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
      await authed;
      const before = await person.read();
      fadeInMs = before.fadeInMs;

      // Note(yoochan.kim): neither of these was ever made a special case: a fade length and 외부입력's level.
      for (const ms of [3000, 3100, 3200]) {
        const told = person.waitForState((patch) => patch.fadeInMs === ms);
        person.write('fadeInMs', ms);
        await told;
      }
      const input = before.console!.find((candidate) => candidate.adjustable)!.id;
      for (const db of [-31, -26, -21]) {
        const moved = person.waitForState((patch) =>
          patch.console?.some((read) => read.id === input && read.state.kind === 'read' && Math.abs(read.state.db - db) < 0.2) === true,
        );
        person.invoke('setConsoleInputLevel', { input, db });
        await moved;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));

      const find = (what: string, ...parts: string[]): void => {
        assert.ok(lines.some((line) => parts.every((part) => line.includes(part))), `no line for ${what} among:\n${lines.join('\n')}`);
      };
      find('the fade length', '] Write [', 'client=기록 시험', 'field=fadeInMs', 'value=3200', 'from=3000', 'steps=3');
      find('the level', '] Command [', 'client=기록 시험', 'command=setConsoleInputLevel', 'steps=3');

      const now = new Date();
      const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const record = fs.readFileSync(path.join(process.env.X32_LOG_DIR!, `${day}.jsonl`), 'utf8').trim().split('\n')
        .map((line) => JSON.parse(line) as DeskRecordLine)
        .filter((line) => 'address' in line && line.client === '기록 시험');
      assert.deepEqual(
        record.map((line) => 'address' in line && `${line.by} ${line.address} ${String(line.to)} ${line.overMs !== undefined}`),
        ['setConsoleInputLevel /auxin/03/mix/fader -21 true', 'setConsoleInputLevel /auxin/04/mix/fader -21 true'],
      );
    } finally {
      console.log = print;
      if (fadeInMs !== undefined && person.socket?.connected) {
        const back = person.waitForState((patch) => patch.fadeInMs === fadeInMs);
        person.write('fadeInMs', fadeInMs);
        await back.catch(() => {});
      }
      person.disconnect();
    }
  });
});
