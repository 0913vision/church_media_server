import { test, describe } from 'node:test';
import { strict as assert } from 'node:assert';
import fs from 'node:fs';
import { readApkVersion } from '../../server/update/apkManifest.ts';
import type { ApkVariant } from '../../server/update/fileServer.ts';

// Note(yoochan.kim): the logger reads its level as it loads, so it is set before the watcher comes in.
process.env.LOG_LEVEL ??= 'warn';
const { default: AppVersions } = await import('../../server/update/AppVersions.ts');

const APK_1_5_1 = fs.readFileSync('./tests/fixtures/app-1.5.1.apk');
const APK_1_6_0 = fs.readFileSync('./tests/fixtures/app-1.6.0.apk');
const UNKNOWN = { kind: 'unknown' };
const known = (versionCode: number, versionName: string) => ({ kind: 'known', versionCode, versionName });
// Note(yoochan.kim): longer than a test, so only the check it asks for runs.
const TIMING = { CHECK_INTERVAL_MS: 60_000, REQUEST_TIMEOUT_MS: 100 };

/** A file server whose files a test changes, counting the APKs read to their end and those cut off. */
function fileServer(files: Record<ApkVariant, { apk: Buffer; etag?: string } | null>) {
  const read: ApkVariant[] = [];
  const cut: ApkVariant[] = [];
  const request = async (variant: ApkVariant, _signal: AbortSignal, etag?: string): Promise<Response> => {
    const file = files[variant];
    if (!file) return new Response('no', { status: 404 });
    if (etag !== undefined && etag === file.etag) return new Response(null, { status: 304 });
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cut.push(variant);
      },
      pull(controller) {
        if (sent) {
          read.push(variant);
          controller.close();
          return;
        }
        sent = true;
        controller.enqueue(new Uint8Array(file.apk));
      },
    }, { highWaterMark: 0 });
    return new Response(body, { headers: file.etag ? { etag: file.etag } : {} });
  };
  return { files, read, cut, request };
}

async function settled(versions: InstanceType<typeof AppVersions>): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await versions.check();
}

describe('An APK\'s own version', () => {
  test('is read out of its manifest', () => {
    assert.deepEqual(readApkVersion(APK_1_5_1), { versionCode: 5, versionName: '1.5.1' });
    assert.deepEqual(readApkVersion(APK_1_6_0), { versionCode: 6, versionName: '1.6.0' });
  });

  test('is refused in anything that is not an APK, a half-copied one included', () => {
    assert.throws(() => readApkVersion(Buffer.from('<html>')));
    assert.throws(() => readApkVersion(Buffer.alloc(0)));
    assert.throws(() => readApkVersion(APK_1_5_1.subarray(0, APK_1_5_1.length / 2)));
  });
});

describe('The versions the file server holds', () => {
  test('are told once read, and an unchanged APK is not read again', async () => {
    const server = fileServer({ phone: { apk: APK_1_5_1, etag: 'a' }, tablet: { apk: APK_1_5_1, etag: 'a' } });
    let told = 0;
    const versions = new AppVersions(server.request, () => told++, TIMING);
    assert.deepEqual(versions.read(), { phone: UNKNOWN, tablet: UNKNOWN });
    await settled(versions);
    assert.deepEqual(versions.read(), { phone: known(5, '1.5.1'), tablet: known(5, '1.5.1') });
    assert.deepEqual(server.read, ['phone', 'tablet']);
    assert.equal(told, 2);

    server.files.tablet = { apk: APK_1_6_0, etag: 'b' };
    await versions.check();
    assert.deepEqual(versions.read(), { phone: known(5, '1.5.1'), tablet: known(6, '1.6.0') });
    assert.deepEqual(server.read, ['phone', 'tablet', 'tablet']);
    assert.equal(told, 3);
    assert.deepEqual(server.cut, []);
    versions.dispose();
  });

  test('are unknown while an APK cannot be read, and come back with it', async () => {
    const server = fileServer({ phone: { apk: APK_1_5_1, etag: 'a' }, tablet: null });
    const versions = new AppVersions(server.request, () => {}, TIMING);
    await settled(versions);
    assert.deepEqual(versions.read(), { phone: known(5, '1.5.1'), tablet: UNKNOWN });

    const phone = server.files.phone;
    server.files.phone = null;
    await versions.check();
    assert.deepEqual(versions.read().phone, UNKNOWN);

    server.files.phone = phone;
    await versions.check();
    assert.deepEqual(versions.read().phone, known(5, '1.5.1'));
    versions.dispose();
  });

  test('are read each time from a file server that does not say when a file changes', async () => {
    const server = fileServer({ phone: { apk: APK_1_5_1 }, tablet: null });
    const versions = new AppVersions(server.request, () => {}, TIMING);
    await settled(versions);
    server.files.phone = { apk: APK_1_6_0 };
    await versions.check();
    assert.deepEqual(versions.read().phone, known(6, '1.6.0'));
    versions.dispose();
  });

  test('do not wait on a file server that never answers', async () => {
    const versions = new AppVersions((_variant, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason as Error));
    }), () => {}, TIMING);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await versions.check();
    assert.deepEqual(versions.read(), { phone: UNKNOWN, tablet: UNKNOWN });
    versions.dispose();
  });
});
