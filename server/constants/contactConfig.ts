import type { Contact, ServiceContact } from '../protocol.ts';

export const CONTACT_CONFIG = {
  /** Always there, and on duty whenever nobody else is */
  LEAD: { ID: 'lead', ROLE: '총괄' },
  MAX_SERVICES: 20,
  MAX_HOURS: 14,
  MAX_ID: 64,
  MAX_NAME: 20,
  MAX_PHONE: 20,
  CHECK_INTERVAL_MS: 1_000,
} as const;

/** The three services and their hours as the user gave them (2026-12-27), who they are still to be typed in. */
const FIRST_SERVICES: readonly ServiceContact[] = [
  { id: 'wed', role: '수요예배', person: { kind: 'unset' }, hours: [{ weekday: 'wed', from: '19:00', until: '21:30' }] },
  { id: 'fri', role: '금요예배', person: { kind: 'unset' }, hours: [{ weekday: 'fri', from: '19:30', until: '23:30' }] },
  { id: 'sun', role: '주일예배', person: { kind: 'unset' }, hours: [{ weekday: 'sun', from: '10:00', until: '13:30' }] },
];

/** What a server starts with before anybody has set its contacts. */
export function firstContacts(lead: Contact): { lead: Contact; services: ServiceContact[] } {
  return { lead: { ...lead }, services: FIRST_SERVICES.map((service) => ({ ...service, hours: service.hours.map((hours) => ({ ...hours })) })) };
}
