/**
 * TEMPORARY (see ../host.ts). The embed's URL contract and its messages to
 * the page that frames it. See ../README.md, "Embed".
 *
 *   embed.html?src=<url-encoded absolute URL of a .dots>[&autoplay=1][&camera=<id>]
 */

export interface EmbedParams {
    /** The show file to fetch, an absolute http(s) URL. */
    src: string;
    /** Start playing once the show is drawn. */
    autoplay: boolean;
    /** A camera id the venue lists (`pressBox`, `geJudge`, ...), or null for its default. */
    camera: string | null;
}

/** A failure the viewer can read: `message` is shown in the frame and sent to the parent. */
export class EmbedError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = "EmbedError";
    }
}

const TRUE_VALUES = new Set(["1", "true", "yes"]);

/** Reads the embed's query string. Throws an `EmbedError` when `src` is missing or not a web address. */
export function parseEmbedParams(search: string): EmbedParams {
    const query = new URLSearchParams(search);
    const raw = query.get("src")?.trim();
    if (!raw)
        throw new EmbedError(
            "No show to open: the embed link has no src parameter.",
        );
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new EmbedError("The show's link isn't a valid web address.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
        throw new EmbedError("The show's link isn't a valid web address.");
    const camera = query.get("camera")?.trim();
    return {
        src: url.href,
        autoplay: TRUE_VALUES.has(query.get("autoplay")?.toLowerCase() ?? ""),
        camera: camera ? camera : null,
    };
}

/**
 * A name for the venue's video boards when the show sets none: the file's
 * name, unless the link names no file of its own (om-online's
 * `/shows/:id/file.dots`).
 */
export function fileNameOf(src: string): string {
    try {
        const last = new URL(src).pathname.split("/").pop() ?? "";
        const name = decodeURIComponent(last).replace(/\.dots$/i, "");
        return name === "file" ? "" : name;
    } catch {
        return "";
    }
}

export type EmbedMessage =
    | { type: "om-viewer:ready" }
    | { type: "om-viewer:error"; message: string };

/**
 * Tells the framing page. The messages carry nothing private, so any origin
 * may read them. Does nothing when the page isn't framed.
 */
export function postToParent(
    message: EmbedMessage,
    target: Window | null = window.parent,
) {
    if (!target || target === window) return;
    try {
        target.postMessage(message, "*");
    } catch {
        // A closed or unreachable parent: nothing to tell.
    }
}

/**
 * Whether `event` is the framing page asking for a fresh frame
 * (`{ type: "om-viewer:redraw" }`), say after it scrolled the frame back
 * into view. Only the parent may ask.
 */
export function isRedrawRequest(
    event: Pick<MessageEvent, "data" | "source">,
    parent: Window | null = window.parent,
): boolean {
    if (!parent || event.source !== parent) return false;
    const data = event.data as { type?: unknown } | null;
    return (
        typeof data === "object" &&
        data !== null &&
        data.type === "om-viewer:redraw"
    );
}
