import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { SocketTestHelper, ensureServer, stopServer, TEST_ADMIN_PASSWORD, TEST_PORT } from './test-helpers.ts';
import { RejectReason } from '../../server/protocol.ts';
import type { ConsoleInput } from '../../server/protocol.ts';

// Note(yoochan.kim): the console config reads required env on load, hence env first and a dynamic import.
process.env.X32_REMOTE_ADDRESS ??= '127.0.0.1';
process.env.X32_REMOTE_PORT ??= '10023';
const { CONSOLE_CONFIG } = await import('../../server/constants/consoleConfig.ts');

before(() => ensureServer());
after(() => stopServer());

async function mockDesk(path: string, body: object): Promise<void> {
  const res = await fetch(`http://localhost:${TEST_PORT}/mock/${path}`, { method: 'POST', body: JSON.stringify(body) });
  assert.equal(res.status, 204);
}

const silent = (inputs: ConsoleInput[] | undefined): boolean =>
  inputs !== undefined && inputs.every((input) => input.state.kind === 'unknown');

describe('Console readback', () => {
  // Note(yoochan.kim): the inputs are the desk's configuration, so a client takes the list and names from here.
  test('the console reports its inputs, named, in order', async () => {
    const sock = new SocketTestHelper();
    try {
      const { ready } = await sock.open('console-probe');
      assert.ok(ready.attributes.includes('console'));

      const inputs = (await sock.read()).console!;
      assert.ok(inputs.length > 0, 'at least one input');
      for (const input of inputs) {
        assert.strictEqual(typeof input.id, 'string');
        assert.ok(input.label.length > 0, 'every input is named for the screen');
        assert.ok(input.state.kind === 'read' || input.state.kind === 'unknown');
      }
    } finally {
      sock.disconnect();
    }
  });

  test('enabling an input is heard back as a console patch', async () => {
    const admin = new SocketTestHelper();
    try {
      await admin.open('console-probe');

      const authed = admin.waitForState((patch) => patch.isAdmin !== undefined);
      admin.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
      await authed;

      const target = (await admin.read()).console![0]!.id;
      const heard = admin.waitForState((patch) =>
        patch.console?.some((input) => input.id === target && input.state.kind === 'read' && input.state.on) === true,
      );
      admin.invoke('enableConsoleInput', { input: target });

      await heard;
    } finally {
      admin.disconnect();
    }
  });

  // Note(yoochan.kim): the mute group and masters are never read back, so this pins what a client sees: every input on.
  test('initializing the console leaves every input on', async () => {
    const admin = new SocketTestHelper();
    try {
      await admin.open('console-probe');

      const authed = admin.waitForState((patch) => patch.isAdmin !== undefined);
      admin.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
      await authed;

      const ids = (await admin.read()).console!.map((input) => input.id);
      const allOn = admin.waitForState((patch) =>
        ids.every((id) => {
          const input = patch.console?.find((candidate) => candidate.id === id);
          return input?.state.kind === 'read' && input.state.on;
        }),
      );
      admin.invoke('initializeConsole', {});

      await allOn;
    } finally {
      admin.disconnect();
    }
  });

  // Note(yoochan.kim): the desk switched off at church on 2026-12-17; a press then was sent into nothing, unrefused.
  test('a desk that is not answering is refused, sent nothing, and not changed when it comes back', async () => {
    const [first] = CONSOLE_CONFIG.INPUTS;
    const sock = new SocketTestHelper();
    try {
      await sock.open('console-probe');
      await mockDesk('set', { address: first!.CHANNELS[0]!.ON_ADDRESS, value: CONSOLE_CONFIG.OSC_VALUES.MUTE });

      const off = sock.waitForState((patch) => silent(patch.console));
      await mockDesk('power', { on: false });
      await off;

      const notEnabled = sock.waitForRejected('enableConsoleInput');
      sock.invoke('enableConsoleInput', { input: first!.ID });
      assert.strictEqual(await notEnabled, RejectReason.CONSOLE_SILENT);
      const notInitialized = sock.waitForRejected('initializeConsole');
      sock.invoke('initializeConsole', {});
      assert.strictEqual(await notInitialized, RejectReason.CONSOLE_SILENT);

      const back = sock.waitForState((patch) => patch.console !== undefined && !silent(patch.console));
      await mockDesk('power', { on: true });
      const heard = (await back).console!.find((input) => input.id === first!.ID)!;
      assert.ok(heard.state.kind === 'read' && !heard.state.on, 'the press never reached the desk');

      // Note(yoochan.kim): past the main's delay, so an initialize kept for later would have landed by now.
      await new Promise((resolve) => setTimeout(resolve, CONSOLE_CONFIG.INITIALIZE.MAIN.DELAY_MS + 200));
      const later = (await sock.read()).console!.find((input) => input.id === first!.ID)!;
      assert.ok(later.state.kind === 'read' && !later.state.on, 'nothing was kept to send later');

      const on = sock.waitForState((patch) =>
        patch.console?.some((input) => input.id === first!.ID && input.state.kind === 'read' && input.state.on) === true,
      );
      sock.invoke('enableConsoleInput', { input: first!.ID });
      await on;
    } finally {
      await mockDesk('power', { on: true });
      sock.disconnect();
    }
  });

  test('an input the desk does not have is refused', async () => {
    const sock = new SocketTestHelper();
    try {
      await sock.open('console-probe');

      const rejected = sock.waitForRejected('enableConsoleInput');
      sock.invoke('enableConsoleInput', { input: 'no-such-input' });

      assert.strictEqual(await rejected, RejectReason.INVALID_VALUE);
    } finally {
      sock.disconnect();
    }
  });
});
