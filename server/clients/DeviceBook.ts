import type { KnownDevice } from '../protocol.ts';
import { formatInstant } from '../utils/instant.ts';
import { nameId } from './deviceKeys.ts';

/** What is kept of a device across restarts: whether it is connected is only ever now. */
export type SeenDevice = Omit<KnownDevice, 'connected'>;

const MAX_DEVICES = 100;

/**
 * Every device that has connected, like a router's list of clients (the user's list, 2026-12).
 *
 * Note(yoochan.kim): by key for a device that proved one, so a renamed phone stays one row and two named alike stay two;
 * by name for one without, which is all an app from before keys can be. Only a keyed device can hold admin: a name is
 * only what a device says about itself, and any client can say it.
 */
class DeviceBook {
  private readonly seen = new Map<string, SeenDevice>();
  /** The sockets each device has open now; a device can be open twice, as a page reloading is. */
  private readonly open = new Map<string, Set<string>>();

  constructor(
    kept: readonly SeenDevice[],
    private readonly now: () => Date,
    private readonly keep: (devices: readonly SeenDevice[]) => void,
    private readonly changed: () => void,
  ) {
    for (const device of kept) this.seen.set(device.id, { ...device });
  }

  /** A device that gave no key, or did not prove the one it gave: listed, never granted admin. */
  byName(name: string, address: string, socketId: string): void {
    this.arrived({ id: nameId(name), name, hasKey: false, showsChat: false }, address, socketId);
  }

  arrived(device: { id: string; name: string; hasKey: boolean; showsChat: boolean }, address: string, socketId: string): void {
    // Note(yoochan.kim): a connection is one device's; a key proven late moves it off the name it was listed by.
    for (const [id, sockets] of this.open) if (id !== device.id && sockets.delete(socketId) && sockets.size === 0) this.open.delete(id);
    const at = formatInstant(this.now());
    const before = this.seen.get(device.id);
    this.seen.set(device.id, {
      ...device, address: plainAddress(address), firstSeen: before?.firstSeen ?? at, lastSeen: at, admin: before?.admin ?? false,
    });
    this.open.set(device.id, (this.open.get(device.id) ?? new Set()).add(socketId));
    this.trim();
    this.save();
  }

  left(socketId: string): void {
    for (const [id, sockets] of this.open) {
      if (!sockets.delete(socketId)) continue;
      if (sockets.size === 0) this.open.delete(id);
      const device = this.seen.get(id);
      if (device) device.lastSeen = formatInstant(this.now());
      this.save();
      return;
    }
  }

  list(): KnownDevice[] {
    return this.kept().map((device) => ({ ...device, connected: (this.open.get(device.id)?.size ?? 0) > 0 }));
  }

  isAdmin(id: string): boolean {
    return this.seen.get(id)?.admin === true;
  }

  /** Undefined for a device not listed. */
  get(id: string): SeenDevice | undefined {
    return this.seen.get(id);
  }

  /** The device a connection is, or undefined while it has not proved the key it gave. */
  deviceOf(socketId: string): SeenDevice | undefined {
    for (const [id, sockets] of this.open) if (sockets.has(socketId)) return this.seen.get(id);
    return undefined;
  }

  /** The sockets a device has open now, to grant or take admin on at once. */
  socketsOf(id: string): string[] {
    return [...(this.open.get(id) ?? [])];
  }

  /** False for a device not listed, or one without a key. */
  grant(id: string): boolean {
    const device = this.seen.get(id);
    if (!device?.hasKey) return false;
    device.admin = true;
    this.save();
    return true;
  }

  /** False for a device not listed. */
  revoke(id: string): boolean {
    const device = this.seen.get(id);
    if (!device) return false;
    device.admin = false;
    this.save();
    return true;
  }

  /** Note(yoochan.kim): never one connected now, which would be gone from the list while still on the line. */
  forget(id: string): 'forgotten' | 'notListed' | 'connected' {
    if (!this.seen.has(id)) return 'notListed';
    if (this.open.has(id)) return 'connected';
    this.seen.delete(id);
    this.save();
    return 'forgotten';
  }

  private save(): void {
    this.keep(this.kept());
    this.changed();
  }

  private kept(): SeenDevice[] {
    return [...this.seen.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  }

  /** Note(yoochan.kim): one granted admin is never dropped to make room; it goes only when someone takes the grant away. */
  private trim(): void {
    const spare = this.kept().filter((device) => !device.admin);
    for (const device of spare.slice(Math.max(0, MAX_DEVICES - (this.seen.size - spare.length)))) this.seen.delete(device.id);
  }
}

/** An IPv4 address as a person reads it, not as Node hands it over on a dual-stack socket. */
function plainAddress(address: string): string {
  return address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
}

export default DeviceBook;
