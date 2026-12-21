/**
 * The collaboration settings (ADR 0026), kept in main's electron-store like the other app
 * settings. Plain TypeScript: main, preload and renderer import it.
 *
 * - `collabEnabled`: Settings > Experimental > Collaboration. Off by default; with it off nothing
 *   of collaboration is mounted, listed or run.
 * - `collabServerUrl`: where **Make collaborative** uploads a show. Joining uses the server named
 *   in the join link instead.
 * - `collabUserName`: the name others see, remembered from the Make collaborative and Join
 *   dialogs (PRESENCE-SPEC item 7).
 */

export const COLLAB_ENABLED_SETTING = "collabEnabled";
export const COLLAB_SERVER_URL_SETTING = "collabServerUrl";
export const COLLAB_USER_NAME_SETTING = "collabUserName";

/** The in-memory referee of `pnpm --filter @openmarch/collab serve` */
export const DEFAULT_COLLAB_SERVER_URL = "http://127.0.0.1:8787";

/** Longest name shown to others */
export const MAX_USER_NAME_LENGTH = 40;

/** Whether the stored value turns collaboration on: only `true` does */
export const collabEnabled = (value: unknown): boolean => value === true;

/** The server URL, or null when `value` isn't an http(s) URL */
export function parseServerUrl(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (!text) return null;
    try {
        const url = new URL(text);
        if (url.protocol !== "http:" && url.protocol !== "https:") return null;
        if (url.username || url.password) return null;
        // Only the origin: a session's paths are the protocol's (ADR 0026 §2)
        return url.origin;
    } catch {
        return null;
    }
}

/** The stored server URL, or the default */
export const collabServerUrl = (value: unknown): string =>
    parseServerUrl(value) ?? DEFAULT_COLLAB_SERVER_URL;

/** A name as others will see it: trimmed, one line, at most `MAX_USER_NAME_LENGTH` characters */
export function cleanUserName(value: unknown): string {
    if (typeof value !== "string") return "";
    return [...value.replace(/\s+/g, " ").trim()]
        .slice(0, MAX_USER_NAME_LENGTH)
        .join("");
}
