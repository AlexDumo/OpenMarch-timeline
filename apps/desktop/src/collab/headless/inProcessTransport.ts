import type { CollabTransport } from "../engine/contract";

/**
 * A referee as an in-process transport sees it: one connection per socket, plus the HTTP file
 * routes. The harness's fake referee implements it; an adapter over the real in-memory referee
 * (`createInMemoryReferee()` in @openmarch/collab) only has to do the same.
 */
export interface RefereePort {
    /** Opens a socket. `toClient` is how the referee talks to it */
    connect(toClient: {
        send(message: unknown): void;
        close(code: number, reason: string): void;
    }): {
        /** A message from the client */
        receive(message: unknown): void;
        /** The client hung up */
        close(): void;
    };
    getSnapshot(seq: number): Promise<Uint8Array>;
    putSnapshot(
        seq: number,
        clientId: string,
        bytes: Uint8Array,
    ): Promise<void>;
    putUpload(
        clientId: string,
        clientSeq: number,
        bytes: Uint8Array,
    ): Promise<void>;
}

/** Delivery between client and referee; the default hands messages on in a macrotask */
export type Deliver = (deliver: () => void) => void;

export const nextTick: Deliver = (deliver) => setTimeout(deliver, 0);

/**
 * A `CollabTransport` to `port` in this process. Every message goes through a JSON round trip, as
 * over a socket, so nothing shares objects between client and referee. `deliver` decides when a
 * message arrives (tests delay or reorder through it); messages keep their order unless it says
 * otherwise. `deliverDown`, when given, carries the referee's messages and the close to the client
 * instead (a test can hold one direction and not the other); `deliver` then carries only the
 * client's messages to the referee.
 */
export function inProcessTransport(
    port: RefereePort,
    {
        clientId,
        deliver = nextTick,
        deliverDown = deliver,
    }: { clientId: string; deliver?: Deliver; deliverDown?: Deliver },
): CollabTransport & { readonly isOpen: boolean; drop(code?: number): void } {
    const messageListeners = new Set<(message: unknown) => void>();
    const closeListeners = new Set<(code: number, reason: string) => void>();
    let open = true;
    const closeClient = (code: number, reason: string) => {
        if (!open) return;
        open = false;
        deliverDown(() => {
            for (const listener of [...closeListeners]) listener(code, reason);
        });
    };
    const server = port.connect({
        send(message) {
            if (!open) return;
            const wire = JSON.stringify(message);
            deliverDown(() => {
                if (!open) return;
                const parsed = JSON.parse(wire) as unknown;
                for (const listener of [...messageListeners]) listener(parsed);
            });
        },
        close: closeClient,
    });
    return {
        get isOpen() {
            return open;
        },
        send(message) {
            if (!open) return;
            const wire = JSON.stringify(message);
            deliver(() => {
                if (open) server.receive(JSON.parse(wire));
            });
        },
        onMessage(listener) {
            messageListeners.add(listener);
            return () => messageListeners.delete(listener);
        },
        onClose(listener) {
            closeListeners.add(listener);
            return () => closeListeners.delete(listener);
        },
        getSnapshot: (seq) => port.getSnapshot(seq),
        putSnapshot: (seq, bytes) => port.putSnapshot(seq, clientId, bytes),
        putUpload: (clientSeq, bytes) =>
            port.putUpload(clientId, clientSeq, bytes),
        close() {
            if (!open) return;
            server.close();
            closeClient(1000, "closed");
        },
        /** The network drops the socket (a reconnect test) */
        drop(code = 1006) {
            if (!open) return;
            server.close();
            closeClient(code, "dropped");
        },
    };
}
