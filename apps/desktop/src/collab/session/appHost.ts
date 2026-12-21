import { sql } from "drizzle-orm";
import { db } from "@/global/database/db";
import { queryClient } from "@/global/queryClient";
import {
    resetTimelineChangeLog,
    runSessionRowChanges,
} from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import { checksum, readerFromDrizzle } from "../checksum";
import type { CollabHost, HostCapturedChanges } from "../engine/contract";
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
    /** Row changes (council 2's verdict); a preload without them keeps whole-show replaces */
    captureStart?(): Promise<void>;
    captureEnd?(): Promise<HostCapturedChanges | null>;
    applyChanges?(changes: {
        changes: [string, string][];
        sequences: [string, number][];
    }): Promise<void>;
    restoreSequences?(
        sequences: readonly (readonly [string, number | null])[],
    ): Promise<void>;
}

/** Whether main can capture and apply row changes: the session then sends those */
export const sendsRowChanges = (ipc: AppHostIpc): boolean =>
    Boolean(
        ipc.captureStart &&
        ipc.captureEnd &&
        ipc.applyChanges &&
        ipc.restoreSequences,
    );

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

/**
 * ADR 0026 §8 checksum of the open show (Make collaborative's, before any session runs).
 * `history: false` for a session that sends row changes, whose clients hash no history.
 */
export const openShowChecksum = (
    options: { history?: boolean } = {},
): Promise<string> =>
    checksum(
        readerFromDrizzle(
            db as unknown as { all(query: unknown): Promise<unknown[]> },
            (text) => sql.raw(text),
        ),
        options,
    );

export function createAppHost({ ipc }: { ipc: AppHostIpc }): CollabHost {
    const rowChanges = sendsRowChanges(ipc);
    return {
        ...sessionShowOps(db, undefined, { historyInChecksum: !rowChanges }),
        async loadShow(bytes) {
            await ipc.loadShow(bytes);
            await refreshAfterSwap();
        },
        copyShow: () => ipc.copyShow(),
        ...(rowChanges
            ? {
                  captureStart: () => ipc.captureStart!(),
                  captureEnd: () => ipc.captureEnd!(),
                  // Main applies the rows in one synchronous transaction; the renderer then
                  // drains the change log they filled (the field moves) and reads again what
                  // the log doesn't carry. No reload, no file swap
                  async applyChanges(changes) {
                      await runSessionRowChanges(db, () =>
                          ipc.applyChanges!(changes),
                      );
                      void queryClient.invalidateQueries();
                  },
                  restoreSequences: (sequences) =>
                      ipc.restoreSequences!(sequences),
              }
            : {}),
    };
}
