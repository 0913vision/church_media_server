import { test, describe, before, after } from 'node:test';
import { strict as assert } from 'node:assert';
import { SocketTestHelper, ensureServer, stopServer, TEST_ADMIN_PASSWORD } from './test-helpers.ts';
import { RejectReason } from '../../server/protocol.ts';
import type { ContactSetup } from '../../server/protocol.ts';

before(() => ensureServer());
after(() => stopServer());

describe('Contacts over the wire', () => {
  test('set by an admin and told to every screen, one chosen by hand, and given at the next hello', async () => {
    const [viewer, admin, late] = [new SocketTestHelper(), new SocketTestHelper(), new SocketTestHelper()];
    try {
      const { ready, state } = await viewer.open('contacts-viewer');
      const before = state.contacts!;
      assert.deepEqual(ready.contact, { name: state.contact!.name, phone: state.contact!.phone });
      await admin.open('contacts-admin');
      const authed = admin.waitForState((patch) => patch.isAdmin === true);
      admin.invoke('authenticate', { password: TEST_ADMIN_PASSWORD });
      await authed;

      viewer.write('contacts', before);
      assert.equal(await viewer.waitForRejected('contacts'), RejectReason.NOT_ADMIN);
      viewer.invoke('chooseContact', { id: 'lead' });
      assert.equal(await viewer.waitForRejected('chooseContact'), RejectReason.NOT_ADMIN);

      // Note(yoochan.kim): with no hours the lead is on duty whatever day this runs on.
      const setup: ContactSetup = {
        lead: { name: '총괄님', phone: '010-1234-5678' },
        services: [{ id: 'special', role: '특별집회', person: { kind: 'known', name: '집회님', phone: '010-8765-4321' }, hours: [] }],
      };
      const saved = viewer.waitForState((patch) => patch.contacts?.services[0]?.id === 'special');
      const lead = viewer.waitForState((patch) => patch.contact?.name === '총괄님');
      admin.write('contacts', setup);
      assert.deepEqual((await saved).contacts, setup);
      assert.equal((await lead).contact!.role, '총괄');

      const chosen = viewer.waitForState((patch) => patch.contact?.id === 'special');
      admin.invoke('chooseContact', { id: 'special' });
      assert.equal((await chosen).contact!.chosen.kind, 'hand');
      assert.deepEqual((await late.open('contacts-late')).ready.contact, { name: '집회님', phone: '010-8765-4321' });

      admin.invoke('chooseContact', { id: 'nobody' });
      assert.equal(await admin.waitForRejected('chooseContact'), RejectReason.INVALID_VALUE);
      admin.write('contacts', { ...setup, lead: { name: '', phone: '' } });
      assert.equal(await admin.waitForRejected('contacts'), RejectReason.INVALID_VALUE);

      const back = viewer.waitForState((patch) => patch.contacts !== undefined);
      admin.write('contacts', before);
      await back;
    } finally {
      for (const helper of [viewer, admin, late]) helper.disconnect();
    }
  });
});
