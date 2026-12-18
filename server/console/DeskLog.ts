import fs from 'node:fs';
import path from 'node:path';
import { log, timestamp } from '../utils/logger.ts';
import { errorMessage } from '../utils/errors.ts';
import type { ConsoleDevice } from './ConsoleDevice.ts';
import { deskAddress, sameValue } from './desk.ts';
import type { DeskValue } from './desk.ts';
import { deskSetting } from './deskNames.ts';
import { dbFromFader } from './faderLevel.ts';
import { currentActor } from './deskActor.ts';
import type { DeskActor } from './deskActor.ts';

export interface RecordTiming {
  /** Days kept, today included; older days' files are deleted */
  readonly KEEP_DAYS: number;
  /** A level moved in a run, by a hand or through the server, is one line, closed once it rests this long */
  readonly FOLD_QUIET_MS: number;
  /** After the server sends, the old value read back this soon is the desk still applying it */
  readonly OWN_ECHO_MS: number;
}

/** A switch on or off, a level in dB (−90 is the bottom, −∞ on the desk), groups by number, or the number itself. */
export type Shown = boolean | number | number[];

/** One line of the record. Times are standard time, as the server's log is. */
export type DeskRecordLine =
  | { readonly at: string; readonly by: 'state'; readonly answering: boolean }
  | {
      readonly at: string;
      /** desk: the desk reported it unasked or changed; the rest: the server, and for whom */
      readonly by: 'desk' | 'server' | DeskActor['by'];
      readonly address: string;
      /** The X32's own names, as deskNames gives them; an address it has no words for is its own strip */
      readonly strip: string;
      readonly setting: string;
      readonly kind: 'switch' | 'level' | 'groups' | 'value';
      /** Missing when the record had not heard the address before */
      readonly from?: Shown;
      readonly to: Shown;
      /** A drag, from its first step to its last */
      readonly overMs?: number;
      /** A hold putting back what it changed */
      readonly restore?: true;
      /** The client whose write or command it was, by the name it gave at hello */
      readonly client?: string;
    };

type Change = Extract<DeskRecordLine, { address: string }>;

/** A level still moving, whoever moves it: written once it rests, or before any other line. */
interface Fold {
  readonly by: Change['by'];
  readonly client: string | undefined;
  readonly restore: boolean;
  readonly address: string;
  readonly from: DeskValue | undefined;
  to: DeskValue;
  readonly startAt: number;
  lastAt: number;
  timer: NodeJS.Timeout;
}

const FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function shown(address: string, value: DeskValue): { kind: Change['kind']; value: Shown } {
  const known = deskAddress(address);
  if (known?.kind === 'switch') return { kind: 'switch', value: value.value !== 0 };
  if (known?.kind === 'level') return { kind: 'level', value: dbFromFader(value.value) };
  if (known?.kind === 'groups') {
    const groups = Array.from({ length: known.count }, (_, i) => i + 1).filter((group) => (value.value & (1 << (group - 1))) !== 0);
    return { kind: 'groups', value: groups };
  }
  return { kind: 'value', value: value.value };
}

/**
 * Everything the desk reports and everything the server sends it, a line per change,
 * a file a day in `dir`, the oldest deleted past KEEP_DAYS (the user, 2026-12-18:
 * "서버가 켜져있는동안 모든 x32로그를 수집").
 *
 * Note(yoochan.kim): best-effort, like the state file: a record that cannot be
 * written is logged once and never stops the desk being driven.
 */
class DeskLog {
  /** What each address last held, as heard or sent */
  private readonly known = new Map<string, DeskValue>();
  /** The server's own sends, so the old value read back right after one is not a hand */
  private readonly echoes = new Map<string, { old: DeskValue | undefined; until: number }>();
  private readonly folds = new Map<string, Fold>();
  private answering: boolean | undefined;
  private day = '';
  private failed = false;

