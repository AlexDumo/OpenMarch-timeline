/**
 * Row changes of one finished edit, for collaborative sessions (council 2's verdict, step 1):
 * capture them with SQLite's session extension while the edit runs, and apply them on another
 * client's copy of the same show. `node:sqlite` (Node 24, Electron 43) exposes both
 * (`createSession`, `applyChangeset`).
 *
 * No Electron imports: the main process uses it on the open show, and the headless collaboration
 * harness uses it on its own node:sqlite files.
 *
 * What is shared is what the session's checksum hashes: the show's own tables. Each client's undo
 * and redo history, the change log, caches and per-person view state never travel.
 */
import { constants, type DatabaseSync } from "node:sqlite";

/** Tables that never travel: the same list the session checksum leaves out (`collab/checksum.ts`) */
export const UNSHARED_TABLES: ReadonlySet<string> = new Set([
    "history_undo",
    "history_redo",
    "history_stats",
    "timeline_change_log",
    "__drizzle_migrations",
    "performer_figures",
    "workspace_settings",
    "view3d_cameras",
]);

/** The end-of-edit checks an applied change must pass (ADR 0012's commit-time views) */
const VIOLATION_VIEWS = [
    "timeline_commit_violations",
    "timeline_held_violations",
    "timeline_route_violations",
] as const;

/** What one edit changed, as it travels in a `changes` entry */
export interface ShowChanges {
    /** `[table, base64 changeset]`, in the order to apply them */
    readonly changes: [string, string][];
    /** `sqlite_sequence` rows the edit moved, as `[table, seq]` */
    readonly sequences: [string, number][];
}

/** A finished capture: the changes to send, and what takes the edit's id counters back */
export interface CapturedChanges extends ShowChanges {
    /** The same `sqlite_sequence` rows as they were before the edit (null: no row yet) */
    readonly sequencesBefore: [string, number | null][];
    /** Changeset bytes in all, before base64 */
    readonly bytes: number;
}

export interface ShowCapture {
    /** Stops recording. Null when the edit changed no shared row and no id counter */
    end(): CapturedChanges | null;
    /** Stops recording and drops what was recorded */
    cancel(): void;
}

type Row = Record<string, unknown>;

const quoteIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The show's own tables, in the order they were created */
export function sharedTables(db: DatabaseSync): string[] {
    return (
        db
            .prepare(
                "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY rowid",
            )
            .all() as Row[]
    )
        .map((row) => String(row.name))
        .filter(
            (name) => !name.startsWith("sqlite_") && !UNSHARED_TABLES.has(name),
        );
}

function readSequences(db: DatabaseSync): Map<string, number> {
    const exists = db
        .prepare(
            "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sqlite_sequence'",
        )
        .get();
    const out = new Map<string, number>();
    if (!exists) return out;
    for (const row of db
        .prepare("SELECT name, seq FROM sqlite_sequence")
        .all() as Row[]) {
        const name = String(row.name);
        if (!UNSHARED_TABLES.has(name)) out.set(name, Number(row.seq));
    }
    return out;
}

/** Sets `sqlite_sequence` rows (null removes one): an applied change's, or a rewind's */
export function writeSequences(
    db: DatabaseSync,
    sequences: readonly (readonly [string, number | null])[],
): void {
    for (const [name, seq] of sequences) {
        if (UNSHARED_TABLES.has(name)) continue;
        if (seq === null) {
            db.prepare("DELETE FROM sqlite_sequence WHERE name = ?").run(name);
            continue;
        }
        const updated = db
            .prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = ?")
            .run(seq, name);
        if (Number(updated.changes) === 0)
            db.prepare(
                "INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)",
            ).run(name, seq);
    }
}

/**
 * Starts recording the row changes of the show's own tables on `db`. One session per table: a
 * session can't leave tables out, and history rows would outweigh the edit.
 */
export function startShowCapture(db: DatabaseSync): ShowCapture {
    const before = readSequences(db);
    const sessions = sharedTables(db).map(
        (table) => [table, db.createSession({ table })] as const,
    );
    let open = true;
    const close = () => {
        if (!open) return;
        open = false;
        for (const [, session] of sessions) session.close();
    };
    return {
        end() {
            if (!open) return null;
            const changes: [string, string][] = [];
            let bytes = 0;
            try {
                for (const [table, session] of sessions) {
                    const changeset = session.changeset();
                    if (changeset.length === 0) continue;
                    bytes += changeset.length;
                    changes.push([
                        table,
                        Buffer.from(changeset).toString("base64"),
                    ]);
                }
            } finally {
                close();
            }
            const after = readSequences(db);
            const sequences: [string, number][] = [];
            const sequencesBefore: [string, number | null][] = [];
            for (const [name, seq] of after)
                if (before.get(name) !== seq) {
                    sequences.push([name, seq]);
                    sequencesBefore.push([name, before.get(name) ?? null]);
                }
            if (changes.length === 0 && sequences.length === 0) return null;
            return { changes, sequences, sequencesBefore, bytes };
        },
        cancel: close,
    };
}

