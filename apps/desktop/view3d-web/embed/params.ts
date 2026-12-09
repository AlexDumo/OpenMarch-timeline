/**
 * TEMPORARY (see ../host.ts). The embed's URL contract and its messages to
 * and from the page that frames it. See ../README.md, "Embed".
 *
 *   embed.html?src=<url-encoded absolute URL of a .dots>[&autoplay=1][&camera=<id>][&thumbnail=1]
 *   embed.html?src=parent[...]
 *
 * With `src=parent` the viewer posts `om-viewer:awaiting-file` and opens the
 * file the parent sends (`om-viewer:load`): Community's share page, whose
 * file isn't uploaded yet. Once ready, the parent may also ask for a set
 * (`om-viewer:show-set`) and a picture of the view (`om-viewer:capture`),
 * which is how Community makes a show's thumbnail.
 */

/** `src=parent`: the show comes from the framing page, not a download. */
export const SRC_FROM_PARENT = "parent";

export interface EmbedParams {
    /** The show file to fetch, an absolute http(s) URL, or `SRC_FROM_PARENT`. */
    src: string;
    /** Start playing once the show is drawn. */
    autoplay: boolean;
    /** A camera id the venue lists (`pressBox`, `geJudge`, ...), or null for its default. */
    camera: string | null;
    /**
     * `thumbnail=1`: framed as a thumbnail picker. The picture fills the
     * whole frame, controls included (see `useOpeningView`).
     */
    thumbnail: boolean;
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
    const camera = query.get("camera")?.trim();
    const options = {
        autoplay: TRUE_VALUES.has(query.get("autoplay")?.toLowerCase() ?? ""),
        camera: camera ? camera : null,
        thumbnail: TRUE_VALUES.has(query.get("thumbnail")?.toLowerCase() ?? ""),
    };
    if (raw === SRC_FROM_PARENT) return { src: SRC_FROM_PARENT, ...options };
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        throw new EmbedError("The show's link isn't a valid web address.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
        throw new EmbedError("The show's link isn't a valid web address.");
    return { src: url.href, ...options };
}

/**
 * A name for the venue's video boards when the show sets none: the file's
 * name, unless the link names no file of its own (om-online's
 * `/shows/:id/file.dots`).
 */
export function fileNameOf(src: string): string {
    try {
        const last = new URL(src).pathname.split("/").pop() ?? "";
        return showNameOf(decodeURIComponent(last));
    } catch {
        return "";
    }
}

/** A file's name without `.dots`, or "" for om-online's `file.dots`. */
export function showNameOf(fileName: string): string {
    const name = fileName.trim().replace(/\.dots$/i, "");
    return name === "file" ? "" : name;
}

/** Messages the viewer sends to the framing page. */
export type EmbedMessage =
    /** The viewer's script is running: the frame loaded. Sent first, once. */
    | { type: "om-viewer:loading" }
    | { type: "om-viewer:ready" }
    | { type: "om-viewer:error"; message: string }
    /** `src=parent`: send the file with `om-viewer:load`. */
    | { type: "om-viewer:awaiting-file" }
    /** The set `om-viewer:show-set` jumped to: its 0-based index and its name ("2A"). */
    | { type: "om-viewer:set-shown"; index: number; name: string }
    /** The PNG `om-viewer:capture` asked for (transferred). */
    | { type: "om-viewer:capture-result"; id: string; png: ArrayBuffer }
    | { type: "om-viewer:capture-error"; id: string; message: string };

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
 * Answers a request from the framing page, to the origin that asked. A
 * parent without an origin of its own (a sandboxed or `file:` page) can only
 * be reached with `"*"`.
 */
export function replyTo(
    event: Pick<MessageEvent, "source" | "origin">,
    message: EmbedMessage,
    transfer: Transferable[] = [],
) {
    const target = event.source as Window | null;
    if (!target) return;
    const targetOrigin =
        !event.origin || event.origin === "null" ? "*" : event.origin;
    try {
        target.postMessage(message, { targetOrigin, transfer });
    } catch (error) {
        console.warn("Couldn't answer the framing page", error);
    }
}

/** Whether the first frame is drawn (`<html data-viewer-state="ready">`, set by `main.tsx`). */
export const viewerReady = () =>
    document.documentElement.dataset.viewerState === "ready";

/** The largest picture `om-viewer:capture` draws. */
export const MAX_CAPTURE = { width: 1920, height: 1080 } as const;

/** Messages the viewer takes from the framing page, once read and checked. */
export type ParentRequest =
    /** Draw a fresh frame, say after the page scrolled the frame back into view. */
    | { type: "om-viewer:redraw" }
    /** `src=parent`: the show file. */
    | { type: "om-viewer:load"; bytes: Uint8Array; fileName: string }
    /** Pause at a set: its 0-based index, or a random one. */
    | { type: "om-viewer:show-set"; set: "random" | number }
    /**
     * A PNG of the view. `size` is the picture's size in whole pixels, at
     * most `MAX_CAPTURE`, or null when the request's size is no size.
     */
    | {
          type: "om-viewer:capture";
          id: string;
          size: { width: number; height: number } | null;
      };

/**
 * The size `om-viewer:capture` draws for a requested `width` by `height`:
 * rounded to whole pixels and, when either is over `MAX_CAPTURE`, scaled
 * down to fit it, keeping the shape. Null unless both are positive numbers.
 */
export function captureSize(
    width: unknown,
    height: unknown,
): { width: number; height: number } | null {
    if (typeof width !== "number" || typeof height !== "number") return null;
    if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
    if (width <= 0 || height <= 0) return null;
    const scale = Math.min(
        1,
        MAX_CAPTURE.width / width,
        MAX_CAPTURE.height / height,
    );
    return {
        width: Math.min(
            MAX_CAPTURE.width,
            Math.max(1, Math.round(width * scale)),
        ),
        height: Math.min(
            MAX_CAPTURE.height,
            Math.max(1, Math.round(height * scale)),
        ),
    };
}

function bytesOf(value: unknown): Uint8Array | null {
    // By tag, not `instanceof`: a buffer made in another realm is one too.
    if (Object.prototype.toString.call(value) === "[object ArrayBuffer]")
        return new Uint8Array(value as ArrayBuffer);
    if (ArrayBuffer.isView(value))
        return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return null;
}

/**
 * Reads a message from the framing page. Null for anything else: another
 * sender (only the parent may ask), another type, or a request missing what
 * it needs.
 */
export function parseParentRequest(
    event: Pick<MessageEvent, "data" | "source">,
    parent: Window | null = window.parent,
): ParentRequest | null {
    if (!parent || parent === window || event.source !== parent) return null;
    const data = event.data as Record<string, unknown> | null;
    if (typeof data !== "object" || data === null) return null;
    switch (data.type) {
        case "om-viewer:redraw":
            return { type: "om-viewer:redraw" };
        case "om-viewer:load": {
            const bytes = bytesOf(data.bytes);
            if (!bytes) return null;
            return {
                type: "om-viewer:load",
                bytes,
                fileName:
                    typeof data.fileName === "string"
                        ? showNameOf(data.fileName)
                        : "",
            };
        }
        case "om-viewer:show-set": {
            const set = data.set;
            if (set === "random") return { type: "om-viewer:show-set", set };
            if (typeof set === "number" && Number.isInteger(set) && set >= 0)
                return { type: "om-viewer:show-set", set };
            return null;
        }
        case "om-viewer:capture":
            if (typeof data.id !== "string") return null;
            return {
                type: "om-viewer:capture",
                id: data.id,
                size: captureSize(data.width, data.height),
            };
        default:
            return null;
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
    return parseParentRequest(event, parent)?.type === "om-viewer:redraw";
}