  constructor(
    private readonly desk: ConsoleDevice,
    private readonly dir: string,
    private readonly timing: RecordTiming,
  ) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch (error) {
      log.warn('deskLog', null, 'Cannot make the desk record folder', { dir, error: errorMessage(error) });
    }
    desk.onWire((address, value, asked) => this.heard(address, value, asked));
    desk.onSend((address, value) => this.sent(address, value));
    desk.onChange(() => this.checkAnswering());
    this.checkAnswering();
  }

  private heard(address: string, value: DeskValue, asked: boolean): void {
    const now = Date.now();
    const echo = this.echoes.get(address);
    if (echo && now <= echo.until && echo.old !== undefined && sameValue(echo.old, value)) return;
    const before = this.known.get(address);
    this.known.set(address, value);
    // Note(yoochan.kim): the first answer to a question is where the desk was, not a change; a push is one.
    if (before === undefined ? asked : sameValue(before, value)) return;

    if (value.type === 'f') {
      this.fold('desk', undefined, false, address, before, value, now);
      return;
    }
    const at = new Date(now);
    this.write(this.change('desk', address, before, value, at), at);
  }

  private sent(address: string, value: DeskValue): void {
    const now = Date.now();
    const before = this.known.get(address);
    this.known.set(address, value);
    this.echoes.set(address, { old: before, until: now + this.timing.OWN_ECHO_MS });
    // Note(yoochan.kim): a resend, or a value the desk already held, changes nothing worth a line.
    if (before !== undefined && sameValue(before, value)) return;

    // Note(yoochan.kim): one rule for every sender (the user, 2026-12-18: "특수기능이 아니라 일반적인 모든 방법에"): who is
    // whoever acts, a level folds as a hand's does, whatever moved it.
    const actor = currentActor();
    const by = actor?.by ?? 'server';
    const client = actor !== undefined && 'client' in actor ? actor.client : undefined;
    const restore = actor !== undefined && 'restore' in actor && actor.restore;
    if (value.type === 'f') {
      this.fold(by, client, restore, address, before, value, now);
      return;
    }
    const at = new Date(now);
    this.write({ ...this.change(by, address, before, value, at), ...this.whose(client, restore) }, at);
  }

  private whose(client: string | undefined, restore: boolean): Pick<Change, 'client' | 'restore'> {
    return { ...(client === undefined ? {} : { client }), ...(restore ? { restore: true as const } : {}) };
  }

  private checkAnswering(): void {
    const answering = this.desk.read().some((input) => input.state.kind === 'read');
    if (answering === this.answering) return;
    const first = this.answering === undefined;
    this.answering = answering;
    // Note(yoochan.kim): every input starts unknown, so a server starting is not the desk falling silent.
    if (first && !answering) return;
    const at = new Date();
    this.write({ at: timestamp(at), by: 'state', answering }, at);
  }

  private fold(
    by: Fold['by'], client: string | undefined, restore: boolean, address: string, before: DeskValue | undefined, value: DeskValue, now: number,
  ): void {
    const open = this.folds.get(address);
    if (open && open.by === by && open.client === client && open.restore === restore && now - open.lastAt <= this.timing.FOLD_QUIET_MS) {
      open.to = value;
      open.lastAt = now;
      open.timer.refresh();
      return;
    }
    if (open) this.close(open);
    const timer = setTimeout(() => this.close(this.folds.get(address)!), this.timing.FOLD_QUIET_MS);
    timer.unref();
    this.folds.set(address, { by, client, restore, address, from: before, to: value, startAt: now, lastAt: now, timer });
  }

  /** Writes a drag as one line, stamped with its last step, as the log writes a volume drag. */
  private close(fold: Fold): void {
    clearTimeout(fold.timer);
    this.folds.delete(fold.address);
    // Note(yoochan.kim): a drag that came to rest where it began changed nothing on the desk.
    if (fold.from !== undefined && sameValue(fold.from, fold.to)) return;
    const overMs = fold.lastAt - fold.startAt;
    const line = this.change(fold.by, fold.address, fold.from, fold.to, new Date(fold.lastAt));
    this.append({ ...line, ...this.whose(fold.client, fold.restore), ...(overMs > 0 ? { overMs } : {}) }, new Date(fold.lastAt));
  }

  private change(by: Change['by'], address: string, before: DeskValue | undefined, value: DeskValue, at: Date): Change {
    const { strip, setting } = deskSetting(address);
    const to = shown(address, value);
    return {
      at: timestamp(at),
      by,
      address,
      strip,
      setting,
      kind: to.kind,
      ...(before === undefined ? {} : { from: shown(address, before).value }),
      to: to.value,
    };
  }

  /** A drag still moving is written first, so the file stays in the order things happened. */
  private write(line: DeskRecordLine, at: Date): void {
    for (const fold of [...this.folds.values()]) this.close(fold);
    this.append(line, at);
  }

  private append(line: DeskRecordLine, at: Date): void {
    const day = timestamp(at).slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.prune(at);
    }
    try {
      fs.appendFileSync(path.join(this.dir, `${day}.jsonl`), `${JSON.stringify(line)}\n`, 'utf8');
      this.failed = false;
    } catch (error) {
      if (!this.failed) log.warn('deskLog', null, 'Cannot write the desk record', { dir: this.dir, error: errorMessage(error) });
      this.failed = true;
    }
  }

  /** Deletes every day older than KEEP_DAYS, today counted as one. */
  private prune(now: Date): void {
    const oldest = timestamp(new Date(now.getTime() - (this.timing.KEEP_DAYS - 1) * DAY_MS)).slice(0, 10);
    try {
      for (const name of fs.readdirSync(this.dir)) {
        const day = FILE.exec(name)?.[1];
        if (day !== undefined && day < oldest) fs.rmSync(path.join(this.dir, name), { force: true });
      }
    } catch (error) {
      log.warn('deskLog', null, 'Cannot clear old days from the desk record', { dir: this.dir, error: errorMessage(error) });
    }
  }
}

export default DeskLog;
