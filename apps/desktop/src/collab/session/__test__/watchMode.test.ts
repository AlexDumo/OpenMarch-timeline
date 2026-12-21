/* eslint-disable max-lines-per-function */
import { afterEach, expect, vi } from "vitest";
import { count } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import {
    NotInSessionError,
    setSessionWriteGate,
    transactionWithHistory,
} from "@/db-functions/history";
import { isActionOffInWorkspace } from "@/shortcuts/workspaceActions";
import { sessionWritePolicy } from "../sessionRuntime";
import {
    mainWriterOf,
    refuseWhileWatching,
    setWatchedWriter,
    startWatchMode,
    watchingRefusalText,
} from "../watchMode";

/** A watch-only seat's gate (docs: council-3 watch NOTES): every write is refused out loud */

let stopWatching: (() => void) | null = null;
afterEach(() => {
    stopWatching?.();
    stopWatching = null;
    setSessionWriteGate(null);
});

const tagCount = async (db: DbConnection) =>
    (await db.select({ n: count() }).from(schema.tags).get())!.n;

const t = (key: string, params?: Record<string, string | number>) =>
    params ? `${key} ${JSON.stringify(params)}` : key;

describeDbTests("watch-only seat", (it) => {
    it("refuses a write through the session gate, says so once, and writes nothing", async ({
        db,
    }) => {
        const notify = vi.fn();
        const notAvailable = vi.fn();
        const submitReplace = vi.fn();
        stopWatching = startWatchMode(notify);
        setWatchedWriter("Alex");
        setSessionWriteGate({
            policy: sessionWritePolicy(notAvailable),
            submitReplace,
        });

        // moveMarchersFromFlagInstead is a write the policy would send as a replace for an editor
        await expect(
            transactionWithHistory(
                db,
                "moveMarchersFromFlagInstead",
                async (tx) => {
                    await tx.insert(schema.tags).values({ name: "x" }).run();
                },
            ),
        ).rejects.toBeInstanceOf(NotInSessionError);
        expect(await tagCount(db)).toBe(0);
        expect(notify).toHaveBeenCalledTimes(1);
        // Not the "Not available in a session yet" refusal, and nothing sent
        expect(notAvailable).not.toHaveBeenCalled();
        expect(submitReplace).not.toHaveBeenCalled();
        expect(watchingRefusalText(t)).toBe(
            'collab.watch.refusal {"name":"Alex"}',
        );
    });

    it("an editor's gate is untouched", async () => {
        const notAvailable = vi.fn();
        const policy = sessionWritePolicy(notAvailable);
        expect(refuseWhileWatching("anything")).toBe(false);
        expect(policy("moveMarchersFromFlagInstead")).toBe("replace");
        expect(notAvailable).not.toHaveBeenCalled();
    });

    it("turns editing actions off and keeps navigation and playback on", () => {
        stopWatching = startWatchMode(() => {});
        expect(isActionOffInWorkspace("performUndo")).toBe(true);
        expect(isActionOffInWorkspace("performRedo")).toBe(true);
        expect(isActionOffInWorkspace("playPause")).toBe(false);
        expect(isActionOffInWorkspace("nextPage")).toBe(false);
        stopWatching();
        stopWatching = null;
        expect(isActionOffInWorkspace("performUndo")).toBe(false);
    });

    it("the main writer is the first editor present, never a watcher or me", () => {
        const people = [
            { id: "me", isMe: true, connected: true },
            { id: "w", isMe: false, connected: true, role: "watch" as const },
            { id: "gone", isMe: false, connected: false },
            { id: "alex", isMe: false, connected: true },
            { id: "sam", isMe: false, connected: true },
        ];
        expect(mainWriterOf(people)?.id).toBe("alex");
        expect(mainWriterOf(people.slice(0, 3))).toBeNull();
        setWatchedWriter(null);
        stopWatching = startWatchMode(() => {});
        expect(watchingRefusalText(t)).toBe("collab.watch.refusalNoWriter");
    });
});
