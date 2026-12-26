import { inflateRawSync } from 'node:zlib';

/** What an APK says of itself: the number Android compares, and the name a person reads. */
export interface ApkVersion {
  versionCode: number;
  versionName: string;
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_ENTRY = 0x02014b50;
const END_RECORD_BYTES = 22;
const STORED = 0;
const DEFLATED = 8;

const CHUNK = { STRING_POOL: 0x0001, START_ELEMENT: 0x0102, RESOURCE_MAP: 0x0180 } as const;
const UTF8_FLAG = 1 << 8;
/** android:versionCode and android:versionName, by the ids Android gives them; their names may be stripped. */
const VERSION_CODE_ID = 0x0101021b;
const VERSION_NAME_ID = 0x0101021c;
const VALUE_STRING = 0x03;
const VALUE_INT = 0x10;

/** Throws on anything that is not an APK stating both. */
export function readApkVersion(apk: Buffer): ApkVersion {
  return versionIn(entryOf(apk, 'AndroidManifest.xml'));
}

/** Note(yoochan.kim): by the central directory, since a local header may leave its sizes for after the data. */
function entryOf(zip: Buffer, name: string): Buffer {
  let end = zip.length - END_RECORD_BYTES;
  while (end >= 0 && zip.readUInt32LE(end) !== END_OF_CENTRAL_DIRECTORY) end--;
  if (end < 0) throw new Error('Not a zip');

  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    if (zip.readUInt32LE(at) !== CENTRAL_ENTRY) throw new Error('Damaged zip directory');
    const nameLength = zip.readUInt16LE(at + 28);
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const method = zip.readUInt16LE(at + 10);
      const size = zip.readUInt32LE(at + 20);
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      if (method === STORED) return data;
      if (method === DEFLATED) return inflateRawSync(data);
      throw new Error(`Unknown zip method ${method}`);
    }
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  throw new Error(`No ${name}`);
}

/** The versions on the first element of Android's binary XML, which is always <manifest>. */
function versionIn(xml: Buffer): ApkVersion {
  let strings: string[] = [];
  let ids: number[] = [];
  for (let at = xml.readUInt16LE(2); at < xml.length;) {
    const type = xml.readUInt16LE(at);
    const headerSize = xml.readUInt16LE(at + 2);
    const size = xml.readUInt32LE(at + 4);
    if (size < 8) throw new Error('Damaged manifest');
    const chunk = xml.subarray(at, at + size);
    if (type === CHUNK.STRING_POOL) strings = stringsIn(chunk, headerSize);
    if (type === CHUNK.RESOURCE_MAP) {
      ids = Array.from({ length: (size - headerSize) / 4 }, (_, i) => chunk.readUInt32LE(headerSize + i * 4));
    }
    if (type === CHUNK.START_ELEMENT) return versionOn(chunk, headerSize, strings, ids);
    at += size;
  }
  throw new Error('No element in the manifest');
}

function versionOn(element: Buffer, headerSize: number, strings: string[], ids: number[]): ApkVersion {
  const first = headerSize + element.readUInt16LE(headerSize + 8);
  const each = element.readUInt16LE(headerSize + 10);
  let versionCode: number | undefined;
  let versionName: string | undefined;
  for (let i = 0; i < element.readUInt16LE(headerSize + 12); i++) {
    const at = first + i * each;
    const id = ids[element.readUInt32LE(at + 4)];
    const type = element.readUInt8(at + 15);
    const data = element.readUInt32LE(at + 16);
    if (id === VERSION_CODE_ID && type === VALUE_INT) versionCode = data;
    if (id === VERSION_NAME_ID && type === VALUE_STRING) versionName = strings[data];
  }
  if (versionCode === undefined || versionName === undefined) throw new Error('No version in the manifest');
  return { versionCode, versionName };
}

function stringsIn(pool: Buffer, headerSize: number): string[] {
  const utf8 = (pool.readUInt32LE(16) & UTF8_FLAG) !== 0;
  const start = pool.readUInt32LE(20);
  return Array.from({ length: pool.readUInt32LE(8) }, (_, i) => {
    const at = start + pool.readUInt32LE(headerSize + i * 4);
    return utf8 ? utf8String(pool, at) : utf16String(pool, at);
  });
}

/** Two lengths come first, in characters and then in bytes, each one byte or two. */
function utf8String(pool: Buffer, at: number): string {
  const afterChars = at + (pool.readUInt8(at) & 0x80 ? 2 : 1);
  const first = pool.readUInt8(afterChars);
  const wide = (first & 0x80) !== 0;
  const bytes = wide ? ((first & 0x7f) << 8) | pool.readUInt8(afterChars + 1) : first;
  const from = afterChars + (wide ? 2 : 1);
  return pool.toString('utf8', from, from + bytes);
}

function utf16String(pool: Buffer, at: number): string {
  const first = pool.readUInt16LE(at);
  const wide = (first & 0x8000) !== 0;
  const units = wide ? ((first & 0x7fff) << 16) | pool.readUInt16LE(at + 2) : first;
  const from = at + (wide ? 4 : 2);
  return pool.toString('utf16le', from, from + units * 2);
}
