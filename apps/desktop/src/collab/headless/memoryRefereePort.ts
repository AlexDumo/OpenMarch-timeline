import type { InMemoryReferee } from "@openmarch/collab";
import type { RefereePort } from "./inProcessTransport";

/** One session of the in-memory referee (`createInMemoryReferee()`), as an in-process port */
export function memoryRefereePort(
    referee: InMemoryReferee,
    sessionId: string,
    token: string,
): RefereePort {
    return {
        connect(toClient) {
            const connection = referee.connect(
                sessionId,
                token,
                (message) => {
                    // A text "pong" answers our "ping"; the engine never pings
                    if (typeof message !== "string") toClient.send(message);
                },
                (code, reason) => toClient.close(code, reason),
            );
            return {
                receive: (message) =>
                    connection.send(message as Record<string, unknown>),
                close: () => connection.close(1000, "closed"),
            };
        },
        getSnapshot: (seq) => referee.getSnapshot(sessionId, token, seq),
        putSnapshot: (seq, clientId, bytes) =>
            referee.putSnapshot(sessionId, token, seq, clientId, bytes),
        putUpload: (clientId, clientSeq, bytes) =>
            referee.putUpload(sessionId, token, clientId, clientSeq, bytes),
    };
}
