/**
 * TEMPORARY (see ../host.ts). Fetches the embed's show (or takes it from the
 * framing page) and opens it in the host, turning each way it can fail into
 * a message the viewer can read.
 */
import { EmbedError, parseParentRequest, postToParent } from "./params";

/** Every SQLite 3 file starts with these 16 bytes ("SQLite format 3\0"). */
const SQLITE_MAGIC = "SQLite format 3\u0000";

export function isSqlite(bytes: Uint8Array): boolean {
    if (bytes.length < SQLITE_MAGIC.length) return false;
    for (let i = 0; i < SQLITE_MAGIC.length; i++)
        if (bytes[i] !== SQLITE_MAGIC.charCodeAt(i)) return false;
    return true;
}

export const NOT_A_SHOW = "This file isn't an OpenMarch show (.dots).";

/**
 * Downloads the show at `src` with a CORS request and no cookies: the file
 * server must send `Access-Control-Allow-Origin`. A refused CORS request
 * looks like a network failure to the page, so both get one message.
 */
export async function fetchShow(
    src: string,
    fetchImpl: typeof fetch = fetch,
): Promise<Uint8Array> {
    let response: Response;
    try {
        response = await fetchImpl(src, {
            mode: "cors",
            credentials: "omit",
        });
    } catch (error) {
        throw new EmbedError(
            "Couldn't download the show. Check your connection and try again.",
            { cause: error },
        );
    }
    if (!response.ok)
        throw new EmbedError(
            response.status === 404 || response.status === 410
                ? "This show isn't available. It may have been removed."
                : `Couldn't download the show (error ${response.status}).`,
        );
    let bytes: Uint8Array;
    try {
        bytes = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
        throw new EmbedError(
            "The download stopped before the show arrived. Try again.",
            { cause: error },
        );
    }
    if (!isSqlite(bytes)) throw new EmbedError(NOT_A_SHOW);
    return bytes;
}

/**
 * `src=parent`: asks the framing page for the show
 * (`om-viewer:awaiting-file`) and waits for its first
 * `{ type: "om-viewer:load", bytes, fileName? }`. Only the parent may send
 * it, and later ones are ignored: to show another file, reload the frame.
 * Resolves with the bytes and the show's name from `fileName` ("" without).
 */
export function receiveShow(
    parent: Window | null = window.parent,
    target: Pick<Window, "addEventListener" | "removeEventListener"> = window,
): Promise<{ bytes: Uint8Array; fileName: string }> {
    if (!parent || parent === window)
        return Promise.reject(
            new EmbedError(
                "No show to open: src=parent needs a page that frames the viewer.",
            ),
        );
    return new Promise((resolve, reject) => {
        const onMessage = (event: MessageEvent) => {
            const request = parseParentRequest(event, parent);
            if (request?.type !== "om-viewer:load") return;
            target.removeEventListener("message", onMessage);
            if (!isSqlite(request.bytes)) reject(new EmbedError(NOT_A_SHOW));
            else resolve({ bytes: request.bytes, fileName: request.fileName });
        };
        target.addEventListener("message", onMessage);
        postToParent({ type: "om-viewer:awaiting-file" }, parent);
    });
}

/** What `openShow` needs of the host (`../host.ts`). */
export interface ShowHost {
    open(bytes: Uint8Array, showName: string): Promise<void>;
    api: Pick<Window["view3d"], "sqlRead">;
}

/**
 * Opens `bytes` in the host and checks it holds a show: a database with
 * pages and performers. Returns how many performers it has.
 */
export async function openShow(
    host: ShowHost,
    bytes: Uint8Array,
    showName: string,
): Promise<{ marchers: number; pages: number }> {
    try {
        await host.open(bytes, showName);
    } catch (error) {
        // No migrations table, a damaged file, or a migration that fails on it
        throw new EmbedError(
            /no such table|not a database|malformed|file is encrypted/i.test(
                String(error),
            )
                ? NOT_A_SHOW
                : "This show couldn't be opened. It may be damaged.",
            { cause: error },
        );
    }
    try {
        const count = async (table: string) => {
            const { rows } = await host.api.sqlRead(
                `SELECT COUNT(*) FROM ${table}`,
                [],
                "get",
            );
            return Number((rows as unknown[])[0] ?? 0);
        };
        const pages = await count("pages");
        const marchers = await count("marchers");
        if (pages === 0)
            throw new EmbedError("This show has no pages to play yet.");
        return { marchers, pages };
    } catch (error) {
        if (error instanceof EmbedError) throw error;
        throw new EmbedError(NOT_A_SHOW, { cause: error });
    }
}
