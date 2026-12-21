import { randomUUID } from "node:crypto";
import * as os from "node:os";
import * as fs from "node:fs";
import * as path from "node:path";
import { dialog, ipcMain, type BrowserWindow } from "electron";
import * as DatabaseServices from "../../database/database.services";
import {
    MAX_SUPPORTED_USER_VERSION,
    MIN_SUPPORTED_USER_VERSION,
} from "../../database/fileVersion";
import {
    COLLAB_CHANNELS,
    type CollabFlowError,
    type CollabFlowResult,
    type CollabJoinRequest,
    type CollabMakePrepared,
    type CollabMakeRequest,
    type CollabSaveCopyResult,
    type CollabSessionInfo,
} from "../../../src/collab/session/ipc";
import {
    formatJoinLink,
    parseJoinLink,
    socketUrl,
    type JoinLink,
} from "../../../src/collab/session/joinLink";
import {
    cleanUserName,
    parseServerUrl,
} from "../../../src/collab/session/settings";
import {
    CollabHttpError,
    createSession,
    downloadSnapshot,
    uploadReplacement,
    uploadSnapshot,
} from "./http";
import { preflightJoin } from "./preflight";
import {
    applyShowChanges,
    startShowCapture,
    writeSequences,
    type CapturedChanges,
    type ShowCapture,
} from "../../database/showChanges";
import {
    byteHash,
    clearCollabFolder,
    collabRoot,
    copyShowForSession,
    removeSessionDir,
    SESSION_SHOW_FILE,
    sessionDir,
    showBytes,
    showNameOf,
    snapshotFile,
    writeFileAtomic,
} from "./sessionFiles";
import {
    closeSocket,
    leaveAllSockets,
    openSocket,
    sendOnSocket,
} from "./socketRelay";

/**
 * The main process's part of collaborative sessions (ADR 0026): making one from the open show,
 * joining one, the session's show file in `userData/collab/<sessionId>/`, and the socket and HTTP
 * calls the renderer's engine makes. Registered only from `index.ts`; with the setting off the
 * renderer never calls it and nothing here runs, apart from clearing old session folders at
 * startup.
 *
 * The session's show opens in place, never through a working copy (ADR 0018): the working-copy
 * publisher never sees it, so it can't be published over the person's `.dots`, which stays as it
 * was at upload. Titles say "<show> (shared)"; Save a copy… writes it where the person picks.
 */

export interface CollabMainDeps {
    readonly getWindow: () => BrowserWindow | null;
    readonly appVersion: string;
    readonly userData: () => string;
    /** Publishes and releases the open show's working copy; false if the person cancelled */
    readonly endWorkingCopy: (reason: string) => Promise<boolean>;
    /** Runs `open` after any open or close that is running (`withOpenLock`) */
    readonly withOpenLock: <T>(open: () => Promise<T>) => Promise<T>;
    readonly closeView3dWindow: () => void;
    /** Opens a show file the normal way (`setActiveDb`), reloading the window */
    readonly reopenShow: (file: string) => Promise<number>;
    /** Writes a consistent copy of the open show to `target` (File ▸ Save a Copy's writer) */
    readonly writeShowCopyTo: (target: string) => Promise<void>;
    /** The window title for a session's show */
    readonly sharedTitle: (showName: string) => string;
    readonly saveDialogText: () => { button: string; filterName: string };
    /** The application menu changed (Leave session comes and goes) */
    readonly onSessionChanged: () => void;
}

interface Session extends CollabSessionInfo {
    readonly dir: string;
    readonly link: JoinLink;
    /** The person's own file this session was made from, if it was made here */
    readonly sourcePath: string | null;
}

interface PendingMake {
    readonly dir: string;
    readonly sourcePath: string;
    readonly showName: string;
    readonly fileVersion: string;
}

let deps: CollabMainDeps | null = null;
let session: Session | null = null;
let pendingMake: PendingMake | null = null;

const need = () => {
    if (!deps) throw new Error("Collaboration isn't set up");
    return deps;
};

/** Whether the open show is a session's */
export const collabSessionActive = (): boolean => session !== null;

/** Where Save a copy… starts: beside the person's own file when there is one */
export const collabSaveCopyFolder = (): string | null =>
    session?.sourcePath ? path.dirname(session.sourcePath) : null;

