import type { Contact, ContactHours, ContactPerson, ContactSetup, ServiceContact } from '../protocol.ts';
import { CONTACT_CONFIG } from '../constants/contactConfig.ts';
import { WEEKDAY_KEYS, isClock, secondsOf } from '../schedule/Schedule.ts';

export const DAY_SEC = 86_400;
export const WEEK_SEC = 7 * DAY_SEC;

const PHONE = /^[0-9+() -]+$/;

/** Seconds since Monday began; one past Sunday's midnight runs on past the week. */
interface Span {
  from: number;
  until: number;
}

export function weekSecond(at: Date): number {
  // Note(yoochan.kim): getDay() counts Sunday first; the week here starts on Monday.
  return ((at.getDay() + 6) % 7) * DAY_SEC + at.getHours() * 3600 + at.getMinutes() * 60 + at.getSeconds();
}

export function spansOf(service: { hours: ContactHours[] }): Span[] {
  return service.hours.map(({ weekday, from, until }) => {
    const day = WEEKDAY_KEYS.indexOf(weekday as typeof WEEKDAY_KEYS[number]) * DAY_SEC;
    const [opens, closes] = [secondsOf(from), secondsOf(until)];
    return { from: day + opens, until: day + closes + (closes <= opens ? DAY_SEC : 0) };
  });
}

export function inHours(service: { hours: ContactHours[] }, at: number): boolean {
  return spansOf(service).some((span) => [at, at + WEEK_SEC].some((second) => second >= span.from && second < span.until));
}

/** Null when it is not one an admin may keep: two people at one time, two of one role, or a field left out. */
export function asContactSetup(value: unknown): ContactSetup | null {
  const setup = value as Record<string, unknown> | null | undefined;
  const lead = asContact(setup?.lead);
  if (!lead || !Array.isArray(setup?.services) || setup.services.length > CONTACT_CONFIG.MAX_SERVICES) return null;

  const services = setup.services.map(asService);
  if (!services.every((service) => service !== null)) return null;
  const ids = [CONTACT_CONFIG.LEAD.ID, ...services.map((service) => service.id)];
  const roles = [CONTACT_CONFIG.LEAD.ROLE, ...services.map((service) => service.role)];
  if (new Set(ids).size !== ids.length || new Set(roles).size !== roles.length) return null;
  if (overlap(services.flatMap(spansOf))) return null;
  return { lead, services };
}

function overlap(spans: Span[]): boolean {
  const meets = (a: Span, b: Span): boolean => a.from < b.until && b.from < a.until;
  const nextWeek = (span: Span): Span => ({ from: span.from + WEEK_SEC, until: span.until + WEEK_SEC });
  return spans.some((a, i) => spans.slice(i + 1).some((b) => meets(a, b) || meets(nextWeek(a), b) || meets(a, nextWeek(b))));
}

function asService(value: unknown): ServiceContact | null {
  const service = value as Record<string, unknown> | null;
  const id = asText(service?.id, CONTACT_CONFIG.MAX_ID);
  const role = asText(service?.role, CONTACT_CONFIG.MAX_NAME);
  const person = asPerson(service?.person);
  if (!id || !role || !person || !Array.isArray(service?.hours) || service.hours.length > CONTACT_CONFIG.MAX_HOURS) return null;
  const hours = service.hours.map(asHours);
  return hours.every((each) => each !== null) ? { id, role, person, hours } : null;
}

function asPerson(value: unknown): ContactPerson | null {
  if ((value as Record<string, unknown> | null)?.kind === 'unset') return { kind: 'unset' };
  if ((value as Record<string, unknown> | null)?.kind !== 'known') return null;
  const contact = asContact(value);
  return contact && { kind: 'known', ...contact };
}

function asContact(value: unknown): Contact | null {
  const contact = value as Record<string, unknown> | null | undefined;
  const name = asText(contact?.name, CONTACT_CONFIG.MAX_NAME);
  const phone = asText(contact?.phone, CONTACT_CONFIG.MAX_PHONE);
  return name && phone && PHONE.test(phone) && /\d/.test(phone) ? { name, phone } : null;
}

function asHours(value: unknown): ContactHours | null {
  const hours = value as Record<string, unknown> | null;
  const { weekday, from, until } = hours ?? {};
  if (typeof weekday !== 'string' || !WEEKDAY_KEYS.includes(weekday as typeof WEEKDAY_KEYS[number])) return null;
  if (!isClock(from) || !isClock(until) || secondsOf(from) === secondsOf(until)) return null;
  return { weekday, from, until };
}

function asText(value: unknown, max: number): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length > 0 && text.length <= max ? text : null;
}
