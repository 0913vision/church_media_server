import { randomUUID } from 'node:crypto';
import { log } from '../utils/logger.ts';
import { errorMessage } from '../utils/errors.ts';
import { formatInstant } from '../utils/instant.ts';
import type { DeskHold, DeskMove, DeskNote, DeskUse } from '../protocol.ts';
import { DeskUser } from '../protocol.ts';
import type { ConsoleDevice } from './ConsoleDevice.ts';
import { sameValue } from './desk.ts';
import type { DeskChange, DeskValue } from './desk.ts';
import { actingAs } from './deskActor.ts';
import { deskSetting, stripRank } from './deskNames.ts';

/** What a hold has to put back: an address, and what it held before the hold first changed it. */
export interface DeskJournalEntry {
  readonly address: string;
  readonly original: DeskValue;
}

export interface HoldTiming {
  /** Reads of a change before it counts as not having landed */
  readonly CONFIRM_ATTEMPTS: number;
  /** The pause between those reads, for the desk to apply it */
  readonly CONFIRM_GAP_MS: number;
  /** How often a desk that did not take its old values back is tried again */
  readonly RESTORE_RETRY_MS: number;
}

/** What the holds tell the rest of the server, so screens can show the desk is in use and what was moved on it. */
export interface DeskWatch {
  /** Church time, which every instant a screen reads is in */
  now(): Date;
  /** Notes kept from before a restart */
  readonly notes: readonly DeskNote[];
  /** The notes as they now stand, to be kept across a restart */
  keep(notes: readonly DeskNote[]): void;
  /** Something a screen shows has changed */
  changed(): void;
}

/** The desk as the body of a hold sees it. */
export interface HeldDesk {
  /** One more change inside the hold. An address it has not touched yet is remembered first. */
  apply(change: DeskChange): Promise<void>;
  /** Someone else moved an address this hold changed — a hand on the desk, most likely. */
  onDeskChange(listener: (address: string, value: DeskValue) => void): void;
}

/** An address that is already spoken for. Nothing was sent. */
export class DeskHeldError extends Error {
  constructor(readonly address: string) {
    super(`${address} is held`);
    this.name = 'DeskHeldError';
  }
}

/** The body finished, but the desk did not take its old values back. That keeps being tried. */
export class DeskRestoreError extends Error {
  constructor(readonly addresses: readonly string[]) {
    super(`The desk is not put back yet: ${addresses.join(', ')}`);
    this.name = 'DeskRestoreError';
  }
}

interface Hold {
  readonly by: DeskUser;
  readonly since: Date;
  /** Addresses someone else moved while it held them, and when each was first seen moved */
  readonly moved: Map<string, Date>;
  /** Every address it owns, and what each held when first asked — changed or not */
  readonly originals: Map<string, DeskValue>;
  /** The addresses it changed, in the order it first changed them: what to put back, backwards */
  readonly entries: DeskJournalEntry[];
  /** What it last put on each address, so anything else arriving there is someone else's doing */
  readonly expected: Map<string, DeskValue>;
  readonly listeners: ((address: string, value: DeskValue) => void)[];
  /** open: the body runs. restoring / waiting: putting back, or waiting for the desk to answer again. */
  phase: 'open' | 'restoring' | 'waiting' | 'over';
  /** Whether the log has been told it is waiting, so a long wait is one line */
  told: boolean;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** RAII for the desk per address, put back newest first so a level returns before the switch that opens it. */
class DeskHolds {
  private readonly holds: Hold[] = [];
  /** One hold per address: two holds could not both put it back. */
  private readonly owners = new Map<string, Hold>();
  /** The server's own writes in progress, per address. They keep a hold out, but not each other. */
  private readonly writers = new Map<string, number>();
  private readonly checking = new Set<string>();
  /** Addresses whose change the server is reading back right now. */
  private readonly confirming = new Set<string>();
  private retry: NodeJS.Timeout | null = null;
  private notes: DeskNote[];

  constructor(
    private readonly desk: ConsoleDevice,
    private readonly timing: HoldTiming,
    private readonly journal: (entries: readonly DeskJournalEntry[]) => void,
    leftover: readonly DeskJournalEntry[],
    private readonly watch: DeskWatch,
  ) {
    this.notes = [...watch.notes];
    desk.onWire((address, value) => this.heard(address, value));
    if (leftover.length === 0) return;

    const hold = this.open(DeskUser.RESTART);
    for (const entry of leftover) {
      this.owners.set(entry.address, hold);
      hold.originals.set(entry.address, entry.original);
      hold.entries.push(entry);
    }
    log.warn('deskHolds', null, 'A hold never finished before the server stopped; putting the desk back', {
      addresses: leftover.map((entry) => entry.address).join(','),
    });
    void this.putBack(hold);
  }

