import { CONSOLE_CONFIG, MUSIC_PLAYER } from '../constants/consoleConfig.ts';
import type { CountdownBus } from '../protocol.ts';
import { bus, dcasOf, fader, mainSend, monoSend, mtx, muteGroupsOf, on, sendLevel, sendOff, sendOn } from './desk.ts';
import type { DeskChange } from './desk.ts';
import { deskSetting } from './deskNames.ts';

const upTo = (count: number): number[] => Array.from({ length: count }, (_, i) => i + 1);

/** The desk for a countdown heard only on these buses: closed from the output end, opened from the source with the buses last. */
export function countdownDesk(buses: readonly number[]): { block: DeskChange[]; open: DeskChange[] } {
  const heard = buses.map(bus);
  return {
    // Note(yoochan.kim): off whatever they were, so a send raised since can't carry it; output 8 (AuxMix) has no wire.
    block: [
      ...heard.flatMap((to) => [...upTo(6).map((n) => sendOff(to, mtx(n))), mainSend(to, false), monoSend(to, false)]),
      ...MUSIC_PLAYER.flatMap((strip) => [mainSend(strip, false), monoSend(strip, false)]),
      ...MUSIC_PLAYER.flatMap((strip) => upTo(16).filter((n) => !buses.includes(n)).map((n) => sendOff(strip, bus(n)))),
    ],
    open: [
      // Note(yoochan.kim): out of every mute group and DCA: one engaged or pulled down would silence the band's count.
      ...MUSIC_PLAYER.flatMap((strip) => [muteGroupsOf(strip, []), dcasOf(strip, []), on(strip)]),
      ...MUSIC_PLAYER.flatMap((strip) => [
        fader(strip, 0),
        ...heard.flatMap((to) => [sendLevel(strip, to, CONSOLE_CONFIG.COUNTDOWN.SEND_DB), sendOn(strip, to)]),
      ]),
      // Note(yoochan.kim): P16 15 takes AuxMix before its fader but after its mute (PRE+M), so AuxMix must be on.
      ...heard.map((to) => on(to)),
    ],
  };
}

/** The buses a countdown may go to, by the room's names, and which it goes to now. */
export function countdownBuses(chosen: readonly number[]): CountdownBus[] {
  return CONSOLE_CONFIG.COUNTDOWN.BUSES.map((n) => ({ bus: n, label: deskSetting(bus(n)).strip, on: chosen.includes(n) }));
}

/** Buses as the wire and the state file carry them: at least one, each offered and named once. Null for anything else. */
export function asCountdownBuses(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0 || new Set(value).size !== value.length) return null;
  if (!value.every((n) => CONSOLE_CONFIG.COUNTDOWN.BUSES.includes(n))) return null;
  return [...value].sort((a, b) => a - b);
}