const info = (s: Session): CollabSessionInfo => ({
    sessionId: s.sessionId,
    origin: s.origin,
    token: s.token,
    joinUrl: s.joinUrl,
    clientId: s.clientId,
    userName: s.userName,
    showName: s.showName,
    appVersion: s.appVersion,
    fileVersion: s.fileVersion,
    madeHere: s.madeHere,
    ...(s.watchOnly ? { watchOnly: true } : {}),
});

const failed = (error: unknown): CollabFlowError => {
    console.error("Collaboration:", error);
    if (error instanceof CollabHttpError)
        return {
            ok: false,
            kind: "network",
            message: `${error.status}`,
        };
    if (error instanceof TypeError)
        // fetch's own failure: no server there, or the network is down
        return { ok: false, kind: "network", message: error.message };
    return {
        ok: false,
        kind: "failed",
        message: error instanceof Error ? error.message : String(error),
    };
};

/**
 * Opens the session's show file in place as the current show, without a reload (the renderer's
 * engine lives on). Synchronous from closing the old connection to opening the new one, so no
 * IPC call lands in between.
 */
function openInPlace(file: string): void {
    DatabaseServices.closeDatabase();
    const status = DatabaseServices.setDbPath(file);
    if (status !== 200)
        throw new Error(`The session's show didn't open (${status})`);
}

/** Ends the session on this computer: sockets say `leave` and close; its folder goes later */
function forgetSession(): Session | null {
    const ended = session;
    session = null;
    pendingMake = null;
    leaveAllSockets();
    if (ended) need().onSessionChanged();
    return ended;
}

/**
 * Another show is opening or the show is closing (`setActiveDbNow`, `closeCurrentFileNow`): the
 * session ends here. The caller closes the database; the folder is removed after it.
 */
export function endCollabSessionForOpen(): void {
    const ended = forgetSession();
    if (ended) setTimeout(() => removeSessionDir(ended.dir), 1000);
}

/**
 * After an open (`setActiveDbNow`): if another show replaced the session's, the session ends. An
 * open that stopped and left the session's show open leaves the session as it was.
 */
export function endCollabSessionIfShowChanged(): void {
    if (!session) return;
    if (
        DatabaseServices.getDbPath() ===
        path.join(session.dir, SESSION_SHOW_FILE)
    )
        return;
    endCollabSessionForOpen();
}

function reloadAsSession(s: Session) {
    session = s;
    pendingMake = null;
    need().onSessionChanged();
    const win = need().getWindow();
    win?.setTitle(need().sharedTitle(s.showName));
    win?.webContents.reload();
}

// ---------------------------------------------------------------------------------------------
// Make collaborative

/**
 * Step 1: publish the person's show, copy it into a new session folder with its history emptied,
 * and open the copy in place, so the renderer can compute its checksum (ADR 0026 §3, §8).
 */
async function makePrepare(): Promise<CollabMakePrepared | CollabFlowError> {
    if (session) return { ok: false, kind: "alreadyInSession" };
    const d = need();
    return d.withOpenLock(async () => {
        const sourcePath = DatabaseServices.getDbPath();
        if (!sourcePath || !DatabaseServices.databaseIsReady())
            return { ok: false, kind: "noShow" } as const;
        // The renderer's reads wait out the switch instead of failing on a closed show
        const suspension = DatabaseServices.suspendSqlProxy(
            "the show is being made collaborative",
        );
        try {
            // Publish the working copy so the file is current, and let go of it (ADR 0018)
            if (!(await d.endWorkingCopy("collab")))
                return { ok: false, kind: "cancelled" } as const;
            DatabaseServices.closeDatabase();
            const dir = path.join(
                collabRoot(d.userData()),
                `new-${randomUUID()}`,
            );
            const copy = path.join(dir, SESSION_SHOW_FILE);
            const fileVersion = String(copyShowForSession(sourcePath, copy));
            openInPlace(copy);
            const showName = showNameOf(sourcePath);
            pendingMake = { dir, sourcePath, showName, fileVersion };
            return { ok: true, showName, fileVersion } as const;
        } catch (error) {
            // Back to the person's own show
            try {
                if (!DatabaseServices.getDbPath()) openInPlace(sourcePath);
            } catch (reopenError) {
                console.error("Couldn't reopen the show", reopenError);
            }
            return failed(error);
        } finally {
            DatabaseServices.resumeSqlProxy(suspension);
        }
    });
}