  /** Reads every address before sending anything, so a desk that cannot say what it holds is never touched. */
  async holding<T>(by: DeskUser, changes: readonly DeskChange[], body: (desk: HeldDesk) => Promise<T>): Promise<T> {
    const hold = this.open(by);
    try {
      await this.remember(hold, changes.map((change) => change.address));
    } catch (error) {
      this.close(hold);
      throw error;
    }
    // Note(yoochan.kim): written down before any change is sent, so a crash halfway puts the desk back at boot.
    for (const address of new Set(changes.map((change) => change.address))) {
      hold.entries.push({ address, original: hold.originals.get(address)! });
    }
    this.writeJournal();
    this.watch.changed();
    log.info('deskHolds', null, 'Desk captured before changing it', {
      values: hold.entries.map((entry) => `${entry.address}=${entry.original.value}`).join(' '),
    });

    const desk: HeldDesk = {
      apply: (change) => this.apply(hold, change),
      onDeskChange: (listener) => { hold.listeners.push(listener); },
    };

    let outcome: { ok: true; value: T } | { ok: false; error: unknown };
    try {
      for (const change of changes) await this.apply(hold, change);
      outcome = { ok: true, value: await body(desk) };
    } catch (error) {
      outcome = { ok: false, error };
    }

    const restored = await this.putBack(hold);
    if (!outcome.ok) throw outcome.error;
    if (!restored) throw new DeskRestoreError(hold.entries.map((entry) => entry.address));
    return outcome.value;
  }

  /** Runs one of the server's own writes. Refused while a hold has any address it touches. */
  async writing<T>(addresses: readonly string[], write: () => Promise<T>): Promise<T> {
    const held = addresses.find((address) => this.owners.has(address));
    if (held !== undefined) throw new DeskHeldError(held);

    for (const address of addresses) this.writers.set(address, (this.writers.get(address) ?? 0) + 1);
    try {
      return await write();
    } finally {
      for (const address of addresses) {
        const left = (this.writers.get(address) ?? 1) - 1;
        if (left > 0) this.writers.set(address, left);
        else this.writers.delete(address);
      }
    }
  }

