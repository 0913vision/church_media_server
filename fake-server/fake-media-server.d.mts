// Types for fake-media-server.mjs. The wire's own types are in protocol/generated/protocol.ts.

export declare const PROTOCOL_VERSION: 3;

export declare function formatInstant(date: Date): string;
export declare function clockOf(date: Date): string;
export declare function deviceIdOf(publicKey: string): string;

export interface FakeOptions {
  port?: number;
  host?: string;
  songs?: { id: string; title: string; volume?: number }[];
  tracks?: { id: string; title: string; durationSec: number }[];
  schedule?: unknown[];
  state?: Record<string, unknown>;
  fadeInMs?: number;
  fadeOutMs?: number;
  pingIntervalMs?: number;
  admins?: string[];
}

export interface FakeDevice {
  id: string;
  name: string;
  hasKey: boolean;
  admin: boolean;
  showsChat: boolean;
  connected: boolean;
}

export interface FakeMediaServer {
  port: number;
  url: string;
  received: { event: string; payload: unknown; client: string }[];
  state(): Record<string, unknown>;
  set(patch: Record<string, unknown>): void;
  devices(): FakeDevice[];
  grant(id: string): boolean;
  revoke(id: string): boolean;
  phoneWrites(name: string, text: string): string;
  refuse(target: string, reason: string, times?: number): void;
  refuseNothing(): void;
  silent(on?: boolean): void;
  drop(): void;
  desk(change?: { answering?: boolean; held?: boolean; on?: Record<string, boolean> }): void;
  restart(): void;
  close(): Promise<void>;
}

export declare function startFakeMediaServer(options?: FakeOptions): Promise<FakeMediaServer>;
