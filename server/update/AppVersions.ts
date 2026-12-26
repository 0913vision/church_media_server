import type { AppVersion, AppVersions as Versions } from '../protocol.ts';
import { errorMessage } from '../utils/errors.ts';
import { log } from '../utils/logger.ts';
import { readApkVersion } from './apkManifest.ts';
import type { ApkVariant } from './fileServer.ts';

export interface AppVersionsTiming {
  /** How often the file server is asked whether an APK has changed. */
  CHECK_INTERVAL_MS: number;
  /** How long one APK may take to come. */
  REQUEST_TIMEOUT_MS: number;
}

const VARIANTS: readonly ApkVariant[] = ['phone', 'tablet'];
const UNKNOWN: AppVersion = { kind: 'unknown' };

/**
 * Which app version the file server holds for each device, read out of the APKs themselves, so putting a new APK
 * there is all a release takes.
 */
class AppVersions {
  private readonly versions: Record<ApkVariant, AppVersion> = { phone: UNKNOWN, tablet: UNKNOWN };
  /** What the file server said of the file last read, so an unchanged one is not read again. */
  private readonly stamps = new Map<ApkVariant, string>();
  private readonly timer: NodeJS.Timeout;
  /** Note(yoochan.kim): a file server that stays away is one log line, not one a check. */
  private readonly warned = new Set<ApkVariant>();
  private checking = false;
  private asking = new AbortController();
  private stopped = false;

  constructor(
    private readonly request: (variant: ApkVariant, signal: AbortSignal) => Promise<Response>,
    private readonly changed: () => void,
    private readonly timing: AppVersionsTiming,
  ) {
    this.timer = setInterval(() => void this.check(), timing.CHECK_INTERVAL_MS);
    void this.check();
  }

  read(): Versions {
    return { ...this.versions };
  }

  dispose(): void {
    clearInterval(this.timer);
    this.stopped = true;
    this.asking.abort();
  }

  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      for (const variant of VARIANTS) if (!this.stopped) await this.checkOne(variant);
    } finally {
      this.checking = false;
    }
  }

  private async checkOne(variant: ApkVariant): Promise<void> {
    const asking = new AbortController();
    this.asking = asking;
    const limit = setTimeout(() => asking.abort(new Error('Timed out')), this.timing.REQUEST_TIMEOUT_MS);
    try {
      const answer = await this.request(variant, asking.signal);
      if (!answer.ok) {
        await answer.body?.cancel();
        throw new Error(`File server answered ${answer.status}`);
      }
      const stamp = stampOf(answer.headers);
      if (stamp !== null && stamp === this.stamps.get(variant)) {
        await answer.body?.cancel();
        return;
      }
      const version = readApkVersion(Buffer.from(await answer.arrayBuffer()));
      if (stamp !== null) this.stamps.set(variant, stamp);
      this.warned.delete(variant);
      if (this.set(variant, { kind: 'known', ...version })) {
        log.info('apk', null, 'App version read', { variant, versionCode: version.versionCode, versionName: version.versionName });
      }
    } catch (error) {
      if (this.stopped) return;
      this.stamps.delete(variant);
      this.set(variant, UNKNOWN);
      if (this.warned.has(variant)) return;
      this.warned.add(variant);
      log.warn('apk', null, 'App version unknown', { variant, error: errorMessage(error) });
    } finally {
      clearTimeout(limit);
    }
  }

  /** Whether it was news. */
  private set(variant: ApkVariant, version: AppVersion): boolean {
    if (this.stopped || JSON.stringify(this.versions[variant]) === JSON.stringify(version)) return false;
    this.versions[variant] = version;
    this.changed();
    return true;
  }
}

/** Null when the file server says nothing that would change with the file, so it is read each time. */
function stampOf(headers: Headers): string | null {
  const etag = headers.get('etag');
  const modified = headers.get('last-modified');
  if (etag === null && modified === null) return null;
  return [etag, modified, headers.get('content-length')].join(' ');
}

export default AppVersions;
