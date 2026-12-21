import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { emptyHistory } from "../../database/emptyHistory";
import { readUserVersion } from "../../database/fileVersion";

/**
 * Files of collaborative sessions (ADR 0026 §3): each session's show lives in
 * `userData/collab/<sessionId>/show.dots`, never in the person's own `.dots`, which stays as it
 * was when the show was uploaded. No Electron imports, so tests can drive it.
 *
 * - `show.dots`: the session's show, opened in place (no working copy: ADR 0018's publisher
 *   never sees it, so it can't publish it over anyone's file).
 * - `snapshot-<seq>.dots`: a snapshot this app already has (the one it uploaded or downloaded to
 *   join), so the engine's first download of it is read from here.
 */

export const COLLAB_FOLDER = "collab";
export const SESSION_SHOW_FILE = "show.dots";

export const collabRoot = (userData: string) =>
    path.join(userData, COLLAB_FOLDER);

export const sessionDir = (userData: string, sessionId: string) =>
    path.join(collabRoot(userData), sessionId);

export const snapshotFile = (dir: string, seq: number) =>
    path.join(dir, `snapshot-${seq}.dots`);

/** SHA-256 of bytes, hex: the protocol's byte hash (ADR 0026 §1) */
export const byteHash = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex");

/**
 * Deletes every session folder. v1 never resumes a session after a restart (ADR 0026 §14:
 * rejoining makes a new client), so at startup they are leftovers.
 */
export function clearCollabFolder(userData: string): void {
    try {
        fs.rmSync(collabRoot(userData), { recursive: true, force: true });
    } catch (error) {
        console.warn("Couldn't clear old collaboration folders:", error);
    }
}

/** Deletes one session's folder, later if a file in it is still held */
export function removeSessionDir(dir: string): void {
    fs.rm(dir, { recursive: true, force: true, maxRetries: 5 }, (error) => {
        if (error) console.warn("Couldn't remove a session folder:", error);
    });
}

/** Writes `bytes` to `target` through a temporary file beside it, so `target` is never torn */
export async function writeFileAtomic(
    target: string,
    bytes: Uint8Array,
): Promise<void> {
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.${randomUUID()}.tmp`;
    await fs.promises.writeFile(temp, bytes);
    await fs.promises.rename(temp, target);
}

/**
 * Copies the show at `source` to `target` (VACUUM INTO: a consistent, compact copy) and empties
 * the copy's undo and redo history, so no one in the session can undo a step made before it (ADR
 * 0026 §3). Returns the copy's file version (`user_version`).
 */
export function copyShowForSession(source: string, target: string): number {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const from = new DatabaseSync(source, { readOnly: true });
    try {
        from.prepare("VACUUM INTO ?").run(target);
    } finally {
        from.close();
    }
    const copy = new DatabaseSync(target);
    try {
        emptyHistory(copy);
        return readUserVersion(copy);
    } finally {
        copy.close();
    }
}

/** The file version (`user_version`) of the show at `file` */
export function fileVersionOf(file: string): number {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
        return readUserVersion(db);
    } finally {
        db.close();
    }
}

/**
 * The bytes of the show `db` is connected to, taken with VACUUM INTO a temporary file in `dir`
 * (ADR 0026 §7), read and deleted. `db` stays open.
 */
export async function showBytes(
    db: DatabaseSync,
    dir: string,
): Promise<Uint8Array> {
    await fs.promises.mkdir(dir, { recursive: true });
    const temp = path.join(dir, `copy-${randomUUID()}.dots`);
    try {
        db.prepare("VACUUM INTO ?").run(temp);
        return new Uint8Array(await fs.promises.readFile(temp));
    } finally {
        await fs.promises.rm(temp, { force: true });
    }
}

/** The show's name for people: the file's name without `.dots` */
export const showNameOf = (file: string) =>
    path.basename(file).replace(/\.dots$/i, "") || "Show"; // i18n-ignore: fallback file name
