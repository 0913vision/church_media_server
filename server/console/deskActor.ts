import { AsyncLocalStorage } from 'node:async_hooks';
import type { DeskUser } from '../protocol.ts';

/** Who the server is changing the desk for, so the desk's record can say who did what. */
export type DeskActor =
  | { readonly by: 'initialize' | 'enable' | 'level'; readonly client: string }
  | { readonly by: DeskUser; readonly restore: boolean };

const current = new AsyncLocalStorage<DeskActor>();

/** Every value sent to the desk while body runs counts as actor's, timers it starts included. */
export function actingAs<T>(actor: DeskActor, body: () => Promise<T>): Promise<T> {
  return current.run(actor, body);
}

/** The actor whose body is sending right now, if any. */
export function currentActor(): DeskActor | undefined {
  return current.getStore();
}
