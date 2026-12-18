import { requireEnv, requireIntEnv } from '../utils/env.ts';
import { auxin, bus, dcasOf, fader, mainSend, mainSt, monoSend, mtx, muteGroupsOf, off, on, sendOff, sendOn } from '../console/desk.ts';
import type { DeskChange } from '../console/desk.ts';

/** The music player's input, a linked pair, and AuxMix, the bus the band hears on their P16s. */
const MUSIC_PLAYER = [auxin(5), auxin(6)] as const;
const AUX_MIX = bus(8);
const upTo = (count: number): number[] => Array.from({ length: count }, (_, i) => i + 1);

export interface ConsoleChannel {
  ON_ADDRESS: string;
  FADER_ADDRESS: string;
  /** In decibels, as the desk shows it; faderLevel.ts works out the wire's 0..1 number. */
  FADER_DB: number;
}

export interface ConsoleInputConfig {
  ID: string;
  LABEL: string;
  /** Switching on drives every channel; the reading follows the first, which answers for the whole input. */
  CHANNELS: readonly ConsoleChannel[];
  /** A person may set its level (setConsoleInputLevel), each channel kept at its own distance from the first. */
  ADJUSTABLE: boolean;
  /** Switched on and put back to its level by x32 초기화 (initializeConsole). */
  AT_SERVICE_START: boolean;
}

