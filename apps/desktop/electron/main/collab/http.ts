import { CREATE_HEADERS, type CreateSessionResponse } from "@openmarch/collab";
import {
    createSessionUrl,
    parseJoinLink,
    snapshotUrl,
    uploadUrl,
    type JoinLink,
} from "../../../src/collab/session/joinLink";

/**
 * The referee's HTTP routes (ADR 0026 §2, §3), from the main process. Files travel over HTTP,
 * never over the socket.
 */

/** A request the server answered with an error status */
export class CollabHttpError extends Error {
    constructor(
        readonly status: number,
        message: string,
    ) {
        super(message);
        this.name = "CollabHttpError";
    }
}

/** Snapshots are whole shows, audio included: give them time */
const FILE_TIMEOUT_MS = 120_000;

async function request(url: string, init: RequestInit): Promise<Response> {
    const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(FILE_TIMEOUT_MS),
    });
    if (!response.ok) {
        const text = await response.text().catch(() => "");
        throw new CollabHttpError(
            response.status,
            `${init.method ?? "GET"} ${new URL(url).pathname} → ${response.status} ${text.slice(0, 200)}`,
        );
    }
    return response;
}

const body = (bytes: Uint8Array) =>
    new Blob([bytes as Uint8Array<ArrayBuffer>]);

/** `POST /sessions` (ADR 0026 §3) */
export async function createSession(
    origin: string,
    bytes: Uint8Array,
    headers: {
        appVersion: string;
        fileVersion: string;
        showName: string;
        checksum: string;
    },
): Promise<CreateSessionResponse & { link: JoinLink }> {
    const response = await request(createSessionUrl(origin), {
        method: "POST",
        headers: {
            "content-type": "application/octet-stream",
            [CREATE_HEADERS.appVersion]: headers.appVersion,
            [CREATE_HEADERS.fileVersion]: headers.fileVersion,
            [CREATE_HEADERS.showName]: encodeURIComponent(headers.showName),
            [CREATE_HEADERS.checksum]: headers.checksum,
        },
        body: body(bytes),
    });
    const created = (await response.json()) as Partial<CreateSessionResponse>;
    if (
        typeof created.sessionId !== "string" ||
        typeof created.token !== "string"
    )
        throw new Error("The server's answer has no session");
    // The link the server gives, or one built from where the show went
    const link = (typeof created.joinUrl === "string" &&
        parseJoinLink(created.joinUrl)) || {
        origin,
        sessionId: created.sessionId,
        token: created.token,
    };
    return {
        sessionId: created.sessionId,
        token: created.token,
        joinUrl:
            typeof created.joinUrl === "string"
                ? created.joinUrl
                : `${origin}/s/${created.sessionId}#${created.token}`,
        link,
    };
}

/** `GET /sessions/:id/snapshots/:seq` */
export async function downloadSnapshot(
    link: JoinLink,
    seq: number,
): Promise<Uint8Array> {
    const response = await request(snapshotUrl(link, seq), {
        method: "GET",
    });
    return new Uint8Array(await response.arrayBuffer());
}

/** `PUT /sessions/:id/snapshots/:seq?clientId=…` (ADR 0026 §7) */
export async function uploadSnapshot(
    link: JoinLink,
    seq: number,
    clientId: string,
    bytes: Uint8Array,
): Promise<void> {
    await request(snapshotUrl(link, seq, clientId), {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: body(bytes),
    });
}

/** `PUT /sessions/:id/uploads/:clientId/:clientSeq` (ADR 0026 §9) */
export async function uploadReplacement(
    link: JoinLink,
    clientId: string,
    clientSeq: number,
    bytes: Uint8Array,
): Promise<void> {
    await request(uploadUrl(link, clientId, clientSeq), {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: body(bytes),
    });
}
