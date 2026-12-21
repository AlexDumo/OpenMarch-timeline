/**
 * Join links (ADR 0026 §1, §3): `http(s)://host[:port]/s/<sessionId>#<token>`. The token is in the
 * fragment, so a browser never sends it to a server; the app reads it and passes it as `token=` on
 * the socket and snapshot requests. Plain TypeScript: main and renderer import it.
 */

/** 10 characters of Crockford base32 (no I, L, O, U) */
const SESSION_ID = /^[0-9A-HJKMNP-TV-Z]{10}$/i;
/** base64url; 128 bits is 22 characters, so anything shorter than 16 is a typo */
const TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

export interface JoinLink {
    /** The referee's origin, e.g. `http://127.0.0.1:8787` */
    readonly origin: string;
    readonly sessionId: string;
    readonly token: string;
}

/** The parts of a pasted join link, or null when it isn't one */
export function parseJoinLink(text: string): JoinLink | null {
    const trimmed = text.trim();
    if (!trimmed) return null;
    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        return null;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    const match = /^\/s\/([^/]+)\/?$/.exec(url.pathname);
    if (!match) return null;
    const sessionId = decodeURIComponent(match[1]);
    const token = url.hash.replace(/^#/, "");
    if (!SESSION_ID.test(sessionId) || !TOKEN.test(token)) return null;
    return { origin: url.origin, sessionId, token };
}

/** The link people share for `link` */
export const formatJoinLink = ({ origin, sessionId, token }: JoinLink) =>
    `${origin}/s/${sessionId}#${token}`;

/** `GET /sessions/:sessionId/socket?token=…` as a ws(s) URL (ADR 0026 §2) */
export function socketUrl({ origin, sessionId, token }: JoinLink): string {
    const url = new URL(
        `/sessions/${encodeURIComponent(sessionId)}/socket`,
        origin,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("token", token);
    return url.toString();
}

/** `GET|PUT /sessions/:sessionId/snapshots/:seq?token=…[&clientId=…]` */
export function snapshotUrl(
    { origin, sessionId, token }: JoinLink,
    seq: number,
    clientId?: string,
): string {
    const url = new URL(
        `/sessions/${encodeURIComponent(sessionId)}/snapshots/${seq}`,
        origin,
    );
    url.searchParams.set("token", token);
    if (clientId !== undefined) url.searchParams.set("clientId", clientId);
    return url.toString();
}

/** `PUT /sessions/:sessionId/uploads/:clientId/:clientSeq?token=…` */
export function uploadUrl(
    { origin, sessionId, token }: JoinLink,
    clientId: string,
    clientSeq: number,
): string {
    const url = new URL(
        `/sessions/${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(clientId)}/${clientSeq}`,
        origin,
    );
    url.searchParams.set("token", token);
    return url.toString();
}

/** `POST /sessions` on the server at `origin` */
export const createSessionUrl = (origin: string) =>
    new URL("/sessions", origin).toString();