export const CONSOLE_CONFIG = {
  // Note(yoochan.kim): the X32's address and port are per deployment, so required env; the local bind stays fixed.
  NETWORK: {
    LOCAL_ADDRESS: "0.0.0.0",
    LOCAL_PORT: 0,
    REMOTE_ADDRESS: requireEnv('X32_REMOTE_ADDRESS'),
    REMOTE_PORT: requireIntEnv('X32_REMOTE_PORT')
  },

  OSC_VALUES: {
    UNMUTE: 1,
    MUTE: 0
  },

  // Note(yoochan.kim): facts about the building, in display order, sent to clients so a change needs no app release.
  INPUTS: [
    {
      ID: 'aux',
      LABEL: '음악 재생기',
      CHANNELS: [
        { ON_ADDRESS: "/auxin/05/mix/on", FADER_ADDRESS: "/auxin/05/mix/fader", FADER_DB: 0.0 }
      ],
      ADJUSTABLE: false,
      AT_SERVICE_START: true,
    },
    {
      ID: 'mic',
      LABEL: '목사님 마이크',
      CHANNELS: [
        { ON_ADDRESS: "/ch/01/mix/on", FADER_ADDRESS: "/ch/01/mix/fader", FADER_DB: -2.5 },
        { ON_ADDRESS: "/ch/02/mix/on", FADER_ADDRESS: "/ch/02/mix/fader", FADER_DB: 3.5 }
      ],
      ADJUSTABLE: false,
      AT_SERVICE_START: true,
    },
    {
      ID: 'ext',
      LABEL: '외부입력',
      // Note(yoochan.kim): both written, which is right whether or not the room has 3/4 linked; 0 dB is where the room keeps it (the user, 2026-12-18).
      CHANNELS: [
        { ON_ADDRESS: "/auxin/03/mix/on", FADER_ADDRESS: "/auxin/03/mix/fader", FADER_DB: 0.0 },
        { ON_ADDRESS: "/auxin/04/mix/on", FADER_ADDRESS: "/auxin/04/mix/fader", FADER_DB: 0.0 }
      ],
      ADJUSTABLE: true,
      // Note(yoochan.kim): x32 초기화 stays as it was (the user's ask was a volume, 2026-12-18).
      AT_SERVICE_START: false,
    }
  ] as const satisfies readonly ConsoleInputConfig[],

  /** Service start: inputs up, mute group 1 released, masters unmuted at the room's levels, each levelled first. */
  INITIALIZE: {
    MUTE_GROUP_ADDRESS: "/config/mute/1",
    MUTE_GROUP_RELEASED: 0,
    // Note(yoochan.kim): in dB, as the desk shows them and anyone would check them against.
    MATRIX: { ADDRESS: "/mtx/01/mix/fader", ON_ADDRESS: "/mtx/01/mix/on", DB: -9.0 },
    // Note(yoochan.kim): waits for the matrix (often near +10 dB) to land; raised first, the room hears all at once.
    MAIN: { ADDRESS: "/main/st/mix/fader", ON_ADDRESS: "/main/st/mix/on", DB: 0.7, DELAY_MS: 500 }
  },

  // Note(yoochan.kim): the room's own names for strips, which a person at the desk knows them by; the rest go by the desk's.
  STRIP_NAMES: { [AUX_MIX]: "AuxMix" } as Readonly<Record<string, string>>,

  /** The desk's record: every value it reports and every value sent to it, a file a day. */
  RECORD: {
    // Note(yoochan.kim): the user's figure (2026-12-18, "30일 정도"); older days' files are deleted.
    KEEP_DAYS: 30,
    // Note(yoochan.kim): a hand's drag is one line, closed once the fader rests this long, as a volume drag is in the log.
    FOLD_QUIET_MS: 700,
    // Note(yoochan.kim): the desk answers a read just after a change with the old value, so that is not a hand.
    OWN_ECHO_MS: 1500,
  },

  HOLD: {
    // Note(yoochan.kim): counts once read back; the first miss is the desk still applying it, later misses resend.
    CONFIRM_ATTEMPTS: 5,
    CONFIRM_GAP_MS: 50,
    // Note(yoochan.kim): a put-back is retried until it lands, as the desk may be off until the next service.
    RESTORE_RETRY_MS: 5000
  },

  /** Band-only countdown: closed from the output end, opened from the source with AuxMix last, put back in reverse. */
  BAND_ONLY: {
    // Note(yoochan.kim): off whatever they were, so a send raised since can't carry it; output 8 (AuxMix) has no wire.
    BLOCK: [
      ...upTo(6).map((n) => sendOff(AUX_MIX, mtx(n))),
      mainSend(AUX_MIX, false),
      monoSend(AUX_MIX, false),
      ...MUSIC_PLAYER.flatMap((strip) => [mainSend(strip, false), monoSend(strip, false)]),
      ...MUSIC_PLAYER.flatMap((strip) => upTo(16).filter((n) => bus(n) !== AUX_MIX).map((n) => sendOff(strip, bus(n)))),
    ] satisfies DeskChange[],
    OPEN: [
      // Note(yoochan.kim): out of every mute group and DCA: one engaged or pulled down would silence the band's count.
      ...MUSIC_PLAYER.flatMap((strip) => [muteGroupsOf(strip, []), dcasOf(strip, []), on(strip)]),
      ...MUSIC_PLAYER.flatMap((strip) => [fader(strip, 0), sendOn(strip, AUX_MIX)]),
      // Note(yoochan.kim): P16 15 takes AuxMix before its fader but after its mute (PRE+M), so AuxMix must be on.
      on(AUX_MIX),
    ] satisfies DeskChange[],
  },

  /** Measuring the music player's output: every way out shut, then the strip muted too, put back in reverse. */
  MEASURE_OUTPUT: [
    // Note(yoochan.kim): every send off whatever its tap, the room first, since a bus may take it before the mute.
    ...MUSIC_PLAYER.flatMap((strip) => [mainSend(strip, false), monoSend(strip, false)]),
    ...MUSIC_PLAYER.flatMap((strip) => upTo(16).map((n) => sendOff(strip, bus(n)))),
    // Note(yoochan.kim): the meter is read before the mute (read on the desk 2026-11-06), so the strip stays muted.
    ...MUSIC_PLAYER.map((strip) => off(strip)),
  ] satisfies DeskChange[],

  /** Measuring the main with the room spared: the main switched off while it runs, put back after. */
  MEASURE_MAIN_MUTED: [off(mainSt)] satisfies DeskChange[],

  // Note(yoochan.kim): read on the desk: a strip's pre-fade meter moves while it is muted, its post-fade one does not.
  METERS: {
    // Note(yoochan.kim): /meters/0 is 32 channels, then the 8 aux ins; 36 and 37 are aux in 5 and 6, pre-fade.
    OUTPUT: { REQUEST: "/meters/0", ARGS: [], CHANNELS: [36, 37], GAIN: null },
    // Note(yoochan.kim): /meters/6 70 is the main LR strip, pre-fade first; plus the main fader, it is the main meter.
    MAIN: { REQUEST: "/meters/6", ARGS: [70], CHANNELS: [0], GAIN: "/main/st/mix/fader" },
    // Note(yoochan.kim): a request brings frames for 10s, so it is renewed before that runs out.
    RENEW_MS: 5000
  }
} as const;
