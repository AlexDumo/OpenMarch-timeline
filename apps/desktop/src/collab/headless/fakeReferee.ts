import {
    CATCH_UP_PAGE,
    CLOSE_CODES,
    PROTOCOL_VERSION,
    type ClientMessage,
    type Member,
    type OrderedEntry,
    type ServerMessage,
    type SnapshotRef,
} from "@openmarch/collab";
import { byteHash } from "../checksum";
import type { RefereePort } from "./inProcessTransport";

/**
 * A small referee after ADR 0026 §4–§9, for the harness until the referee builder's in-memory
 * referee (`createInMemoryReferee()` in @openmarch/collab) lands; swap it in behind a
 * `RefereePort` adapter. It orders, numbers, relays and keeps snapshots; it doesn't page out
 * old log entries, time anything or rate-limit.
 */
export interface FakeReferee extends RefereePort {
    readonly head: number;
    readonly log: readonly OrderedEntry[];
    /** Checksums reported per seq, by client */
    readonly checksums: ReadonlyMap<number, Map<string, string>>;
    /** Asks `clientId` for a snapshot at `seq` (§7) */
    requestSnapshot(clientId: string, seq: number): void;
    /** Sends `head` to everyone (§2) */
    sendHead(): void;
}

interface Connection {
    clientId: string | null;
    send(message: ServerMessage): void;
    close(code: number, reason: string): void;
}

