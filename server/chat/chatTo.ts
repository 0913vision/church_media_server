import type { OwnChat, RoomChat } from '../protocol.ts';
import type { ServerSocket } from '../constants/socketConfig.ts';
import type { ServerDeps } from '../deps.ts';

/** Note(yoochan.kim): by a proven key only; any client can say a name, and would read that device's messages. */
export function ownChat(deps: ServerDeps, socket: ServerSocket): OwnChat {
  const device = deps.devices.deviceOf(socket.id);
  return device?.hasKey ? { kind: 'thread', messages: deps.chat.messagesOf(device.id) } : { kind: 'unidentified' };
}

/** What one connection may see of everybody's. */
export function roomChat(deps: ServerDeps, socket: ServerSocket): RoomChat {
  return deps.adminSessionManager.isAdminSocket(socket) ? { kind: 'threads', threads: deps.chat.list() } : { kind: 'notAdmin' };
}

/** Note(yoochan.kim): never broadcast, since a message is for its sender and the broadcast room only (the user, 2026-12-27). */
export function tellChat(deps: ServerDeps, device: string): void {
  const own = new Set(deps.devices.socketsOf(device));
  for (const socket of deps.connections.values()) {
    const isOwn = own.has(socket.id);
    const isAdmin = deps.adminSessionManager.isAdminSocket(socket);
    if (!isOwn && !isAdmin) continue;
    deps.notifier.stateTo(socket, {
      ...(isOwn ? { chat: ownChat(deps, socket) } : {}),
      ...(isAdmin ? { roomChat: roomChat(deps, socket) } : {}),
    });
  }
}

/** A connection that has just become, or stopped being, an admin's. */
export function tellAdmin(deps: ServerDeps, socket: ServerSocket): void {
  deps.notifier.stateTo(socket, { isAdmin: deps.adminSessionManager.isAdminSocket(socket), roomChat: roomChat(deps, socket) });
}