/** Step 2: upload the prepared copy, move it to the session's folder and reload into the session */
async function makeCreate(request: unknown): Promise<CollabFlowResult> {
    const d = need();
    const pending = pendingMake;
    if (!pending) return { ok: false, kind: "noShow" };
    const { serverUrl, userName, checksum } = (request ??
        {}) as Partial<CollabMakeRequest>;
    const origin = parseServerUrl(serverUrl);
    if (!origin || typeof checksum !== "string" || !checksum)
        return { ok: false, kind: "failed", message: "bad request" };
    try {
        const db = DatabaseServices.connect();
        let bytes: Uint8Array;
        try {
            bytes = await showBytes(db, pending.dir);
        } finally {
            db.close();
        }
        const created = await createSession(origin, bytes, {
            appVersion: d.appVersion,
            fileVersion: pending.fileVersion,
            showName: pending.showName,
            checksum,
        });
        return await d.withOpenLock(async () => {
            const dir = sessionDir(d.userData(), created.link.sessionId);
            // The engine's first download of snapshot 0 is this file
            await writeFileAtomic(snapshotFile(pending.dir, 0), bytes);
            // The copy moves to the session's folder. Synchronous from the close to the open, so
            // no query from the renderer lands on a closed show
            DatabaseServices.closeDatabase();
            fs.rmSync(dir, { recursive: true, force: true });
            fs.renameSync(pending.dir, dir);
            const show = path.join(dir, SESSION_SHOW_FILE);
            openInPlace(show);
            reloadAsSession({
                sessionId: created.link.sessionId,
                origin: created.link.origin,
                token: created.link.token,
                joinUrl: formatJoinLink(created.link),
                clientId: randomUUID(),
                userName: cleanUserName(userName),
                showName: pending.showName,
                appVersion: d.appVersion,
                fileVersion: pending.fileVersion,
                madeHere: true,
                dir,
                link: created.link,
                sourcePath: pending.sourcePath,
            });
            return { ok: true } as const;
        });
    } catch (error) {
        return failed(error);
    }
}

/** Gives up on making a session: reopens the person's own show */
async function makeAbort(): Promise<number> {
    const pending = pendingMake;
    pendingMake = null;
    if (!pending) return 0;
    const status = await need().reopenShow(pending.sourcePath);
    removeSessionDir(pending.dir);
    return status;
}

// ---------------------------------------------------------------------------------------------
// Join

async function join(request: unknown): Promise<CollabFlowResult> {
    const d = need();
    if (session) return { ok: false, kind: "alreadyInSession" };
    const { joinUrl, userName, watchOnly } = (request ??
        {}) as Partial<CollabJoinRequest>;
    const watch = watchOnly === true;
    const link = typeof joinUrl === "string" ? parseJoinLink(joinUrl) : null;
    if (!link) return { ok: false, kind: "badLink" };
    const name = cleanUserName(userName);
    const clientId = randomUUID();
    try {
        // Ask first: nothing on this computer changes if the referee says no
        const checked = await preflightJoin({
            link,
            clientId,
            userName: name,
            ...(watch ? { watchOnly: true } : {}),
            appVersion: d.appVersion,
            maxFileVersion: MAX_SUPPORTED_USER_VERSION,
            minFileVersion: MIN_SUPPORTED_USER_VERSION,
        });
        if (checked.kind === "network")
            return { ok: false, kind: "network", message: checked.message };
        if (checked.kind === "refused")
            return {
                ok: false,
                kind: "refused",
                code: checked.code,
                appVersion: d.appVersion,
                ...(checked.required ? { required: checked.required } : {}),
            };
        const { welcome, fileVersion } = checked;
        const bytes = await downloadSnapshot(link, welcome.snapshot.seq);
        if (
            welcome.snapshot.byteHash &&
            byteHash(bytes) !== welcome.snapshot.byteHash.toLowerCase()
        )
            return {
                ok: false,
                kind: "failed",
                message: "The downloaded show doesn't match its hash",
            };
        return await d.withOpenLock(async () => {
            // The session's files first, so nothing below can fail after the person's show closed
            const dir = sessionDir(d.userData(), link.sessionId);
            await fs.promises.rm(dir, { recursive: true, force: true });
            const show = path.join(dir, SESSION_SHOW_FILE);
            await writeFileAtomic(show, bytes);
            await writeFileAtomic(
                snapshotFile(dir, welcome.snapshot.seq),
                bytes,
            );
            // The renderer's reads wait out the switch instead of failing on a closed show
            const suspension = DatabaseServices.suspendSqlProxy(
                "a collaborative session is opening",
            );
            try {
                // The person's show: published and released first (they may cancel)
                if (DatabaseServices.getDbPath()) {
                    if (!(await d.endWorkingCopy("collab"))) {
                        removeSessionDir(dir);
                        return { ok: false, kind: "cancelled" } as const;
                    }
                    DatabaseServices.closeDatabase();
                }
                d.closeView3dWindow();
                try {
                    openInPlace(show);
                } catch (error) {
                    // Nothing is open now: back to the launch page, which says why
                    removeSessionDir(dir);
                    need().getWindow()?.webContents.reload();
                    throw error;
                }
            } finally {
                DatabaseServices.resumeSqlProxy(suspension);
            }
            reloadAsSession({
                sessionId: link.sessionId,
                origin: link.origin,
                token: link.token,
                joinUrl: formatJoinLink(link),
                clientId,
                userName: name,
                showName: welcome.session.showName || showNameOf(show),
                appVersion: d.appVersion,
                fileVersion,
                madeHere: false,
                ...(watch ? { watchOnly: true } : {}),
                dir,
                link,
                sourcePath: null,
            });
            return { ok: true } as const;
        });
    } catch (error) {
        return failed(error);
    }
}