// eslint-disable-next-line max-lines-per-function
export function createFakeReferee({
    snapshot,
    checksum,
    appVersion,
    fileVersion,
    showName = "Show",
}: {
    snapshot: Uint8Array;
    checksum: string;
    appVersion: string;
    fileVersion: string;
    showName?: string;
}): FakeReferee {
    const log: OrderedEntry[] = [];
    const snapshots = new Map<
        number,
        { bytes: Uint8Array; ref: SnapshotRef }
    >();
    const pendingSnapshots = new Map<string, Uint8Array>();
    const uploads = new Map<string, Uint8Array>();
    const clients = new Map<
        string,
        { lastClientSeq: number; lastSeq: number; member: Member }
    >();
    const connections = new Set<Connection>();
    const checksums = new Map<number, Map<string, string>>();
    let head = 0;
    const addSnapshot = (seq: number, bytes: Uint8Array, sum: string) =>
        snapshots.set(seq, {
            bytes,
            ref: {
                seq,
                checksum: sum,
                byteHash: byteHash(bytes),
                size: bytes.length,
            },
        });
    addSnapshot(0, snapshot, checksum);
    const newest = () => {
        let best: SnapshotRef | undefined;
        for (const { ref } of snapshots.values())
            if (!best || ref.seq > best.seq) best = ref;
        return best!;
    };
    const members = () => [...clients.values()].map((c) => c.member);
    const broadcast = (message: ServerMessage) => {
        for (const c of connections) if (c.clientId) c.send(message);
    };

    // eslint-disable-next-line max-lines-per-function
    const receive = (connection: Connection, message: ClientMessage) => {
        if (message.v !== PROTOCOL_VERSION) {
            connection.send({
                type: "refused",
                code: "protocol_mismatch",
                message: "protocol",
            });
            connection.close(CLOSE_CODES.protocol_mismatch, "protocol");
            return;
        }
        if (message.type === "join") {
            if (
                message.appVersion !== appVersion ||
                message.fileVersion !== fileVersion
            ) {
                connection.send({
                    type: "refused",
                    code: "version_mismatch",
                    message: "version",
                    required: { appVersion, fileVersion },
                });
                connection.close(CLOSE_CODES.version_mismatch, "version");
                return;
            }
            connection.clientId = message.clientId;
            let client = clients.get(message.clientId);
            if (!client) {
                client = {
                    lastClientSeq: 0,
                    lastSeq: 0,
                    member: {
                        clientId: message.clientId,
                        user: message.user,
                        color: clients.size,
                        joinedAt: 0,
                        connected: true,
                    },
                };
                clients.set(message.clientId, client);
            }
            client.member = { ...client.member, connected: true };
            connection.send({
                type: "welcome",
                clientId: message.clientId,
                color: client.member.color,
                session: {
                    sessionId: "FAKE",
                    appVersion,
                    fileVersion,
                    showName,
                },
                head,
                snapshot: newest(),
                lastClientSeq: client.lastClientSeq,
                members: members(),
                presence: [],
            });
            broadcast({ type: "members", members: members() });
            return;
        }
        const clientId = connection.clientId;
        if (!clientId) return;
        const client = clients.get(clientId)!;
        switch (message.type) {
            case "submit": {
                if (message.clientSeq <= client.lastClientSeq) {
                    const again = log.find(
                        (e) =>
                            e.clientId === clientId &&
                            e.clientSeq === message.clientSeq,
                    );
                    if (again)
                        connection.send({ type: "ordered", entry: again });
                    return;
                }
                const reject = (
                    code: Extract<ServerMessage, { type: "rejected" }>["code"],
                ) =>
                    connection.send({
                        type: "rejected",
                        clientSeq: message.clientSeq,
                        code,
                        message: code,
                    });
                if (message.clientSeq > client.lastClientSeq + 1)
                    return reject("out_of_order");
                const entry = message.entry;
                if (entry.kind === "replace") {
                    if (message.baseSeq !== head) return reject("stale_base");
                    const bytes = uploads.get(
                        `${clientId}/${message.clientSeq}`,
                    );
                    if (!bytes || byteHash(bytes) !== entry.byteHash)
                        return reject("unknown_upload");
                    addSnapshot(head + 1, bytes, entry.checksum);
                }
                if (entry.kind === "undo" || entry.kind === "redo") {
                    for (const [id, other] of clients)
                        if (id !== clientId && other.lastSeq > entry.targetSeq)
                            return reject("not_newest_step");
                }
                head++;
                const ordered: OrderedEntry = {
                    seq: head,
                    clientId,
                    clientSeq: message.clientSeq,
                    user: client.member.user,
                    at: 0,
                    entry,
                };
                log.push(ordered);
                client.lastClientSeq = message.clientSeq;
                client.lastSeq = head;
                broadcast({ type: "ordered", entry: ordered });
                return;
            }
            case "catchUp": {
                // The whole log is kept, so `catchUpFromSnapshot` never happens here
                const entries = log.filter((e) => e.seq >= message.fromSeq);
                connection.send({
                    type: "catchUp",
                    entries: entries.slice(0, CATCH_UP_PAGE),
                    head,
                    more: entries.length > CATCH_UP_PAGE,
                });
                return;
            }
            case "checksum": {
                let bySeq = checksums.get(message.seq);
                if (!bySeq) checksums.set(message.seq, (bySeq = new Map()));
                const first = [...bySeq.values()][0];
                bySeq.set(clientId, message.checksum);
                if (first !== undefined && first !== message.checksum)
                    for (const c of connections)
                        if (c.clientId && bySeq.has(c.clientId))
                            c.send({
                                type: "reload",
                                reason: "diverged",
                                seq: message.seq,
                            });
                return;
            }
            case "snapshotUploaded": {
                const bytes = pendingSnapshots.get(
                    `${clientId}/${message.seq}`,
                );
                if (bytes && byteHash(bytes) === message.byteHash)
                    addSnapshot(message.seq, bytes, message.checksum);
                return;
            }
            case "presence":
                for (const c of connections)
                    if (c.clientId && c.clientId !== clientId)
                        c.send({
                            type: "presence",
                            clientId,
                            state: message.state,
                        });
                return;
            case "leave":
                client.member = { ...client.member, connected: false };
                broadcast({ type: "members", members: members() });
                return;
        }
    };

    return {
        get head() {
            return head;
        },
        log,
        checksums,
        connect(toClient) {
            const connection: Connection = {
                clientId: null,
                send: (message) => toClient.send(message),
                close: (code, reason) => {
                    connections.delete(connection);
                    toClient.close(code, reason);
                },
            };
            connections.add(connection);
            return {
                receive: (message) =>
                    receive(connection, message as ClientMessage),
                close: () => {
                    connections.delete(connection);
                    const client = connection.clientId
                        ? clients.get(connection.clientId)
                        : undefined;
                    if (client)
                        client.member = { ...client.member, connected: false };
                },
            };
        },
        getSnapshot(seq) {
            const found = snapshots.get(seq);
            return found
                ? Promise.resolve(found.bytes)
                : Promise.reject(new Error(`No snapshot ${seq}`));
        },
        putSnapshot(seq, clientId, bytes) {
            pendingSnapshots.set(`${clientId}/${seq}`, bytes);
            return Promise.resolve();
        },
        putUpload(clientId, clientSeq, bytes) {
            uploads.set(`${clientId}/${clientSeq}`, bytes);
            return Promise.resolve();
        },
        requestSnapshot(clientId, seq) {
            for (const c of connections)
                if (c.clientId === clientId)
                    c.send({ type: "snapshotRequest", seq });
        },
        sendHead() {
            broadcast({ type: "head", head });
        },
    };
}
