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
  /** The ETag of the file last read, so an unchanged one is not sent again; without one it is read each time. */
  private readonly etags =new Map<ApkVariant, string>();
  private readonly timer: NodeJS.Timeout;
  /** Note(yoochan.kim): a file server that stays away is one log line, not one a check. */
  private readonly warned = new Set<ApkVariant>();
  private checking = false;
  private asking = new AbortController();
  private stopped = false;

  constructor(
    private readonly request: (variant: ApkVariant, signal: AbortSignal, etag?: string) => Promise<Response>,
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
      const answer = await this.request(variant, asking.signal, this.etags.get(variant));
      if (answer.status === 304) return;
      // Note(yoochan.kim): every answer is read to its end; the file server goes down when a download is cut off.
      const file = Buffer.from(await answer.arrayBuffer());
      if (!answer.ok) throw new Error(`File server answered ${answer.status}`);
      const version = readApkVersion(file);
      const etag = answer.headers.get('etag');
      if (etag !== null) this.etags.set(variant, etag);
      this.warned.delete(variant);
      if (this.set(variant, { kind: 'known', ...version })) {
        log.info('apk', null, 'App version read', { variant, versionCode: version.versionCode, versionName: version.versionName });
      }
    } catch (error) {
      if (this.stopped) return;
      this.etags.delete(variant);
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

export default AppVersions;
