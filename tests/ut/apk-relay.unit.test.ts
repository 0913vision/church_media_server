import { test, describe, after } from 'node:test';
import { strict as assert } from 'node:assert';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const APK = Buffer.alloc(2_000_000, 7);
let fileServerCuts = false;

/** A file server that hands the APK out whole, or goes away halfway through it. */
const fileServer = http.createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'content-length': APK.length });
  if (!fileServerCuts) {
    res.end(APK);
    return;
  }
  res.write(APK.subarray(0, APK.length / 2), () => setTimeout(() => res.destroy(), 50));
});
const addressOf = async (server: http.Server): Promise<string> => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

// Note(yoochan.kim): where the file server is and the log level are read as these load, so they are set before.
process.env.LOG_LEVEL ??= 'warn';
process.env.FILESERVER_URL = await addressOf(fileServer);
process.env.FILESERVER_PASSWORD = 'test';
const { serveApk } = await import('../../server/update/apkProxy.ts');
const relay = http.createServer((req, res) => void serveApk(req, res));
const relayAddress = await addressOf(relay);

after(() => {
  relay.close();
  fileServer.close();
});

describe('Relaying an APK', () => {
  test('hands it over whole, with its length', async () => {
    fileServerCuts = false;
    const response = await fetch(`${relayAddress}/apk/phone`);
    assert.equal(response.headers.get('content-length'), String(APK.length));
    assert.ok(APK.equals(Buffer.from(await response.arrayBuffer())));
  });

  test('a file server lost halfway fails that download only, and the next one works', async () => {
    fileServerCuts = true;
    const cut = await fetch(`${relayAddress}/apk/phone`);
    await assert.rejects(cut.arrayBuffer());

    fileServerCuts = false;
    const next = await fetch(`${relayAddress}/apk/phone`);
    assert.equal((await next.arrayBuffer()).byteLength, APK.length);
  });

  test('a device that leaves halfway does not stop the next one', async () => {
    fileServerCuts = false;
    const leaving = new AbortController();
    await fetch(`${relayAddress}/apk/tablet`, { signal: leaving.signal });
    leaving.abort();
    const next = await fetch(`${relayAddress}/apk/tablet`);
    assert.equal((await next.arrayBuffer()).byteLength, APK.length);
  });
});