// ---------------------------------------------------------------------------------------------
// The engine's host and transport calls

const requireSession = (): Session => {
    if (!session) throw new Error("No collaborative session");
    return session;
};

/** Replaces the session's show with `bytes`, without a reload (a snapshot or an ordered replace) */
async function loadShow(bytes: unknown): Promise<void> {
    const s = requireSession();
    if (!(bytes instanceof Uint8Array)) throw new Error("bad bytes");
    const show = path.join(s.dir, SESSION_SHOW_FILE);
    const next = path.join(s.dir, `next-${randomUUID()}.dots`);
    await fs.promises.writeFile(next, bytes);
    try {
        // A capture belongs to the connection about to close
        capture?.cancel();
        capture = null;
        // From here on synchronous: nothing reads between the close and the open
        DatabaseServices.closeDatabase();
        fs.renameSync(next, show);
        openInPlace(show);
    } catch (error) {
        await fs.promises.rm(next, { force: true });
        // Keep the show that was there open
        if (!DatabaseServices.getDbPath()) openInPlace(show);
        throw error;
    }
}

/* Row changes (council 2's verdict): captured on, and applied to, the editor's own connection */

let capture: ShowCapture | null = null;

function captureStart(): void {
    requireSession();
    capture?.cancel();
    capture = startShowCapture(DatabaseServices.sessionShowConnection());
}

function captureEnd(): CapturedChanges | null {
    const ended = capture?.end() ?? null;
    capture = null;
    return ended;
}

const isPairs = (value: unknown): value is [string, unknown][] =>
    Array.isArray(value) &&
    value.every(
        (pair) =>
            Array.isArray(pair) &&
            pair.length === 2 &&
            typeof pair[0] === "string",
    );

function applyChanges(payload: unknown): void {
    requireSession();
    const given = payload as { changes?: unknown; sequences?: unknown } | null;
    if (
        !given ||
        !isPairs(given.changes) ||
        !given.changes.every(([, data]) => typeof data === "string") ||
        !isPairs(given.sequences) ||
        !given.sequences.every(([, seq]) => typeof seq === "number")
    )
        throw new Error("bad changes");
    applyShowChanges(DatabaseServices.sessionShowConnection(), {
        changes: given.changes as [string, string][],
        sequences: given.sequences as [string, number][],
    });
}

function restoreSequences(sequences: unknown): void {
    requireSession();
    if (
        !isPairs(sequences) ||
        !sequences.every(([, seq]) => seq === null || typeof seq === "number")
    )
        throw new Error("bad sequences");
    writeSequences(
        DatabaseServices.sessionShowConnection(),
        sequences as [string, number | null][],
    );
}

async function copyShow(): Promise<Uint8Array> {
    const s = requireSession();
    const db = DatabaseServices.connect();
    try {
        return await showBytes(db, s.dir);
    } finally {
        db.close();
    }
}

/** Save a copy…: the session's show, wherever the person picks */
export async function saveSessionCopy(): Promise<CollabSaveCopyResult> {
    const s = requireSession();
    const d = need();
    const win = d.getWindow();
    if (!win) return "failed";
    const text = d.saveDialogText();
    const folder = collabSaveCopyFolder();
    const result = await dialog.showSaveDialog(win, {
        buttonLabel: text.button,
        defaultPath: folder
            ? path.join(folder, `${s.showName}.dots`)
            : `${s.showName}.dots`,
        filters: [{ name: text.filterName, extensions: ["dots"] }],
    });
    if (result.canceled || !result.filePath) return "cancelled";
    try {
        await d.writeShowCopyTo(path.resolve(result.filePath));
        return "saved";
    } catch (error) {
        console.error("Couldn't save a copy of the session's show", error);
        return "failed";
    }
}

