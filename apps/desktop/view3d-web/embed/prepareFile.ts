/**
 * TEMPORARY (see ../host.ts). The steps `prepare.worker.ts` runs, apart
 * from the worker so a test can run them: the app's own open steps
 * (`openShowAt` in `web/worker/index.ts`) on the web editor's SQLite
 * stand-in, in memory.
 */
import type { DatabaseSync as NodeDatabaseSync } from "node:sqlite";
import {
    DatabaseSync,
    exportDatabase,
    loadSqlite,
    writeDatabase,
} from "../../web/worker/sqlite";
import { getOrm } from "@om-electron/database/db";
import { DrizzleMigrationService } from "@om-electron/database/services/DrizzleMigrationService";
import {
    applyFileVersionDecision,
    PAGE_MODEL_USER_VERSION,
    readUserVersion,
} from "@om-electron/database/fileVersion";
import { convertFileOnOpen } from "@om-electron/database/convertOnOpen";
import type { PrepareReply } from "./prepare";

const PATH = "/embed-show.dots";

/** Brings `bytes` up to this build's format; `migrationsFolder` holds the app's migrations. */
export async function prepareFile(
    bytes: Uint8Array,
    migrationsFolder: string,
): Promise<PrepareReply> {
    await loadSqlite();
    try {
        writeDatabase(PATH, bytes);
    } catch (error) {
        return { ok: false, reason: "not-a-show", detail: String(error) };
    }
    // The stand-in has the part of node:sqlite's API the app's code uses
    const db = new DatabaseSync(PATH) as unknown as NodeDatabaseSync;
    try {
        const decision = applyFileVersionDecision(db, false);
        if (decision.action === "refuse-too-new")
            return {
                ok: false,
                reason: "too-new",
                detail: `user_version ${decision.version}`,
            };
        if (readUserVersion(db) === PAGE_MODEL_USER_VERSION) {
            const result = await convertFileOnOpen(
                PATH,
                db,
                migrationsFolder,
                { backupPath: "" },
                // Nothing to back up: the file is a copy in memory.
                {
                    backup: () => ({
                        ok: true,
                        backupPath: "",
                        userVersion: PAGE_MODEL_USER_VERSION,
                    }),
                },
            );
            if (result.status === "conversion-failed") throw result.error;
        }
        await new DrizzleMigrationService(
            getOrm(db),
            db,
        ).applyPendingMigrations(migrationsFolder);
        return { ok: true, bytes: exportDatabase(PATH) };
    } catch (error) {
        return { ok: false, reason: "failed", detail: String(error) };
    } finally {
        db.close();
    }
}
