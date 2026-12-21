import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import {
    handleSqlProxyWithDb,
    handleSqlReadBatchWithDb,
} from "@/../electron/database/sqlProxy";
import { createSqlReadBatch } from "@/global/database/sqlReadBatch";
import type { DbConnection } from "@/db-functions/types";
import {
    applyShowChanges,
    startShowCapture,
    writeSequences,
    type ShowCapture,
} from "@/../electron/database/showChanges";
import type { CollabHost } from "../engine/contract";
import type * as ClientModules from "./clientModules";

/**
 * A `CollabHost` over a node:sqlite file (ADR 0026, the convergence harness): one headless
 * client's show. It runs commands exactly as the app does (registry, `runCommand` surface
 * `session`, `transactionWithHistory`), through drizzle's sqlite-proxy like the app's renderer.
 *
 * The app keeps its show state in module singletons (the history lock and step record, the
 * timeline resolver, the query client, the show revision), so two clients in one process need
 * two copies of those modules: `isolatedClient.ts` gives each client its own (`modules`).
 */

/** One node:sqlite connection that `loadShow` can swap for a new file under the same drizzle db */
export class SqliteFile {
    raw: DatabaseSync;
    /**
     * `pragmas` run on every open, e.g. `PRAGMA reverse_unordered_selects = ON` on one client to
     * catch reads that rely on row order (ADR 0026 §13)
     */
    constructor(
        readonly file: string,
        private readonly pragmas: readonly string[] = [],
    ) {
        this.raw = this.open();
    }

    private open(): DatabaseSync {
        const raw = new DatabaseSync(this.file);
        for (const pragma of this.pragmas) raw.exec(pragma);
        return raw;
    }

    /** drizzle over whatever file is open now: the app's renderer db, for this client */
    orm(schema: Record<string, unknown>): DbConnection {
        return drizzle(
            async (sql, params, method) =>
                handleSqlProxyWithDb(this.raw, sql, params, method),
            createSqlReadBatch(async (queries) =>
                handleSqlReadBatchWithDb(this.raw, queries),
            ),
            { schema, casing: "snake_case" },
        ) as unknown as DbConnection;
    }

    replace(bytes: Uint8Array): void {
        this.raw.close();
        fs.writeFileSync(this.file, bytes);
        this.raw = this.open();
    }

    copy(): Uint8Array {
        const temp = path.join(
            os.tmpdir(),
            `openmarch-collab-${process.pid}-${Math.random().toString(36).slice(2)}.dots`,
        );
        try {
            this.raw.exec(`VACUUM INTO '${temp.replace(/'/g, "''")}'`);
            return new Uint8Array(fs.readFileSync(temp));
        } finally {
            fs.rmSync(temp, { force: true });
        }
    }

    close(): void {
        this.raw.close();
    }
}

export interface HeadlessHost extends CollabHost {
    readonly db: DbConnection;
    readonly file: SqliteFile;
    readonly modules: typeof ClientModules;
    /** Stops this client's resolver and closes its file */
    close(): void;
}

/**
 * The host for one client. `modules` must be this client's own copy (`importClientModules`);
 * `db` is the connection those modules write through (their `@/global/database/db`).
 */
export async function createHeadlessHost({
    file,
    db,
    modules,
    rowChanges = false,
}: {
    file: SqliteFile;
    db: DbConnection;
    modules: typeof ClientModules;
    /**
     * Send each edit as its row changes (council 2's verdict) instead of whole shows: the host
     * gets the contract's capture methods and its checksum leaves history out
     */
    rowChanges?: boolean;
}): Promise<HeadlessHost> {
    const ops = modules.sessionShowOps(db, modules.registryLookup(), {
        historyInChecksum: !rowChanges,
    });
    let capture: ShowCapture | null = null;
    const changes: Partial<CollabHost> = rowChanges
        ? {
              async captureStart() {
                  capture?.cancel();
                  capture = startShowCapture(file.raw);
              },
              async captureEnd() {
                  const ended = capture?.end() ?? null;
                  capture = null;
                  return ended;
              },
              applyChanges: (payload) =>
                  modules.runSessionRowChanges(db, async () => {
                      applyShowChanges(file.raw, payload);
                  }),
              async restoreSequences(sequences) {
                  writeSequences(file.raw, sequences);
              },
          }
        : {};
    /** The app's open, minus its open-time writes: a fresh history record and resolver */
    const opened = async () => {
        modules.resetHistorySteps();
        modules.queryClient.clear();
        await modules.resetTimelineChangeLog(db);
        await modules.timelineResolverSettled();
    };
    await modules.startTimelineResolver(db);
    await opened();
    return {
        db,
        file,
        modules,
        ...ops,
        ...changes,
        async loadShow(bytes) {
            capture?.cancel();
            capture = null;
            // No read or write of the old file is running while it is swapped
            await modules.withTimelineWriteLock(async () =>
                file.replace(bytes),
            );
            await opened();
        },
        copyShow: () => modules.withTimelineWriteLock(async () => file.copy()),
        close() {
            modules.stopTimelineResolver();
            file.close();
        },
    };
}
