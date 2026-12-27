import type { Contact, ContactOnDuty, ContactSetup, ServiceContact } from '../protocol.ts';
import { CONTACT_CONFIG } from '../constants/contactConfig.ts';
import { formatInstant, isWireInstant } from '../utils/instant.ts';
import { log } from '../utils/logger.ts';
import { DAY_SEC, WEEK_SEC, asContactSetup, inHours, spansOf, weekSecond } from './contactSetup.ts';

/** A person put on by hand, and when the hours take over again */
export interface HandPicked {
  id: string;
  until: string;
}

export interface ContactsValues {
  setup: ContactSetup;
  picked: HandPicked | null;
}

/** The file's, or null when it cannot be read. */
export function asContactsValues(value: unknown): ContactsValues | null {
  const stored = value as Record<string, unknown> | null;
  const setup = asContactSetup(stored?.setup);
  if (!setup) return null;
  const picked = stored?.picked as Record<string, unknown> | null | undefined;
  const readable = typeof picked?.id === 'string' && isWireInstant(picked.until);
  return { setup, picked: readable ? { id: picked.id as string, until: picked.until as string } : null };
}

/**
 * Who a client tells the user to call: whoever's hours these are, the lead (총괄) outside them, or whom a person chose.
 *
 * Note(yoochan.kim): a choice by hand lasts until the hours next change, so one forgotten never keeps a service's own
 * contact from coming on. Hours are church time, as a service's are.
 */
class Contacts {
  private timer: NodeJS.Timeout | null = null;
  private told: string;

  constructor(
    private values: ContactsValues,
    private readonly now: () => Date,
    private readonly keep: (values: ContactsValues) => void,
    private readonly changed: (onDuty: ContactOnDuty) => void,
  ) {
    this.told = JSON.stringify(this.onDuty());
  }

  start(): void {
    this.timer ??= setInterval(() => this.tell(), CONTACT_CONFIG.CHECK_INTERVAL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  setup(): ContactSetup {
    return this.values.setup;
  }

  onDuty(): ContactOnDuty {
    const now = this.now();
    const picked = this.values.picked;
    if (picked && formatInstant(now) < picked.until) {
      const person = this.person(picked.id);
      if (person) return { id: picked.id, ...person, chosen: { kind: 'hand', until: picked.until } };
    }
    const id = this.byHours(now);
    return { id, ...this.person(id)!, chosen: { kind: 'hours' } };
  }

  /** What the handshake carries, for a client that reads the contact only there. */
  contact(): Contact {
    const { name, phone } = this.onDuty();
    return { name, phone };
  }

  /** The caller tells the setup; a contact on duty it changes is told here. A choice by hand stands, to the new hours' next change. */
  save(setup: ContactSetup): void {
    const { id, chosen } = this.onDuty();
    this.set(setup, chosen.kind === 'hand' ? id : null);
  }

  /** False when there is nobody by that id to call. Choosing whoever the hours give puts them back in charge. */
  choose(id: string): boolean {
    if (!this.person(id)) return false;
    this.set(this.values.setup, id);
    return true;
  }

  private set(setup: ContactSetup, chosen: string | null): void {
    this.values = { setup, picked: null };
    const now = this.now();
    if (chosen !== null && this.person(chosen) && chosen !== this.byHours(now)) {
      this.values = { setup, picked: { id: chosen, until: formatInstant(this.nextChange(now)) } };
    }
    this.keep(this.values);
    this.tell();
  }

  private tell(): void {
    const onDuty = this.onDuty();
    const next = JSON.stringify(onDuty);
    if (next === this.told) return;
    this.told = next;
    log.info('contacts', null, 'Contact on duty', { role: onDuty.role, chosen: onDuty.chosen.kind });
    this.changed(onDuty);
  }

  /** Null for an id nobody has, or one whose person has not been given yet. */
  private person(id: string): { role: string; name: string; phone: string } | null {
    if (id === CONTACT_CONFIG.LEAD.ID) return { role: CONTACT_CONFIG.LEAD.ROLE, ...this.values.setup.lead };
    const found = this.values.setup.services.find((service) => service.id === id);
    if (!found || found.person.kind === 'unset') return null;
    return { role: found.role, name: found.person.name, phone: found.person.phone };
  }

  private byHours(now: Date): string {
    const at = weekSecond(now);
    return this.reachable().find((service) => inHours(service, at))?.id ?? CONTACT_CONFIG.LEAD.ID;
  }

  /** A person not given yet cannot be called, so the lead is through their hours. */
  private reachable(): ServiceContact[] {
    return this.values.setup.services.filter((service) => service.person.kind === 'known');
  }

  /** The next time anyone's hours open or close; with no hours at all, a week from now. */
  private nextChange(now: Date): Date {
    const at = weekSecond(now);
    const edges = this.reachable().flatMap((service) => spansOf(service).flatMap((span) => [span.from, span.until]));
    const aheadSec = Math.min(WEEK_SEC, ...edges.map((edge) => ((edge - at + 2 * WEEK_SEC - 1) % WEEK_SEC) + 1));
    // Note(yoochan.kim): added to the calendar day, so the milliseconds of now are dropped and the edge is exact.
    const next = new Date(now);
    next.setDate(next.getDate() + Math.floor(aheadSec / DAY_SEC));
    next.setSeconds(next.getSeconds() + (aheadSec % DAY_SEC), 0);
    return next;
  }
}

export default Contacts;
