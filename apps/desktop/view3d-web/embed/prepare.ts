/**
 * TEMPORARY (see ../host.ts). Decides whether a show needs more than the
 * host's own migrations to open (`prepare.worker.ts`), and runs that in a
 * worker when it does.
 */
import journal from "../../electron/database/migrations/meta/_journal.json";
import { loadSql } from "../host";
import { EmbedError } from "./params";
import { NOT_A_SHOW } from "./load";

export interface PrepareRequest {
    bytes: Uint8Array;
}

export type PrepareReply =
    | { ok: true; bytes: Uint8Array }
    | {
          ok: false;
          reason: "not-a-show" | "too-new" | "failed";
          detail: string;
      };

/** A timeline file (ADR 0012 §6): the only kind the host opens without the worker. */
const TIMELINE_MODEL_USER_VERSION = 8;
const LAST_MIGRATION_MS = Math.max(...journal.entries.map((e) => e.when));

export interface FileFacts {
    userVersion: number;
    /** The newest migration the file records, or null without a migrations table. */
    lastMigrationMs: number | null;
}

/** What the decision needs from a file, read with the host's sql.js. */
export async function readFileFacts(bytes: Uint8Array): Promise<FileFacts> {
    const SQL = await loadSql();
    const db = new SQL.Database(bytes);
    try {
        const userVersion = Number(
            db.exec("PRAGMA user_version")[0]?.values[0]?.[0] ?? 0,
        );
        let lastMigrationMs: number | null = null;
        try {
            const value = db.exec(
                "SELECT MAX(created_at) FROM __drizzle_migrations",
            )[0]?.values[0]?.[0];
            lastMigrationMs = value == null ? 0 : Number(value);
        } catch {
            lastMigrationMs = null;
        }
        return { userVersion, lastMigrationMs };
    } catch (error) {
        throw new EmbedError(NOT_A_SHOW, { cause: error });
    } finally {
        db.close();
    }
}

/**
 * Whether the file needs the app's open steps: it is not a timeline file
 * (a page-era show, a parked floor-model file, or one too new, which the
 * worker refuses), or it records a migration this build doesn't, or lacks
 * one (a fork build's dates, or migrations to apply).
 */
export function needsPreparing(facts: FileFacts): boolean {
    if (facts.lastMigrationMs === null) return false;
    return (
        facts.userVersion !== TIMELINE_MODEL_USER_VERSION ||
        facts.lastMigrationMs !== LAST_MIGRATION_MS
    );
}

/** Runs `prepare.worker.ts` on `bytes`. */
export function prepareInWorker(bytes: Uint8Array): Promise<Uint8Array> {
    const worker = new Worker(new URL("./prepare.worker.ts", import.meta.url), {
        type: "module",
    });
    return new Promise<Uint8Array>((resolve, reject) => {
        worker.onmessage = (event: MessageEvent<PrepareReply>) => {
            const reply = event.data;
            if (reply.ok) resolve(reply.bytes);
            else
                reject(
                    new EmbedError(
                        reply.reason === "too-new"
                            ? "This show was saved by a newer version of OpenMarch than this viewer knows."
                            : reply.reason === "not-a-show"
                              ? NOT_A_SHOW
                              : "This show couldn't be opened. It may be damaged.",
                        { cause: new Error(reply.detail) },
                    ),
                );
        };
        worker.onerror = (event) =>
            reject(
                new EmbedError("This show couldn't be opened here.", {
                    cause: new Error(event.message),
                }),
            );
        const copy = bytes.slice();
        worker.postMessage({ bytes: copy } satisfies PrepareRequest, [
            copy.buffer,
        ]);
    }).finally(() => worker.terminate());
}

/** The show's bytes, ready for the host. */
export async function prepareShow(bytes: Uint8Array): Promise<Uint8Array> {
    return needsPreparing(await readFileFacts(bytes))
        ? prepareInWorker(bytes)
        : bytes;
}
