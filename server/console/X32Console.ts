import osc from 'osc';
import { CONSOLE_CONFIG } from '../constants/consoleConfig.ts';
import type { ConsoleInputConfig } from '../constants/consoleConfig.ts';
import { faderFromDb, dbFromFader } from './faderLevel.ts';
import { log } from '../utils/logger.ts';
import type { ConsoleInput, ConsoleRead, LevelMeter } from '../protocol.ts';
import type { ConsoleDevice } from './ConsoleDevice.ts';
import type { DeskValue } from './desk.ts';
import { stripsOf } from './deskNames.ts';

const { UDPPort } = osc;

// Note(yoochan.kim): /xremote never sends current state, so the poll stays for initial values and liveness.
const POLL_MS = 2000;
// Note(yoochan.kim): an answer older than this no longer counts, so a desk gone quiet reads as unknown.
const STALE_MS = 7000;
// Note(yoochan.kim): /xremote expires after 10s, so it is renewed before that.
const XREMOTE_RENEW_MS = 5000;
// Note(yoochan.kim): when this server is the one changing something
const ECHO_POLL_MS = [120, 400];
// Note(yoochan.kim): UDP over Wi-Fi, so one lost question is asked again before the desk counts as gone.
const QUERY_WAIT_MS = 250;
const QUERY_ASKS = 3;
// Note(yoochan.kim): a value this soon after a question on its address is the answer, not something the desk pushed.
const ANSWER_MS = 1000;

const INPUTS = CONSOLE_CONFIG.INPUTS;
const METERS = CONSOLE_CONFIG.METERS;

/** One meter page asked for, the channels read off it, and who is listening. */
interface MeterWatch {
  readonly channels: readonly number[];
  readonly listeners: Set<(levels: readonly number[]) => void>;
  readonly renew: NodeJS.Timeout;
}
// Note(yoochan.kim): the reading follows each input's first channel; the rest are driven but do not answer for it.
const POLLED: readonly string[] = INPUTS.flatMap((input) => [
  input.CHANNELS[0]!.ON_ADDRESS,
  input.CHANNELS[0]!.FADER_ADDRESS,
]);

class X32Console implements ConsoleDevice {
  private readonly client: InstanceType<typeof UDPPort>;
  private readonly heard = new Map<string, { value: number; at: number }>();
  private readonly listeners: (() => void)[] = [];
  private readonly wireListeners: ((address: string, value: DeskValue, asked: boolean) => void)[] = [];
  private readonly sendListeners: ((address: string, value: DeskValue) => void)[] = [];
  private readonly waiting = new Map<string, ((value: DeskValue) => void)[]>();
  /** When each address was last asked about, so its answer is told apart from a push. */
  private readonly asked = new Map<string, number>();
  /** By the meter page's address, which is what its frames come back under. */
  private readonly meterWatches = new Map<string, MeterWatch>();
  private lastAnnounced = '';
  private lastNetworkError = '';

  constructor() {
    this.client = new UDPPort({
      localAddress: CONSOLE_CONFIG.NETWORK.LOCAL_ADDRESS,
      localPort: CONSOLE_CONFIG.NETWORK.LOCAL_PORT,
      remoteAddress: CONSOLE_CONFIG.NETWORK.REMOTE_ADDRESS,
      remotePort: CONSOLE_CONFIG.NETWORK.REMOTE_PORT,
      metadata: true
    });

    this.openPort();
  }

  private openPort(): void {
    this.client.open();
    this.client.on("ready", () => {
      log.info('x32Console', null, 'X32 console client is ready');
      this.lastAnnounced = JSON.stringify(this.read());
      this.subscribe();
      setInterval(() => this.subscribe(), XREMOTE_RENEW_MS);
      setInterval(() => this.poll(), POLL_MS);
    });
    // Note(yoochan.kim): without this, one EHOSTUNREACH from the poll kills the server; an absent desk is just unknown.
    this.client.on("error", (error) => {
      if (error.message === this.lastNetworkError) return;
      this.lastNetworkError = error.message;
      log.warn('x32Console', null, 'Console unreachable', { error: error.message });
    });
    this.client.on("message", (message) => {
      const arg = message.args[0];
      const value = arg?.value;
      const watch = this.meterWatches.get(message.address);
      if (arg?.type === 'b' && value instanceof Uint8Array && watch) {
        this.hearMeters(value, watch);
        return;
      }
      if (typeof value !== 'number') return;
      if (arg?.type === 'i' || arg?.type === 'f') this.hear(message.address, { type: arg.type, value });
      if (!POLLED.includes(message.address)) return;
      this.heard.set(message.address, { value, at: Date.now() });
      this.announceIfChanged();
    });
  }

