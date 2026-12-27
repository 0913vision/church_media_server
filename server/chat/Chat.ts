import fs from 'node:fs';
import path from 'node:path';
import type { ChatMessage, ChatThread } from '../protocol.ts';
import { CHAT_CONFIG } from '../constants/chatConfig.ts';
import { errorMessage } from '../utils/errors.ts';
import { formatInstant, isWireInstant } from '../utils/instant.ts';
import { log } from '../utils/logger.ts';

/** A message as a client sends it: the id is the client's own, so one sent twice over a bad connection is kept once. */
export interface Draft {
  id: string;
  text: string;
}

/**
 * What each device and the broadcast room have written to each other, one thread per device, kept in a file of its own.
 *
 * Note(yoochan.kim): who may see a thread is decided where it is sent (chatTo.ts), never here.
 */
class Chat {
  private threads: ChatThread[];

  constructor(private readonly filePath: string, private readonly now: () => Date) {
    this.threads = this.load();
    this.trim();
  }

  /** Every thread, the one written in last first. */
  list(): ChatThread[] {
    this.trim();
    return this.threads
      .map((thread) => ({ ...thread, messages: thread.messages.map((message) => ({ ...message })) }))
      .sort((a, b) => b.messages.at(-1)!.at.localeCompare(a.messages.at(-1)!.at));
  }

  messagesOf(device: string): ChatMessage[] {
    return this.list().find((thread) => thread.device === device)?.messages ?? [];
  }

  fromDevice(device: { id: string; name: string }, draft: Draft): void {
    this.add(device, { from: 'device', ...draft, at: formatInstant(this.now()), confirmed: false });
  }

  /** Note(yoochan.kim): an answer counts as having read what it answers. */
  fromRoom(device: { id: string; name: string }, draft: Draft): void {
    this.confirm(device.id, 'device', () => true);
    this.add(device, { from: 'room', ...draft, at: formatInstant(this.now()), confirmed: false });
  }

  /** Confirms what one side wrote, up to the message the other read last. False when that one is not in the thread. */
  confirmUpTo(device: string, from: ChatMessage['from'], id: string): boolean {
    const messages = this.threads.find((thread) => thread.device === device)?.messages ?? [];
    const last = messages.findIndex((message) => message.from === from && message.id === id);
    if (last < 0) return false;
    this.confirm(device, from, (index) => index <= last);
    this.save();
    return true;
  }

  /** Takes a chat off the dashboard, confirming nothing. False when the message named last on it is not in the thread. */
  dismissUpTo(device: string, id: string): boolean {
    const thread = this.threads.find((known) => known.device === device);
    const last = thread?.messages.findIndex((message) => message.id === id) ?? -1;
    if (!thread || last < 0) return false;
    // Note(yoochan.kim): one written as × was pressed has not been seen, so the chat stays on.
    if (thread.messages.slice(last + 1).some((message) => message.from === 'device')) return true;
    thread.offDashboard = true;
    this.save();
    return true;
  }

  private confirm(device: string, from: ChatMessage['from'], seen: (index: number) => boolean): void {
    this.threads.find((thread) => thread.device === device)?.messages.forEach((message, index) => {
      if (message.from === from && seen(index)) message.confirmed = true;
    });
  }

  private add(device: { id: string; name: string }, message: ChatMessage): void {
    let thread = this.threads.find((known) => known.device === device.id);
    if (!thread) {
      thread = { device: device.id, name: device.name, offDashboard: false, messages: [] };
      this.threads.push(thread);
    }
    thread.name = device.name;
    if (!thread.messages.some((known) => known.from === message.from && known.id === message.id)) {
      thread.messages.push(message);
      if (message.from === 'device') thread.offDashboard = false;
    }
    this.trim();
    this.save();
  }

  private trim(): void {
    const oldest = new Date(this.now());
    oldest.setDate(oldest.getDate() - CHAT_CONFIG.KEEP_DAYS);
    const since = formatInstant(oldest);
    for (const thread of this.threads) {
      thread.messages = thread.messages.filter((message) => message.at >= since).slice(-CHAT_CONFIG.MAX_PER_DEVICE);
    }
    this.threads = this.threads.filter((thread) => thread.messages.length > 0);
  }

  private load(): ChatThread[] {
    if (!fs.existsSync(this.filePath)) return [];
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (Array.isArray(parsed) && parsed.every(isThread)) {
        // Note(yoochan.kim): an older file says neither what is off the dashboard nor what a device has read.
        return parsed.map((thread) => ({
          ...thread,
          offDashboard: thread.offDashboard === true,
          messages: thread.messages.map((message) => ({ ...message, confirmed: message.confirmed === true })),
        }));
      }
      throw new Error('not a list of threads');
    } catch (error) {
      // Note(yoochan.kim): set aside rather than written over, and never a reason to stop the music.
      log.error('chat', null, 'Chat file unreadable; set aside and started afresh', { filePath: this.filePath, error: errorMessage(error) });
      this.setAside();
      return [];
    }
  }

  private setAside(): void {
    try {
      fs.renameSync(this.filePath, `${this.filePath}.damaged`);
    } catch (error) {
      log.error('chat', null, 'Failed to set the chat file aside', { error: errorMessage(error) });
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.threads), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (error) {
      log.error('chat', null, 'Failed to write the chat', { error: errorMessage(error) });
    }
  }
}

function isThread(value: unknown): value is ChatThread {
  const thread = value as Partial<ChatThread> | null;
  return typeof thread?.device === 'string' && typeof thread.name === 'string'
    && Array.isArray(thread.messages) && thread.messages.every(isMessage);
}

function isMessage(value: unknown): value is ChatMessage {
  const message = value as Record<string, unknown> | null;
  if (typeof message?.id !== 'string' || typeof message.text !== 'string' || !isWireInstant(message.at)) return false;
  return message.from === 'room' || (message.from === 'device' && typeof message.confirmed === 'boolean');
}

/** Null for anything but words of a length the server takes, under an id. */
export function asDraft(id: unknown, text: unknown): Draft | null {
  if (typeof id !== 'string' || id.length === 0 || id.length > 64 || typeof text !== 'string') return null;
  const words = text.trim();
  return words.length > 0 && words.length <= CHAT_CONFIG.MAX_LENGTH ? { id, text: words } : null;
}

export default Chat;