  dispose(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  /** What the server holds on the desk now, what was moved there meanwhile, and the notes it keeps. */
  use(): DeskUse {
    const holds = this.holds
      .filter((hold) => hold.phase !== 'over' && hold.entries.length > 0)
      .map((hold): DeskHold => {
        // Note(yoochan.kim): in the desk's order rather than the order changed, which runs from the output end back.
        const settings = byDeskOrder(hold.entries.map((entry) => entry.address)).map(deskSetting);
        const shown = {
          by: hold.by,
          since: formatInstant(hold.since),
          strips: [...new Set(settings.map((setting) => setting.strip))],
          moved: movesOf(hold),
        };
        return hold.phase === 'waiting' ? { phase: 'waiting', ...shown, unrestored: settings } : { phase: 'holding', ...shown };
      });
    return { holds, notes: [...this.notes] };
  }

  /** Sets one note aside. False when there is no such note. */
  dismiss(id: string): boolean {
    const at = this.notes.findIndex((note) => note.id === id);
    if (at < 0) return false;
    this.notes.splice(at, 1);
    this.watch.keep(this.notes);
    this.watch.changed();
    return true;
  }

  private open(by: DeskUser): Hold {
    const hold: Hold = {
      by,
      since: this.watch.now(),
      moved: new Map(),
      originals: new Map(),
      entries: [],
      expected: new Map(),
      listeners: [],
      phase: 'open',
      told: false,
    };
    this.holds.push(hold);
    return hold;
  }

  private close(hold: Hold): void {
    hold.phase = 'over';
    for (const [address, owner] of this.owners) if (owner === hold) this.owners.delete(address);
    this.holds.splice(this.holds.indexOf(hold), 1);
    // Note(yoochan.kim): a move put back is still something a person did to the room's desk, so it is kept until read.
    if (hold.moved.size > 0) {
      this.notes.push({ id: randomUUID(), at: formatInstant(this.watch.now()), by: hold.by, moved: movesOf(hold) });
      this.watch.keep(this.notes);
    }
    this.watch.changed();
  }

  /** Owns the addresses, then asks the desk what each holds. All are owned before any is asked. */
  private async remember(hold: Hold, addresses: readonly string[]): Promise<void> {
    const fresh = [...new Set(addresses)].filter((address) => !hold.originals.has(address));
    const taken = fresh.find((address) => {
      const owner = this.owners.get(address);
      return (owner !== undefined && owner !== hold) || this.writers.has(address);
    });
    if (taken !== undefined) throw new DeskHeldError(taken);

    for (const address of fresh) this.owners.set(address, hold);
    for (const address of fresh) hold.originals.set(address, await this.desk.query(address));
  }

  private async apply(hold: Hold, change: DeskChange): Promise<void> {
    if (hold.phase !== 'open') throw new Error('This hold is over; the desk is being put back');
    await this.remember(hold, [change.address]);
    if (!hold.entries.some((entry) => entry.address === change.address)) {
      hold.entries.push({ address: change.address, original: hold.originals.get(change.address)! });
      this.writeJournal();
      this.watch.changed();
    }
    hold.expected.set(change.address, change.value);
    // Note(yoochan.kim): sent as the hold's, so the desk's record says what changed it.
    await actingAs({ by: hold.by, restore: false }, async () => {
      await this.desk.send(change.address, change.value);
      await this.confirm(change.address, change.value);
    });
  }

  /** First miss: X32 still applying it; later: lost on UDP, so resent, safe as the same value changes nothing. */
  private async confirm(address: string, value: DeskValue): Promise<void> {
    // Note(yoochan.kim): an old value heard while confirming is the change not landed yet, not somebody's hand.
    this.confirming.add(address);
    try {
      for (let attempt = 1; ; attempt += 1) {
        const now = await this.desk.query(address);
        if (sameValue(now, value)) return;
        if (attempt >= this.timing.CONFIRM_ATTEMPTS) throw new Error(`${address} reads ${now.value}, not ${value.value}`);
        await delay(this.timing.CONFIRM_GAP_MS);
        if (attempt === 1) continue;
        log.warn('deskHolds', null, 'Desk change not there yet, sent again', { address, wanted: value.value, read: now.value });
        await this.desk.send(address, value);
      }
    } finally {
      this.confirming.delete(address);
    }
  }

  /** Puts back what the hold changed, newest first. False when the desk did not take it yet. */
  private async putBack(hold: Hold): Promise<boolean> {
    // Note(yoochan.kim): a retry that fails again with nothing more put back changes nothing a screen shows.
    const waited = hold.phase === 'waiting';
    const left = hold.entries.length;
    hold.phase = 'restoring';
    hold.expected.clear();
    const putting = hold.entries.map((entry) => entry.address).reverse();

    while (hold.entries.length > 0) {
      const entry = hold.entries[hold.entries.length - 1]!;
      try {
        await actingAs({ by: hold.by, restore: true }, async () => {
          await this.desk.send(entry.address, entry.original);
          await this.confirm(entry.address, entry.original);
        });
      } catch (error) {
        hold.phase = 'waiting';
        if (!waited || hold.entries.length < left) this.watch.changed();
        if (!hold.told) {
          hold.told = true;
          log.error('deskHolds', null, 'The desk did not take its old value back; trying again until it does', {
            address: entry.address,
            error: errorMessage(error),
          });
        }
        this.scheduleRetry();
        return false;
      }
      hold.entries.pop();
      this.writeJournal();
    }

    if (putting.length > 0) log.info('deskHolds', null, 'Desk put back', { addresses: putting.join(',') });
    this.close(hold);
    return true;
  }

  private scheduleRetry(): void {
    if (this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      for (const hold of this.holds.filter((candidate) => candidate.phase === 'waiting')) void this.putBack(hold);
    }, this.timing.RESTORE_RETRY_MS);
  }

  private heard(address: string, value: DeskValue): void {
    const hold = this.owners.get(address);
    const expected = hold?.expected.get(address);
    if (!hold || !expected || sameValue(expected, value) || this.checking.has(address) || this.confirming.has(address)) return;

    // Note(yoochan.kim): a late answer to an older question looks like a hand on the desk, so it is asked once more.
    this.checking.add(address);
    this.desk.query(address)
      .then((now) => {
        const still = hold.expected.get(address);
        if (hold.phase !== 'open' || !still || sameValue(still, now) || this.confirming.has(address)) return;
        log.warn('deskHolds', null, 'A held address was moved on the desk', { address, value: now.value });
        if (!hold.moved.has(address)) {
          hold.moved.set(address, this.watch.now());
          this.watch.changed();
        }
        for (const listener of hold.listeners) listener(address, now);
      })
      .catch(() => {})
      .finally(() => this.checking.delete(address));
  }

  private writeJournal(): void {
    this.journal(this.holds.flatMap((hold) => hold.entries));
  }
}

function movesOf(hold: Hold): DeskMove[] {
  return byDeskOrder([...hold.moved.keys()]).map((address) => ({ ...deskSetting(address), at: formatInstant(hold.moved.get(address)!) }));
}

/** Strip by strip as the desk lays them out; within a strip, in the order given. */
function byDeskOrder(addresses: readonly string[]): string[] {
  return [...addresses].sort((a, b) => stripRank(a) - stripRank(b));
}

export default DeskHolds;
