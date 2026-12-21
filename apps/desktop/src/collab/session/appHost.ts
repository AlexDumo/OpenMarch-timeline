import { max } from "drizzle-orm";
import { db, schema } from "@/global/database/db";
import { queryClient } from "@/global/queryClient";
import { COMMANDS } from "@/commands/registry";
import { runCommand } from "@/commands/runCommand";
import {
    getCurrentUndoGroup,
    performHistoryAction,
    resetTimelineChangeLog,
} from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import type { CollabHost, RunOutcome } from "../engine/contract";

/**
 * The app's `CollabHost` (ADR 0026 §5): the engine's hands on the open show, through the
 * renderer's db and the main process. Every method runs with the engine's session lock held.
 *
 * Reopening the show from bytes (`loadShow`) swaps the file in place in main, without a window
 * reload: the engine, the socket, the page, the playhead and the selection all stay. Queries are
 * invalidated so the show is read again; selections of things that are gone drop out the way
 * they do after any delete.
 */

/** What the host needs from main: the preload's `collab` API */
export interface AppHostIpc {
    loadShow(bytes: Uint8Array): Promise<void>;
    copyShow(): Promise<Uint8Array>;
}

export interface AppHostOptions {
    readonly ipc: AppHostIpc;
    /**
     * ADR 0026 §8 checksum of the open show.
     *
     * TODO(engine-merge): `src/collab/checksum.ts` (the engine builder's) computes it; pass its
     * function here from the session mount.
     */
    readonly checksum: () => Promise<string>;
}

const commandsById = new Map(COMMANDS.map((command) => [command.id, command]));

/**
 * Runs a command entry on the `session` surface.
 *
 * TODO(engine-merge): the engine's session runner replaces this: it passes `command.context`
 * (the sender's Basic mode) to the command and tells a no-op from a write by the step it made.
 * Until then the context is dropped and the group is read after the run.
 */
async function runSessionCommand(command: {
    id: string;
    params: unknown;
    context?: unknown;
}): Promise<RunOutcome> {
    const definition = commandsById.get(command.id);
    if (!definition)
        return { kind: "noop", reason: `unknown command ${command.id}` };
    try {
        const outcome = await runCommand(definition, command.params, {
            surface: "session",
        });
        if (!outcome.result.ok)
            return { kind: "noop", reason: outcome.result.code };
        if (!outcome.committed) return { kind: "noop", reason: "unchanged" };
        return { kind: "applied", group: await getCurrentUndoGroup(db) };
    } catch (error) {
        return { kind: "failed", error };
    }
}

/** Top group of a history stack, or null when it is empty */
async function topGroup(
    table: typeof schema.history_undo | typeof schema.history_redo,
): Promise<number | null> {
    const row = await db
        .select({ group: max(table.history_group) })
        .from(table)
        .get();
    return row?.group ?? null;
}

/**
 * After the show was swapped under the renderer: forget the steps and the change log of the old
 * file (the resolver rebuilds on the log's "reset") and read everything again.
 */
export async function refreshAfterSwap(): Promise<void> {
    resetHistorySteps();
    await resetTimelineChangeLog(db);
    await queryClient.invalidateQueries();
}

export function createAppHost({ ipc, checksum }: AppHostOptions): CollabHost {
    return {
        runCommand: runSessionCommand,
        async runHistory(action, expectGroup) {
            // Only the group the entry names: anything else on top makes it a no-op (§6)
            const top = await topGroup(
                action === "undo" ? schema.history_undo : schema.history_redo,
            );
            if (top !== expectGroup)
                return { kind: "noop", reason: "not_on_top" };
            try {
                const response = await performHistoryAction(action, db);
                if (response.failure)
                    return { kind: "failed", error: response.failure };
                void queryClient.invalidateQueries();
                return {
                    kind: "applied",
                    group: await topGroup(
                        action === "undo"
                            ? schema.history_redo
                            : schema.history_undo,
                    ),
                };
            } catch (error) {
                return { kind: "failed", error };
            }
        },
        async loadShow(bytes) {
            await ipc.loadShow(bytes);
            await refreshAfterSwap();
        },
        copyShow: () => ipc.copyShow(),
        checksum,
        async historyTops() {
            const [undo, redo] = await Promise.all([
                topGroup(schema.history_undo),
                topGroup(schema.history_redo),
            ]);
            return { undo, redo };
        },
    };
}
