import type { KnownDevice } from '../protocol.ts';
import { formatInstant } from '../utils/instant.ts';

/** What is kept of a device across restarts: whether it is connected is only ever now. */
export type SeenDevice = Omit<KnownDevice, 'connected'>;

const MAX_DEVICES = 100;

/**
 * Every device that has connected, one per name, like a router's list of clients (the user's list, 2026-12).
 *
 * Note(yoochan.kim): by name, since a phone's address changes with the network and its name is what a person knows it by.
 */
class DeviceBook {
  private readonly seen = new Map<string, SeenDevice>();
  /** The sockets each name has open now; a name can be open twice, as a page reloading is. */
  private readonly open = new Map<string, Set<string>>();

  constructor(
    kept: readonly SeenDevice[],
    private readonly now: () => Date,
    private readonly keep: (devices: readonly SeenDevice[]) => void,
    private readonly changed: () => void,
  ) {
    for (const device of kept) this.seen.set(device.name, { ...device });
  }

  arrived(name: string, address: string, socketId: string): void {
    const at = formatInstant(this.now());
    const before = this.seen.get(name);
    this.seen.set(name, { name, address: plainAddress(address), firstSeen: before?.firstSeen ?? at, lastSeen: at });
    this.open.set(name, (this.open.get(name) ?? new Set()).add(socketId));
    this.trim();
    this.keep(this.kept());
    this.changed();
  }

  left(socketId: string): void {
    for (const [name, sockets] of this.open) {
      if (!sockets.delete(socketId)) continue;
      if (sockets.size === 0) this.open.delete(name);
      const device = this.seen.get(name);
      if (device) device.lastSeen = formatInstant(this.now());
      this.keep(this.kept());
      this.changed();
      return;
    }
  }

  list(): KnownDevice[] {
    return this.kept().map((device) => ({ ...device, connected: (this.open.get(device.name)?.size ?? 0) > 0 }));
  }

  private kept(): SeenDevice[] {
    return [...this.seen.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  }

  private trim(): void {
    for (const device of this.kept().slice(MAX_DEVICES)) this.seen.delete(device.name);
  }
}

/** An IPv4 address as a person reads it, not as Node hands it over on a dual-stack socket. */
function plainAddress(address: string): string {
  return address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;
}

export default DeviceBook;
