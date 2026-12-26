import { APK_CONFIG } from '../constants/apkConfig.ts';

export type ApkVariant = keyof typeof APK_CONFIG.FILE_IDS;

/** Asks the file server for an APK; it wants its password in a POST body. */
export function requestApk(variant: ApkVariant, signal?: AbortSignal): Promise<Response> {
  return fetch(`${APK_CONFIG.FILESERVER_URL}/download/${APK_CONFIG.FILE_IDS[variant]}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: APK_CONFIG.FILESERVER_PASSWORD }),
    signal: signal ?? null,
  });
}