async function getSnapshot(seq: unknown): Promise<Uint8Array> {
    const s = requireSession();
    if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0)
        throw new Error("bad seq");
    // The one this app uploaded or downloaded to join is already here
    try {
        return new Uint8Array(
            await fs.promises.readFile(snapshotFile(s.dir, seq)),
        );
    } catch {
        return downloadSnapshot(s.link, seq);
    }
}

async function leave(): Promise<void> {
    const d = need();
    await d.withOpenLock(async () => {
        const ended = forgetSession();
        DatabaseServices.closeDatabase();
        if (ended) removeSessionDir(ended.dir);
        const win = d.getWindow();
        win?.setTitle("OpenMarch"); // i18n-ignore: product name
        win?.webContents.reload();
    });
}

/** Registers the IPC handlers. Call once, from `index.ts` */
export function initCollabMain(next: CollabMainDeps): void {
    deps = next;
    // v1 never resumes a session after a restart (ADR 0026 §14)
    clearCollabFolder(next.userData());

    const isEditor = (sender: Electron.WebContents) =>
        next.getWindow()?.webContents === sender;
    const handle = (
        channel: string,
        handler: (...args: unknown[]) => unknown,
    ) =>
        ipcMain.handle(channel, (event, ...args: unknown[]) => {
            if (!isEditor(event.sender))
                throw new Error(
                    "Only the editor window takes part in sessions",
                );
            return handler(...args);
        });

    handle(COLLAB_CHANNELS.state, () => (session ? info(session) : null));
    handle(COLLAB_CHANNELS.defaultName, () => {
        try {
            return cleanUserName(os.userInfo().username);
        } catch {
            return "";
        }
    });
    handle(COLLAB_CHANNELS.makePrepare, () => makePrepare());
    handle(COLLAB_CHANNELS.makeCreate, (request) => makeCreate(request));
    handle(COLLAB_CHANNELS.makeAbort, () => makeAbort());
    handle(COLLAB_CHANNELS.join, (request) => join(request));
    handle(COLLAB_CHANNELS.loadShow, (bytes) => loadShow(bytes));
    handle(COLLAB_CHANNELS.copyShow, () => copyShow());
    handle(COLLAB_CHANNELS.captureStart, () => captureStart());
    handle(COLLAB_CHANNELS.captureEnd, () => captureEnd());
    handle(COLLAB_CHANNELS.applyChanges, (payload) => applyChanges(payload));
    handle(COLLAB_CHANNELS.restoreSequences, (sequences) =>
        restoreSequences(sequences),
    );
    handle(COLLAB_CHANNELS.saveCopy, () => saveSessionCopy());
    handle(COLLAB_CHANNELS.leave, () => leave());
    handle(COLLAB_CHANNELS.getSnapshot, (seq) => getSnapshot(seq));
    handle(COLLAB_CHANNELS.putSnapshot, (seq, bytes) => {
        const s = requireSession();
        if (typeof seq !== "number" || !(bytes instanceof Uint8Array))
            throw new Error("bad snapshot");
        return uploadSnapshot(s.link, seq, s.clientId, bytes);
    });
    handle(COLLAB_CHANNELS.putUpload, (clientSeq, bytes) => {
        const s = requireSession();
        if (typeof clientSeq !== "number" || !(bytes instanceof Uint8Array))
            throw new Error("bad upload");
        return uploadReplacement(s.link, s.clientId, clientSeq, bytes);
    });
    ipcMain.handle(COLLAB_CHANNELS.socketOpen, (event) => {
        if (!isEditor(event.sender)) throw new Error("not the editor");
        const s = requireSession();
        return openSocket(event.sender, socketUrl(s.link));
    });
    ipcMain.on(COLLAB_CHANNELS.socketSend, (event, id: unknown, text) => {
        if (!isEditor(event.sender)) return;
        if (typeof id === "number" && typeof text === "string")
            sendOnSocket(id, text);
    });
    ipcMain.on(
        COLLAB_CHANNELS.socketClose,
        (event, id: unknown, code: unknown, reason: unknown) => {
            if (!isEditor(event.sender) || typeof id !== "number") return;
            closeSocket(
                id,
                typeof code === "number" ? code : 1000,
                typeof reason === "string" ? reason : "closed",
            );
        },
    );
}
