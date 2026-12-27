import { APK_CONFIG } from '../constants/apkConfig.ts';

export type ApkVariant = keyof typeof APK_CONFIG.FILE_IDS;

/**
 * Asks the file server for an APK; it wants its password in a POST body. Given the ETag of one already read, it
 * answers 304 with no file while that is still the one it holds.
 */
export function requestApk(variant: ApkVariant, signal?: AbortSignal, etag?: string): Promise<Response> {
  return fetch(`${APK_CONFIG.FILESERVER_URL}/download/${APK_CONFIG.FILE_IDS[variant]}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      // Note(yoochan.kim): fetch adds no-cache to a conditional request unless told otherwise, and the file server
      // then sends the whole file.
      ...(etag === undefined ? {} : { 'if-none-match': etag, 'cache-control': 'max-age=0' }),
    },
    body: JSON.stringify({ password: APK_CONFIG.FILESERVER_PASSWORD }),
    signal: signal ?? null,
  });
}
