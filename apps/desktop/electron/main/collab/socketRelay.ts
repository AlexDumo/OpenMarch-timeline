import type { WebContents } from "electron";
import {
    COLLAB_CHANNELS,
    type CollabSocketEvent,
} from "../../../src/collab/session/ipc";

/**
 * The session sockets, opened here for the editor window and relayed over IPC (the renderer may
 * not connect outside itself: `src/security/appCsp.ts`). The renderer's `ReconnectingSocket`
 * decides when to open another; this only opens, relays and closes.
 *
 * A window that reloads or closes loses its sockets: its engine is gone with the page.
 */

interface Relayed {
    readonly socket: WebSocket;
    readonly owner: WebContents;
}

const sockets = new Map<number, Relayed>();
let nextId = 1;
const watched = new WeakSet<WebContents>();

function emit(owner: WebContents, id: number, event: CollabSocketEvent) {
    if (!owner.isDestroyed())
        owner.send(COLLAB_CHANNELS.socketEvent, id, event);
}

/** Closes every socket `owner` opened (its page is going away) */
function closeOwned(owner: WebContents) {
    for (const [id, relayed] of sockets)
        if (relayed.owner === owner) closeSocket(id, 1001, "page closed");
}

/** Opens a socket to `url` for `owner`; returns its id. Events come back on `socketEvent` */
export function openSocket(owner: WebContents, url: string): number {
    const id = nextId++;
    const socket = new WebSocket(url);
    sockets.set(id, { socket, owner });
    if (!watched.has(owner)) {
        watched.add(owner);
        // A reload (did-navigate, not the in-page kind) or a closed window ends the page's sockets
        owner.on("did-navigate", () => closeOwned(owner));
        owner.once("destroyed", () => closeOwned(owner));
    }
    socket.addEventListener("open", () => emit(owner, id, { kind: "open" }));
    socket.addEventListener("message", (event: MessageEvent) => {
        if (typeof event.data === "string")
            emit(owner, id, { kind: "message", text: event.data });
    });
    socket.addEventListener("close", (event: CloseEvent) => {
        if (!sockets.has(id)) return;
        sockets.delete(id);
        emit(owner, id, {
            kind: "close",
            code: event.code,
            reason: event.reason,
        });
    });
    // An error is followed by a close, which says what the renderer needs
    socket.addEventListener("error", () => undefined);
    return id;
}

export function sendOnSocket(id: number, text: string): void {
    const relayed = sockets.get(id);
    if (relayed?.socket.readyState === WebSocket.OPEN)
        relayed.socket.send(text);
}

/** Closes socket `id`; its owner hears a close with `code` right away */
export function closeSocket(id: number, code: number, reason: string): void {
    const relayed = sockets.get(id);
    if (!relayed) return;
    sockets.delete(id);
    try {
        // Only 1000 and 3000–4999 may be sent
        const sendable = code === 1000 || (code >= 3000 && code <= 4999);
        relayed.socket.close(sendable ? code : 1000, reason.slice(0, 120));
    } catch {
        // Already closing
    }
    emit(relayed.owner, id, { kind: "close", code, reason });
}

/** Says `leave` on every open socket and closes them all (leaving, or another show opening) */
export function leaveAllSockets(): void {
    for (const [id, { socket }] of sockets) {
        if (socket.readyState === WebSocket.OPEN)
            socket.send(JSON.stringify({ type: "leave", v: 1 }));
        closeSocket(id, 1000, "left");
    }
}
