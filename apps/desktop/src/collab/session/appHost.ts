import { sql } from "drizzle-orm";
import { db } from "@/global/database/db";
import { queryClient } from "@/global/queryClient";
import { resetTimelineChangeLog } from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import { checksum, readerFromDrizzle } from "../checksum";
import type { CollabHost } from "../engine/contract";
import { sessionShowOps } from "../engine/hostCommands";

/**
 * The app's `CollabHost` (ADR 0026 §5): the engine's hands on the open show. The db half (run a
 * command or an undo/redo entry, the checksum, the history tops) is the engine's
 * `sessionShowOps`; this adds `loadShow` and `copyShow`, which go through the main process.
 * Every method runs with the engine's session lock held.
 *
 * Reopening the show from bytes (`loadShow`) swaps the file in place in main, without a window
 * reload: the engine, the socket, the page, the playhead and the selection all stay. Main opens
 * the bytes with `setDbPath` alone: none of the usual open's migrations, data moves
 * (`propTurnsToFacing`, `hiddenAppearancesToVisible`), conversion or repair, so the checksum
 * afterwards is the bytes' own. Its write probe leaves no rows. The renderer then clears the
 * change log (not hashed) and reads everything again.
 */

/** What the host needs from main: the preload's `collab` API */
export interface AppHostIpc {
    loadShow(bytes: Uint8Array): Promise<void>;
    copyShow(): Promise<Uint8Array>;
}

/**
 * After the show was swapped under the renderer: forget the steps and the change log of the old
 * file (the resolver rebuilds on the log's "reset") and read everything again.
 */
export async function refreshAfterSwap(): Promise<void> {
    resetHistorySteps();
    await resetTimelineChangeLog(db);
    // Not awaited: the engine checks the checksum next, and refetching only reads
    void queryClient.invalidateQueries();
}

/** ADR 0026 §8 checksum of the open show (Make collaborative's, before any session runs) */
export const openShowChecksum = (): Promise<string> =>
    checksum(
        readerFromDrizzle(
            db as unknown as { all(query: unknown): Promise<unknown[]> },
            (text) => sql.raw(text),
        ),
    );

export function createAppHost({ ipc }: { ipc: AppHostIpc }): CollabHost {
    return {
        ...sessionShowOps(db),
        async loadShow(bytes) {
            await ipc.loadShow(bytes);
            await refreshAfterSwap();
        },
        copyShow: () => ipc.copyShow(),
    };
}
