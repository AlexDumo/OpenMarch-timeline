import { afterEach, expect } from "vitest";
import { eq, sql } from "drizzle-orm";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { keepFixturesInPageMode } from "@/test/timelineMode";
import { convertPagesToTimeline } from "@/test/convertPages";
import { readShowTiming } from "@/timeline/showTiming";
import { pageEndBeat } from "@/timeline/timelineCanvas";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { performUndo } from "../history";
import {
    moveMarchersInTarget,
    type TimelineFinishWrite,
    type TimelineMoveResult,
} from "../timelineMoves";

keepFixturesInPageMode("its tests convert the show themselves");

/**
 * `finishWrite` (a shape recipe no move written holds, `writePlacementIn`) runs once inside the
 * edit, after the positions: one command, one transaction, one undo step (ADR 0022 §4.5, ADR 0026
 * §5). An edit that moves nobody but writes app data there still commits; one that writes neither
 * is no undo step.
 */

afterEach(() => stopTimelineResolver());

const undoSteps = async (db: DbConnection) =>
    (await db
        .select({
            steps: sql<number>`count(distinct ${schema.history_undo.history_group})`,
        })
        .from(schema.history_undo)
        .get())!.steps;

const notesOf = async (db: DbConnection, id: number) =>
    (await db
        .select({ notes: schema.marchers.notes })
        .from(schema.marchers)
        .where(eq(schema.marchers.id, id))
        .get())!.notes;

/** A finishWrite that writes a note on marcher 5 (or nothing), recording what it was given */
const noting = (write: boolean) => {
    const calls: TimelineMoveResult[] = [];
    const finishWrite: TimelineFinishWrite = async (tx, result) => {
        calls.push(result);
        if (!write) return false;
        await tx
            .update(schema.marchers)
            .set({ notes: "finished" })
            .where(eq(schema.marchers.id, 5));
        return true;
    };
    return { calls, finishWrite };
};

const setUp = async (db: DbConnection) => {
    await convertPagesToTimeline(db);
    await startTimelineResolver(db);
    const { pages } = await readShowTiming(db);
    const page = [...pages].sort((a, b) => a.order - b.order)[3]!;
    const move = (await db
        .select()
        .from(schema.timelines)
        .where(eq(schema.timelines.end_beat, pageEndBeat(page)))
        .get())!;
    return { start: move.start_beat, end: move.end_beat };
};

describeDbTests("moveMarchersInTarget's finishWrite", (it) => {
    it("writes beside the positions in the same undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { start, end } = await setUp(db);
        const before = await undoSteps(db);
        const notesBefore = await notesOf(db, 5);
        const { calls, finishWrite } = noting(true);
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start, end },
            moves: [{ marcherId: 5, x: 200, y: 210 }],
            finishWrite,
        });
        await timelineResolverSettled();
        expect(calls).toHaveLength(1);
        expect(await undoSteps(db)).toBe(before + 1);
        expect(await notesOf(db, 5)).toBe("finished");
        expect(
            useTimelineResolverStore.getState().resolver!.positionAt(5, end),
        ).toEqual([200, 210]);

        await performUndo(db);
        expect(await notesOf(db, 5)).toBe(notesBefore);
    });

    it("commits an edit that moves nobody when it wrote, and writes nothing when it didn't", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { start, end } = await setUp(db);
        const [x, y] = useTimelineResolverStore
            .getState()
            .resolver!.positionAt(5, end);
        const stay = [{ marcherId: 5, x, y }];
        const before = await undoSteps(db);

        const quiet = noting(false);
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start, end },
            moves: stay,
            finishWrite: quiet.finishWrite,
        });
        expect(quiet.calls).toHaveLength(1);
        expect(await undoSteps(db)).toBe(before);

        const writes = noting(true);
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start, end },
            moves: stay,
            finishWrite: writes.finishWrite,
        });
        expect(writes.calls).toHaveLength(1);
        expect(await undoSteps(db)).toBe(before + 1);
        expect(await notesOf(db, 5)).toBe("finished");
    });
});