  private subscribe(): void {
    this.client.send({ address: '/xremote' });
  }

  private poll(): void {
    for (const address of POLLED) this.ask(address);
    this.announceIfChanged();
  }

  read(): ConsoleInput[] {
    return INPUTS.map((input) => ({
      id: input.ID,
      label: input.LABEL,
      nominalDb: input.CHANNELS[0]!.FADER_DB,
      strips: stripsOf(input),
      adjustable: input.ADJUSTABLE,
      state: this.readInput(input),
    }));
  }

  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }

  query(address: string): Promise<DeskValue> {
    return new Promise((resolve, reject) => {
      let asks = 0;
      let timer: NodeJS.Timeout;
      const answered = (value: DeskValue): void => {
        clearTimeout(timer);
        resolve(value);
      };
      const ask = (): void => {
        if (asks === QUERY_ASKS) {
          const rest = (this.waiting.get(address) ?? []).filter((waiter) => waiter !== answered);
          if (rest.length > 0) this.waiting.set(address, rest);
          else this.waiting.delete(address);
          reject(new Error(`The desk did not answer for ${address}`));
          return;
        }
        asks += 1;
        this.ask(address);
        timer = setTimeout(ask, QUERY_WAIT_MS);
      };
      this.waiting.set(address, [...(this.waiting.get(address) ?? []), answered]);
      ask();
    });
  }

  async send(address: string, value: DeskValue): Promise<void> {
    this.client.send({ address, args: [{ type: value.type, value: value.value }] });
    for (const listener of this.sendListeners) listener(address, value);
  }

  onWire(listener: (address: string, value: DeskValue, asked: boolean) => void): void {
    this.wireListeners.push(listener);
  }

  onSend(listener: (address: string, value: DeskValue) => void): void {
    this.sendListeners.push(listener);
  }

  /** A question: the address alone, which the desk answers with what it holds. */
  private ask(address: string): void {
    this.asked.set(address, Date.now());
    this.client.send({ address });
  }

  watchMeters(meter: LevelMeter['kind'], listener: (levels: readonly number[]) => void): () => void {
    const page = meter === 'main' ? METERS.MAIN : METERS.OUTPUT;
    let watch = this.meterWatches.get(page.REQUEST);
    if (!watch) {
      const args = [{ type: 's', value: page.REQUEST }, ...page.ARGS.map((value) => ({ type: 'i', value }))];
      const ask = (): void => { this.client.send({ address: '/meters', args }); };
      ask();
      watch = { channels: page.CHANNELS, listeners: new Set(), renew: setInterval(ask, METERS.RENEW_MS) };
      this.meterWatches.set(page.REQUEST, watch);
    }
    const watching = watch;
    watching.listeners.add(listener);
    return () => {
      watching.listeners.delete(listener);
      if (watching.listeners.size > 0 || this.meterWatches.get(page.REQUEST) !== watching) return;
      clearInterval(watching.renew);
      this.meterWatches.delete(page.REQUEST);
    };
  }

  // Note(yoochan.kim): a meter blob is little-endian, unlike the rest of OSC, which is big-endian.
  private hearMeters(blob: Uint8Array, watch: MeterWatch): void {
    const data = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    if (data.byteLength < 4) return;
    const count = data.getInt32(0, true);
    const levels: number[] = [];
    for (const index of watch.channels) {
      if (index >= count || 4 + (index + 1) * 4 > data.byteLength) return;
      levels.push(data.getFloat32(4 + index * 4, true));
    }
    for (const listener of watch.listeners) listener(levels);
  }

  private hear(address: string, value: DeskValue): void {
    const waiters = this.waiting.get(address);
    if (waiters) {
      this.waiting.delete(address);
      for (const waiter of waiters) waiter(value);
    }
    const askedAt = this.asked.get(address);
    const asked = askedAt !== undefined && Date.now() - askedAt <= ANSWER_MS;
    if (asked) this.asked.delete(address);
    for (const listener of this.wireListeners) listener(address, value, asked);
  }

  private freshValue(address: string): number | undefined {
    const heard = this.heard.get(address);
    return heard && Date.now() - heard.at <= STALE_MS ? heard.value : undefined;
  }

  private readInput(input: ConsoleInputConfig): ConsoleRead {
    const first = input.CHANNELS[0]!;
    const on = this.freshValue(first.ON_ADDRESS);
    const fader = this.freshValue(first.FADER_ADDRESS);
    if (on === undefined || fader === undefined) return { kind: 'unknown' };
    // Note(yoochan.kim): rounded so float noise is not a state change
    const level = Math.round(fader * 1000) / 1000;
    return { kind: 'read', on: on === CONSOLE_CONFIG.OSC_VALUES.UNMUTE, db: dbFromFader(level) };
  }

  private announceIfChanged(): void {
    const now = JSON.stringify(this.read());
    if (now === this.lastAnnounced) return;
    this.lastAnnounced = now;
    for (const listener of this.listeners) listener();
  }

  // Note(yoochan.kim): floats, as osc.js sent bare numbers before typed OSC, so the desk gets what it always has.
  private sendOscCommand(address: string, args: number): Promise<void> {
    return new Promise((resolve) => {
      this.client.send({
        address: address,
        args: [{ type: 'f', value: args }]
      });
      for (const listener of this.sendListeners) listener(address, { type: 'f', value: args });
      resolve();
    });
  }

  async enable(inputId: string): Promise<void> {
    const input = INPUTS.find((candidate) => candidate.ID === inputId);
    if (!input) throw new Error(`No console input '${inputId}'`);

    const { UNMUTE } = CONSOLE_CONFIG.OSC_VALUES;
    for (const channel of input.CHANNELS) await this.sendOscCommand(channel.ON_ADDRESS, UNMUTE);
    // Note(yoochan.kim): an input a person sets the level of comes back on at the level they left it.
    if (!input.ADJUSTABLE) {
      for (const channel of input.CHANNELS) await this.sendOscCommand(channel.FADER_ADDRESS, faderFromDb(channel.FADER_DB));
    }

    this.echoPoll();
  }

  async setLevel(inputId: string, db: number): Promise<void> {
    const input = INPUTS.find((candidate) => candidate.ID === inputId);
    if (!input) throw new Error(`No console input '${inputId}'`);

    const first = input.CHANNELS[0]!.FADER_DB;
    for (const channel of input.CHANNELS) await this.sendOscCommand(channel.FADER_ADDRESS, faderFromDb(db + channel.FADER_DB - first));
    this.echoPoll();
  }

  async initialize(): Promise<void> {
    const { MUTE_GROUP_ADDRESS, MUTE_GROUP_RELEASED, MATRIX, MAIN } = CONSOLE_CONFIG.INITIALIZE;

    const { UNMUTE: OPEN, MUTE: CLOSED } = CONSOLE_CONFIG.OSC_VALUES;
    // Note(yoochan.kim): closed before anything opens, the mute first so its fader coming down is not heard.
    for (const input of INPUTS.filter((candidate) => !candidate.AT_SERVICE_START)) {
      for (const channel of input.CHANNELS) await this.sendOscCommand(channel.ON_ADDRESS, CLOSED);
      for (const channel of input.CHANNELS) await this.sendOscCommand(channel.FADER_ADDRESS, faderFromDb(-90));
    }
    for (const input of INPUTS.filter((candidate) => candidate.AT_SERVICE_START)) await this.enable(input.ID);
    await this.sendOscCommand(MUTE_GROUP_ADDRESS, MUTE_GROUP_RELEASED);
    // Note(yoochan.kim): level first, then open: a master unmuted at an old level is a room hearing that level.
    await this.sendOscCommand(MATRIX.ADDRESS, faderFromDb(MATRIX.DB));
    await this.sendOscCommand(MATRIX.ON_ADDRESS, OPEN);

    // Note(yoochan.kim): main last and late: raised before the matrix has come down, the room hears everything at once.
    await new Promise((resolve) => setTimeout(resolve, MAIN.DELAY_MS));
    await this.sendOscCommand(MAIN.ADDRESS, faderFromDb(MAIN.DB));
    await this.sendOscCommand(MAIN.ON_ADDRESS, OPEN);

    log.info('x32Console', null, 'Console initialized', {
      matrixDb: MATRIX.DB,
      mainDb: MAIN.DB,
    });
    this.echoPoll();
  }

  // Note(yoochan.kim): the desk never echoes our own writes, so the press would look missed; ask now and once applied.
  private echoPoll(): void {
    this.poll();
    for (const delayMs of ECHO_POLL_MS) setTimeout(() => this.poll(), delayMs);
  }
}

export default X32Console;