/** An applied change couldn't be made to fit this show: the client reloads (ADR 0026 §5) */
export class ShowChangesRefused extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ShowChangesRefused";
    }
}

export interface ApplyShowChangesResult {
    /** Whether the row checks had to be set aside (false: applied with every trigger on) */
    readonly checksSetAside: boolean;
}

/**
 * Applies another client's changes to this show, in one transaction (the caller must not be in
 * one). Under the session's compare-and-swap rule the show is exactly the one the changes were
 * made on, so a conflict is settled the sender's way: its values win, a row already gone stays
 * gone.
 *
 * First with every trigger on, which is enough for most edits (a drag). If a row check refuses a
 * state the edit only passes through (an inserted count), it is tried again with the triggers
 * that RAISE set aside inside the transaction, then the end-of-edit views and the foreign-key
 * check must come back empty, as they do after a local edit. A rollback puts the triggers back.
 *
 * The applied rows land in this client's undo history as a group of their own (the history
 * triggers stay on); the session never offers that group to Undo.
 */
export function applyShowChanges(
    db: DatabaseSync,
    payload: ShowChanges,
): ApplyShowChangesResult {
    if (db.isTransaction)
        throw new ShowChangesRefused("The show is inside a transaction");
    // Foreign keys off while applying, as the app's undo does: the sender's cascades are already
    // in its changes, and a cascade here would delete rows the sender moved before deleting their
    // parent (a cue carried to the next count, then the count deleted). The foreign-key check at
    // the end still has to come back empty. The pragma can't change inside a transaction
    const keysOn =
        (db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number })
            .foreign_keys === 1;
    if (keysOn) db.exec("PRAGMA foreign_keys = OFF");
    let lastError: unknown = null;
    try {
        for (const setAside of [false, true]) {
            db.exec("BEGIN IMMEDIATE");
            try {
                applyInTransaction(db, payload, setAside);
                db.exec("COMMIT");
                return { checksSetAside: setAside };
            } catch (error) {
                lastError = error;
                if (db.isTransaction) db.exec("ROLLBACK");
            }
        }
    } finally {
        if (keysOn) db.exec("PRAGMA foreign_keys = ON");
    }
    throw lastError instanceof ShowChangesRefused
        ? lastError
        : new ShowChangesRefused(
              `The changes couldn't be applied: ${String(lastError)}`,
          );
}

function applyInTransaction(
    db: DatabaseSync,
    payload: ShowChanges,
    setAside: boolean,
): void {
    const raising = setAside
        ? (db
              .prepare(
                  "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND sql LIKE '%RAISE%'",
              )
              .all() as Row[])
        : [];
    for (const trigger of raising)
        db.exec(`DROP TRIGGER ${quoteIdent(String(trigger.name))}`);
    // A history group of its own, apart from this client's last edit
    db.exec(
        "UPDATE history_stats SET cur_undo_group = COALESCE((SELECT MAX(history_group) FROM history_undo), 0) + 1",
    );
    const known = new Set(sharedTables(db));
    for (const [table, encoded] of payload.changes) {
        if (!known.has(table))
            throw new ShowChangesRefused(`${table} isn't a shared table`);
        let refusedBy: number | null = null;
        const applied = db.applyChangeset(Buffer.from(encoded, "base64"), {
            filter: (name) => name === table,
            onConflict: (kind) => {
                switch (kind) {
                    // Gone already (a cascade from a parent's delete ran first)
                    case constants.SQLITE_CHANGESET_NOTFOUND:
                        return constants.SQLITE_CHANGESET_OMIT;
                    // The sender's values win (clocks differ between clients; a trigger here
                    // made the row first)
                    case constants.SQLITE_CHANGESET_DATA:
                    case constants.SQLITE_CHANGESET_CONFLICT:
                        return constants.SQLITE_CHANGESET_REPLACE;
                    // Checked for the whole edit below
                    case constants.SQLITE_CHANGESET_FOREIGN_KEY:
                        return constants.SQLITE_CHANGESET_OMIT;
                    default:
                        refusedBy = kind;
                        return constants.SQLITE_CHANGESET_ABORT;
                }
            },
        });
        if (!applied)
            throw new ShowChangesRefused(
                `${table}'s changes were refused (${String(refusedBy)})`,
            );
    }
    writeSequences(db, payload.sequences);
    const views = new Set(
        (
            db
                .prepare("SELECT name FROM sqlite_schema WHERE type = 'view'")
                .all() as Row[]
        ).map((row) => String(row.name)),
    );
    for (const view of VIOLATION_VIEWS) {
        if (!views.has(view)) continue;
        const { n } = db
            .prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(view)}`)
            .get() as { n: number };
        if (Number(n) > 0)
            throw new ShowChangesRefused(`${view} has ${n} row(s)`);
    }
    const broken = db.prepare("PRAGMA foreign_key_check").all();
    if (broken.length > 0)
        throw new ShowChangesRefused(
            `${broken.length} foreign key(s) point nowhere`,
        );
    for (const trigger of raising) db.exec(String(trigger.sql));
}
