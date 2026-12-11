import { afterEach, expect } from "vitest";
import { eq } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import {
    getCurrentUndoGroup,
    performUndo,
    transactionWithHistory,
} from "@/db-functions/history";
import { queryClient } from "@/global/queryClient";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { setSelectedMarchers } from "@/stores/SelectedMarchersStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import {
    arrangePerformersCommand,
    movePerformersCommand,
    placePerformersCommand,
} from "../arrange";
import { runPositionEdit } from "../positionEdit";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";
import type { CommandContext } from "../types";

/**
 * Arrange, Move and Place as an agent calls them (fork #1600 phase 2), and Arrange as the person's
 * Align, Distribute, Flip and Round run it. The show is `marchersAndPages`: Home and pages 1 to 6
 * of 8 counts each; page 2's box is beats 9 to 17.
 */

afterEach(() => {
    stopTimelineResolver();
    useTimelineSelectionStore.getState().reset();
    useEditorModeStore.setState({ mode: "expert" });
    setSelectedMarchers([]);
});

const positionAt = (marcherId: number, beat: number) =>
    useTimelineResolverStore.getState().resolver!.positionAt(marcherId, beat);

/** Page 2 (beats 9 to 17) by its id */
const page2Of = async (db: DbConnection) =>
    pageFlags((await readShowTiming(db)).pages).find(
        (f) => f.range?.start === 9,
    )!.page.id;

const agent = (
    db: DbConnection,
    command: Parameters<typeof runCommand>[0],
    params: unknown,
) => runCommand(command, params, { surface: "agent", db });

describeDbTests("position commands", (it) => {
    it("arrange lines marchers up at the end of the page an agent names, as one step", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page = await page2Of(db);
        const before = [8, 9, 10].map((id) => positionAt(id, 17));
        const group = await getCurrentUndoGroup(db);
        const outcome = await agent(db, arrangePerformersCommand, {
            performers: [8, 9, 10],
            // They stand side by side on page 2: a front-to-back line moves them
            op: "line_front_to_back",
            when: { page },
        });
        expect(isValidResult(outcome.result)).toBe(true);
        expect(outcome.result).toMatchObject({
            ok: true,
            target: { page, start_beat: 9, end_beat: 17 },
            changed: { marchers: [8, 9, 10] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        await timelineResolverSettled();
        const averageX = before.reduce((sum, [x]) => sum + x, 0) / 3;
        for (const [i, id] of [8, 9, 10].entries()) {
            const [x, y] = positionAt(id, 17);
            expect(x).toBeCloseTo(averageX);
            expect(y).toBeCloseTo(before[i]![1]);
        }
        await performUndo(db);
        await timelineResolverSettled();
        expect(positionAt(8, 17)).toEqual(before[0]);
    });

    it("the person's Align runs the same command on their selection and timeline", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        useTimelineSelectionStore.getState().selectRange(9, 17);
        setSelectedMarchers([{ id: 8 }, { id: 9 }] as never);
        const [x8] = positionAt(8, 17);
        const [x9] = positionAt(9, 17);
        const outcome = await runCommand(
            arrangePerformersCommand,
            { op: "line_front_to_back" },
            { surface: "person", db },
        );
        expect(outcome.result).toMatchObject({
            ok: true,
            changed: { marchers: [8, 9] },
        });
        expect(positionAt(8, 17)[0]).toBeCloseTo((x8 + x9) / 2);
        expect(positionAt(9, 17)[0]).toBeCloseTo((x8 + x9) / 2);
    });

    it("move goes a number of steps toward a sideline or side; place puts them on exact spots", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page = await page2Of(db);
        const field = await queryClient.fetchQuery(
            fieldPropertiesQueryOptions(),
        );
        const [x, y] = positionAt(8, 17);
        expect(
            (
                await agent(db, movePerformersCommand, {
                    performers: [8],
                    toward: "front",
                    steps: 4,
                    when: { page },
                })
            ).result,
        ).toMatchObject({ ok: true, changed: { marchers: [8] } });
        await timelineResolverSettled();
        expect(positionAt(8, 17)[0]).toBeCloseTo(x);
        expect(positionAt(8, 17)[1]).toBeCloseTo(y + 4 * field.pixelsPerStep);

        expect(
            (
                await agent(db, placePerformersCommand, {
                    positions: [{ performer: 9, x_steps: -8, y_steps: 12 }],
                    when: { page },
                })
            ).result,
        ).toMatchObject({ ok: true, changed: { marchers: [9] } });
        await timelineResolverSettled();
        const [px, py] = positionAt(9, 17);
        expect(
            (px - field.centerFrontPoint.xPixels) / field.pixelsPerStep,
        ).toBeCloseTo(-8);
        expect(
            (field.centerFrontPoint.yPixels - py) / field.pixelsPerStep,
        ).toBeCloseTo(12);
    });

    it("refuses unknown marchers, a missing when, and lining up just one", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page = await page2Of(db);
        const group = await getCurrentUndoGroup(db);
        expect(
            (
                await agent(db, arrangePerformersCommand, {
                    performers: [8, 9999],
                    op: "line_side_to_side",
                    when: { page },
                })
            ).result,
        ).toMatchObject({ ok: false, code: "not_found", ids: [9999] });
        expect(
            (
                await agent(db, movePerformersCommand, {
                    performers: [8],
                    toward: "back",
                    steps: 2,
                })
            ).result,
        ).toMatchObject({ ok: false, code: "invalid_params", param: "when" });
        expect(
            (
                await agent(db, arrangePerformersCommand, {
                    performers: [8],
                    op: "space_side_to_side",
                    when: { page },
                })
            ).result,
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "performers",
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });

    it("an agent's edit isn't written when the show changed between its read and its write", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page = await page2Of(db);
        const before = positionAt(8, 17);
        const ctx: CommandContext = {
            db,
            surface: "agent",
            dryRun: false,
            committed: () => false,
        };
        const result = await runPositionEdit(
            {
                marchers: [8],
                when: { page },
                // The person renames a marcher after the positions were read
                compute: async (records) => {
                    await transactionWithHistory(db, "rename", async (tx) => {
                        await tx
                            .update(schema.marchers)
                            .set({ name: "Moved on" })
                            .where(eq(schema.marchers.id, 1))
                            .run();
                    });
                    return records.map((r) => ({ ...r, x: r.x + 50 }));
                },
                summary: { done: "Done.", dryRun: "Would." },
            },
            ctx,
        );
        expect(result).toMatchObject({ ok: false, code: "stale_revision" });
        await timelineResolverSettled();
        expect(positionAt(8, 17)).toEqual(before);
    });
});
