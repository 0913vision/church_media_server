import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { errorMessage } from '../utils/errors.ts';
import { log } from '../utils/logger.ts';
import { requestApk } from './fileServer.ts';

/** This relay lets an outdated app update by a plain link. */
export async function serveApk(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const variant = req.url === '/apk/phone' ? 'phone' : req.url === '/apk/tablet' ? 'tablet' : null;
  if (req.method !== 'GET' || variant === null) {
    res.writeHead(404).end();
    return;
  }

  try {
    const upstream = await requestApk(variant);
    if (!upstream.ok || upstream.body === null) {
      log.warn('apk', null, 'File server refused the download', { variant, status: upstream.status });
      res.writeHead(502).end();
      return;
    }

    const headers: Record<string, string> = {
      'content-type': upstream.headers.get('content-type') ?? 'application/vnd.android.package-archive',
      'content-disposition': upstream.headers.get('content-disposition') ?? `attachment; filename="church-music-${variant}.apk"`
    };
    const length = upstream.headers.get('content-length');
    if (length !== null) headers['content-length'] = length;

    res.writeHead(200, headers);
    // Note(yoochan.kim): pipe() would leave a file server lost halfway as an uncaught error, which ends the server.
    await pipeline(Readable.fromWeb(upstream.body as WebReadableStream), res);
  } catch (error) {
    if (res.headersSent) {
      log.warn('apk', null, 'Download cut short', { variant, error: errorMessage(error) });
      res.destroy();
      return;
    }
    log.warn('apk', null, 'File server unreachable', { variant, error: errorMessage(error) });
    res.writeHead(502).end();
  }
}
