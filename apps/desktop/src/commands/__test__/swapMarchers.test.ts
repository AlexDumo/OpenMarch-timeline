import { afterEach, expect } from "vitest";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { createItems } from "@/db-functions/items";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { setSelectedMarchers } from "@/stores/SelectedMarchersStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";
import { swapMarchersCommand } from "../swapMarchers";

/**
 * Swap marchers run headless, as an agent would call it (fork #1503): explicit ids, a result, no
 * React. The show is `marchersAndPages`, converted: page 0 plus pages 1 to 6, 8 counts each.
 */

afterEach(() => {
    stopTimelineResolver();
    useTimelineSelectionStore.getState().reset();
    useEditorModeStore.setState({ mode: "expert" });
    setSelectedMarchers([]);
});

const positionAt = (marcherId: number, beat: number) =>
    useTimelineResolverStore.getState().resolver!.positionAt(marcherId, beat);

const swap = (db: DbConnection, params: unknown, dryRun = false) =>
    runCommand(swapMarchersCommand, params, { surface: "agent", db, dryRun });

describeDbTests("swapMarchers command", (it) => {
    it("swaps two marchers at the selected move's end, as one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        useTimelineSelectionStore.getState().selectRange(9, 17);
        const a = positionAt(8, 17);
        const b = positionAt(9, 17);
        const group = await getCurrentUndoGroup(db);

        const outcome = await swap(db, { marchers: [8, 9] });
        // An agent's write carries its step's id, which only it gets (ADR 0022 §5), and what the
        // step changed: the two marchers' positions (fork #1600)
        expect(outcome.result).toEqual({
            ok: true,
            summary: "Swapped the two marchers' positions.",
            changed: { marchers: [8, 9] },
            step: expect.stringMatching(/^st_/),
            report: {
                timeline_slot_destinations: {
                    added: 0,
                    changed: 2,
                    removed: 0,
                },
            },
        });
        expect(isValidResult(outcome.result)).toBe(true);
        expect(outcome.committed).toBe(true);
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        await timelineResolverSettled();
        expect(positionAt(8, 17)).toEqual(b);
        expect(positionAt(9, 17)).toEqual(a);

        // One undo takes it all back
        await performUndo(db);
        await timelineResolverSettled();
        expect(positionAt(8, 17)).toEqual(a);
        expect(positionAt(9, 17)).toEqual(b);
    });

    it("swaps the homes when the homes are selected", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        useTimelineSelectionStore.getState().selectHome();
        const a = positionAt(2, 0);
        const b = positionAt(4, 0);
        expect((await swap(db, { marchers: [2, 4] })).result.ok).toBe(true);
        await timelineResolverSettled();
        expect(positionAt(2, 0)).toEqual(b);
        expect(positionAt(4, 0)).toEqual(a);
    });

    it("on the person's surfaces the two selected are the default; the result says it at once", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        useTimelineSelectionStore.getState().selectRange(9, 17);
        const a = positionAt(8, 17);
        const b = positionAt(9, 17);
        setSelectedMarchers([{ id: 8 }, { id: 9 }] as never);
        const outcome = await runCommand(
            swapMarchersCommand,
            {},
            { surface: "person", db },
        );
        expect(outcome.result).toMatchObject({
            ok: true,
            changed: { marchers: [8, 9] },
        });
        // No wait needed: the command awaited the resolver (ADR 0022 §4.6)
        expect(positionAt(8, 17)).toEqual(b);
        expect(positionAt(9, 17)).toEqual(a);
        // An agent gets no default from the selection
        expect(
            (
                await runCommand(
                    swapMarchersCommand,
                    {},
                    { surface: "agent", db },
                )
            ).result,
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "marchers",
        });
    });

    it("a dry run says what it would do and writes nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        useTimelineSelectionStore.getState().selectRange(9, 17);
        const before = await db
            .select()
            .from(schema.timeline_assignments)
            .all();
        const group = await getCurrentUndoGroup(db);

        const outcome = await swap(db, { marchers: [8, 9] }, true);
        expect(outcome.result).toMatchObject({
            ok: true,
            dryRun: true,
            changed: { marchers: [8, 9] },
        });
        expect(outcome.committed).toBe(false);
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(
            await db.select().from(schema.timeline_assignments).all(),
        ).toEqual(before);
    });

    it("refuses bad parameters, unknown ids and locked items, writing nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        useTimelineSelectionStore.getState().selectRange(9, 17);
        const group = await getCurrentUndoGroup(db);

        for (const params of [
            { marchers: [8] },
            { marchers: [8, 8] },
            { marchers: [8, 9, 10] },
            { marchers: ["8", "9"] },
            { marchers: [8, 9], page: 2 },
            {},
        ])
            expect((await swap(db, params)).result).toMatchObject({
                ok: false,
                code: "invalid_params",
            });

        expect((await swap(db, { marchers: [8, 9999] })).result).toEqual({
            ok: false,
            code: "not_found",
            reason: "Some ids in “marchers” aren't in the open show. Read the show again for the current ids.",
            param: "marchers",
            ids: [9999],
        });

        const firstBeat = await db
            .select({ id: schema.beats.id })
            .from(schema.beats)
            .orderBy(schema.beats.position)
            .get();
        const [item] = await createItems({
            db,
            newItems: [
                {
                    kind: "equipment",
                    home: [100, 100],
                    beatId: firstBeat!.id,
                    geometry: { outlineType: "rectangle", width: 2, depth: 1 },
                },
            ],
        });
        await timelineResolverSettled();
        const afterItem = await getCurrentUndoGroup(db);
        expect(
            (await swap(db, { marchers: [8, item!.marcher_id] })).result,
        ).toMatchObject({
            ok: false,
            code: "locked",
            ids: [item!.marcher_id],
        });
        expect(afterItem).toBe(group + 1);
        expect(await getCurrentUndoGroup(db)).toBe(afterItem);
    });

    it("refuses when the timeline won't take an edit where it is selected", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        // Nothing selected and the playhead off beat 0
        useTimelineSelectionStore.getState().seek(12);
        useTimelineSelectionStore.getState().selectNothing();
        const outcome = await swap(db, { marchers: [8, 9] });
        expect(outcome.result).toMatchObject({
            ok: false,
            code: "edit_refused",
        });
        expect(isValidResult(outcome.result)).toBe(true);
        // The person's surface gets the error to toast, as before
        expect((outcome.detail as Error).name).toBe("TimelineEditRefusedError");
    });

    it("refuses while the timeline is still loading", async ({
        db,
        marchersAndPages: _,
    }) => {
        useTimelineSelectionStore.getState().selectRange(9, 17);
        expect((await swap(db, { marchers: [8, 9] })).result).toMatchObject({
            ok: false,
            code: "not_ready",
        });
    });
});
