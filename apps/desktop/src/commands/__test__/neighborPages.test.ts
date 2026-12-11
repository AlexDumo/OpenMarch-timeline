import { afterEach, expect } from "vitest";
import { describeDbTests, type DbConnection } from "@/test/base";
import { getCurrentUndoGroup } from "@/db-functions/history";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { placePerformersCommand } from "../arrange";
import { clearPositionsCommand, copyPositionsCommand } from "../neighborPages";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";

/**
 * Clear this page and Next page spots as agents call them (fork #1600 phase 2). The show is
 * `marchersAndPages`: Home and pages 1 to 6 of 8 counts; page 2 is beats 9 to 17, page 3 17 to 25.
 */

afterEach(() => {
    stopTimelineResolver();
    useTimelineSelectionStore.getState().reset();
    useEditorModeStore.setState({ mode: "expert" });
});

const positionAt = (marcherId: number, beat: number) =>
    useTimelineResolverStore.getState().resolver!.positionAt(marcherId, beat);

const pageStarting = async (db: DbConnection, start: number) =>
    pageFlags((await readShowTiming(db)).pages).find(
        (f) => f.range?.start === start,
    )!.page.id;

const agent = (
    db: DbConnection,
    command: Parameters<typeof runCommand>[0],
    params: unknown,
) => runCommand(command, params, { surface: "agent", db });

describeDbTests("neighbor page commands", (it) => {
    it("clear_positions takes a marcher's own spot off the page: it follows the page before", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        // Give marcher 8 a spot of its own on page 2
        expect(
            (
                await agent(db, placePerformersCommand, {
                    positions: [{ performer: 8, x_steps: 0, y_steps: 30 }],
                    when: { page: page2 },
                })
            ).result.ok,
        ).toBe(true);
        await timelineResolverSettled();
        const page1Spot = positionAt(8, 9);
        expect(positionAt(8, 17)).not.toEqual(page1Spot);

        const group = await getCurrentUndoGroup(db);
        const outcome = await agent(db, clearPositionsCommand, {
            performers: [8],
            page: page2,
        });
        expect(isValidResult(outcome.result)).toBe(true);
        expect(outcome.result).toMatchObject({
            ok: true,
            target: { page: page2 },
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        await timelineResolverSettled();
        expect(positionAt(8, 17)).toEqual(page1Spot);
    });

    it("copy_positions from the next page gives marchers their spots there", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const page3 = await pageStarting(db, 17);
        await agent(db, placePerformersCommand, {
            positions: [{ performer: 8, x_steps: 4, y_steps: 20 }],
            when: { page: page3 },
        });
        await timelineResolverSettled();
        const page3Spot = positionAt(8, 25);
        const outcome = await agent(db, copyPositionsCommand, {
            performers: [8],
            page: page2,
            from: "next_page",
        });
        expect(outcome.result).toMatchObject({ ok: true });
        await timelineResolverSettled();
        expect(positionAt(8, 17)).toEqual(page3Spot);
    });

    it("refuses the first page, unknown pages and an empty list, writing nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const home = pageFlags((await readShowTiming(db)).pages)[0]!.page.id;
        const group = await getCurrentUndoGroup(db);
        expect(
            (
                await agent(db, clearPositionsCommand, {
                    performers: "all",
                    page: home,
                })
            ).result,
        ).toMatchObject({ ok: false, code: "edit_refused" });
        expect(
            (
                await agent(db, clearPositionsCommand, {
                    performers: [8],
                    page: 9999,
                })
            ).result,
        ).toMatchObject({ ok: false, code: "not_found" });
        expect(
            (
                await agent(db, copyPositionsCommand, {
                    performers: [],
                    page: home,
                    from: "next_page",
                })
            ).result,
        ).toMatchObject({ ok: false, code: "invalid_params" });
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });
});
