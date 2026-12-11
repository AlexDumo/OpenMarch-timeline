import { afterEach, expect } from "vitest";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { agentResult } from "@/agents/agentResults";
import { showRevision } from "@/agents/showRevision";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import { readStepReport } from "@/db-functions/historyReport";
import { readHeldMarks } from "@/db-functions/timelineHeldMarks";
import { setHoldStyle } from "@/db-functions/timelineHoldStyle";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { holdOverWindowOn } from "@/timeline/timelineExpertHolds";
import { holdFromPreviousOn } from "@/timeline/timelineHoldFromPrevious";
import { setAsShownOn } from "@/timeline/timelineSetAsShown";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { unsetHere, unsetHereAndFollowing } from "@/timeline/timelineUnset";
import {
    defineAsShownCommand,
    setHoldCommand,
    setHoldStyleCommand,
    unsetKeyframesCommand,
} from "../holds";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";
import type { CommandContext } from "../types";

/**
 * Holds as an agent calls them (fork #1600 phase 2), and the same edits as the person's actions
 * make them. The show is `marchersAndPages`: Home and pages 1 to 6 of 8 counts each; page 2's box
 * is beats 9 to 17, page 3's 17 to 25.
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

const homeOf = async (db: DbConnection) =>
    pageFlags((await readShowTiming(db)).pages)[0]!.page.id;

const agent = (
    db: DbConnection,
    command: Parameters<typeof runCommand>[0],
    params: unknown,
    dryRun = false,
) => runCommand(command, params, { surface: "agent", db, dryRun });

const PAGE2 = { start: 9, end: 17 };

/**
 * What the show's timeline holds, without row ids: each move's marcher and beats, every Held mark
 * and some marchers' positions at every page flag
 */
async function timelineState(db: DbConnection, marcherIds: number[]) {
    await timelineResolverSettled();
    const rows = await db.select().from(schema.timeline_assignments).all();
    const moves = rows
        .map((r) => `${r.marcher_id}:${r.start_beat}-${r.end_beat}`)
        .sort();
    const marks = (await readHeldMarks(db))
        .map((m) => `${m.marcherId}:${m.start}-${m.end}:${m.style ?? ""}`)
        .sort();
    const positions = marcherIds.map((id) =>
        [0, 9, 17, 25, 33].map((beat) => positionAt(id, beat)),
    );
    return { moves, marks, positions };
}

/**
 * Runs the person's edit, then undoes it and runs the agent's: both make one undo step with the
 * same change report and leave the timeline the same
 */
async function expectSameEdit(
    db: DbConnection,
    marcherIds: number[],
    person: () => Promise<unknown>,
    byAgent: () => Promise<{ result: { ok: boolean } }>,
) {
    const group = await getCurrentUndoGroup(db);
    await person();
    expect(await getCurrentUndoGroup(db)).toBe(group + 1);
    const personReport = await readStepReport(db, "undo", group + 1);
    const personState = await timelineState(db, marcherIds);
    await performUndo(db);
    await timelineResolverSettled();
    const before = await getCurrentUndoGroup(db);
    const outcome = await byAgent();
    expect(outcome.result.ok, JSON.stringify(outcome.result)).toBe(true);
    expect(isValidResult(outcome.result)).toBe(true);
    expect(await getCurrentUndoGroup(db)).toBe(before + 1);
    expect(await readStepReport(db, "undo", before + 1)).toEqual(personReport);
    expect(await timelineState(db, marcherIds)).toEqual(personState);
}

describeDbTests("hold commands", (it) => {
    it("set_hold on a page holds each marcher through it, as one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const group = await getCurrentUndoGroup(db);
        const outcome = await agent(db, setHoldCommand, {
            performers: [1, 2],
            when: { page: page2 },
        });
        expect(outcome.result).toMatchObject({
            ok: true,
            target: { page: page2, start_beat: 9, end_beat: 17 },
            changed: { marchers: [1, 2] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        await timelineResolverSettled();
        expect(positionAt(1, 17)).toEqual(positionAt(1, 9));
        expect(positionAt(2, 13)).toEqual(positionAt(2, 9));
        // What the agent sees: typed ids
        expect(
            agentResult(outcome.result, setHoldCommand.params),
        ).toMatchObject({
            target: { page: `pg_${page2}` },
            changed: { marchers: ["m_1", "m_2"] },
        });

        // Again: nothing to do, and the warning says they're already held
        const again = await agent(db, setHoldCommand, {
            performers: [1],
            when: { page: page2 },
        });
        expect(again.result).toMatchObject({
            ok: true,
            changed: { marchers: [] },
            warnings: [{ code: "already_held", ids: [1] }],
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
    });

    it("set_hold over pages 2 and 3 with a style is one hold and one step", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const page3 = await pageStarting(db, 17);
        const group = await getCurrentUndoGroup(db);
        const outcome = await agent(db, setHoldCommand, {
            performers: [3],
            when: { pages: [page3, page2] },
            style: "mark_time",
        });
        expect(outcome.result).toMatchObject({
            ok: true,
            target: { pages: [page2, page3] },
            changed: { marchers: [3] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        const marks = (await readHeldMarks(db)).filter(
            (m) => m.marcherId === 3,
        );
        expect(marks).toHaveLength(1);
        expect(marks[0]).toMatchObject({ end: 25, style: "markTime" });
        await timelineResolverSettled();
        expect(positionAt(3, 25)).toEqual(positionAt(3, 9));

        // The style alone, on a hold they're in, without holding anyone new
        const styled = await agent(db, setHoldStyleCommand, {
            performers: [3, 4],
            when: { page: page3, count: 2 },
            style: "stand",
        });
        expect(styled.result).toMatchObject({
            ok: true,
            target: { page: page3, end_beat: 19 },
            changed: { marchers: [3] },
            warnings: [{ code: "not_held", ids: [4] }],
        });
        expect(
            (await readHeldMarks(db)).find((m) => m.marcherId === 3)!.style,
        ).toBe("stand");
    });

    it("set_hold on counts is Expert's hold over the window, refused in Basic", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const when = { page: page2, counts: { from: 5, to: 8 } };
        useEditorModeStore.setState({ mode: "basic" });
        const group = await getCurrentUndoGroup(db);
        expect(
            (await agent(db, setHoldCommand, { performers: [1], when })).result,
        ).toMatchObject({ ok: false, code: "expert_only" });
        expect(await getCurrentUndoGroup(db)).toBe(group);

        useEditorModeStore.setState({ mode: "expert" });
        const outcome = await agent(db, setHoldCommand, {
            performers: [1],
            when,
        });
        expect(outcome.result).toMatchObject({
            ok: true,
            target: { page: null, start_beat: 13, end_beat: 17 },
            changed: { marchers: [1] },
        });
        await timelineResolverSettled();
        // Still from count 4 (beat 13) to the end of the page
        expect(positionAt(1, 17)).toEqual(positionAt(1, 13));
    });

    it("unset_keyframes takes a page's spot away; define_as_shown gives it back", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const page3End = positionAt(5, 25);
        const outcome = await agent(db, unsetKeyframesCommand, {
            performers: [5],
            when: { page: page2 },
        });
        expect(outcome.result).toMatchObject({
            ok: true,
            target: { page: page2, end_beat: 17 },
            changed: { marchers: [5] },
        });
        await timelineResolverSettled();
        // Page 2 follows page 1's spot; page 3 kept where it was
        expect(positionAt(5, 17)).toEqual(positionAt(5, 9));
        expect(positionAt(5, 25)).toEqual(page3End);

        // Nothing left to unset there
        expect(
            (
                await agent(db, unsetKeyframesCommand, {
                    performers: [5],
                    when: { page: page2 },
                })
            ).result,
        ).toMatchObject({
            ok: true,
            changed: { marchers: [] },
            warnings: [{ code: "no_keyframe", ids: [5] }],
        });

        // A dry run names who would change and writes nothing
        const group = await getCurrentUndoGroup(db);
        expect(
            (
                await agent(
                    db,
                    defineAsShownCommand,
                    { performers: [5, 6], when: { page: page2 } },
                    true,
                )
            ).result,
        ).toMatchObject({ ok: true, dryRun: true, changed: { marchers: [5] } });
        expect(await getCurrentUndoGroup(db)).toBe(group);

        const defined = await agent(db, defineAsShownCommand, {
            performers: [5, 6],
            when: { page: page2 },
        });
        expect(defined.result).toMatchObject({
            ok: true,
            changed: { marchers: [5] },
            warnings: [{ code: "already_defined", ids: [6] }],
        });
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
    });

    it("refuses Home, unknown pages and marchers, and counts outside the page, writing nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const home = await homeOf(db);
        const group = await getCurrentUndoGroup(db);
        const cases: [Parameters<typeof runCommand>[0], unknown, object][] = [
            [
                setHoldCommand,
                { performers: [1], when: { page: home } },
                { code: "edit_refused", param: "when.page" },
            ],
            [
                setHoldCommand,
                { performers: [1], when: { pages: [page2, 9999] } },
                { code: "not_found", param: "when.pages.1", ids: [9999] },
            ],
            [
                setHoldCommand,
                { performers: [1, 9999], when: { page: page2 } },
                { code: "not_found", param: "performers", ids: [9999] },
            ],
            [
                setHoldCommand,
                {
                    performers: [1],
                    when: { page: page2, counts: { from: 3, to: 9 } },
                },
                { code: "invalid_params", param: "when.counts" },
            ],
            [
                unsetKeyframesCommand,
                { performers: [1], when: { page: page2, count: 9 } },
                { code: "invalid_params", param: "when.count" },
            ],
            [
                defineAsShownCommand,
                { performers: [1], when: { context: "nope" } },
                { code: "unknown_context", param: "when" },
            ],
        ];
        for (const [command, params, refusal] of cases) {
            const { result } = await agent(db, command, params);
            expect(result, JSON.stringify(params)).toMatchObject({
                ok: false,
                ...refusal,
            });
            expect(isValidResult(result)).toBe(true);
        }
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });

    it("refuses with stale_revision when the show changed since the call arrived", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const group = await getCurrentUndoGroup(db);
        const ctx: CommandContext = {
            db,
            surface: "agent",
            dryRun: false,
            committed: () => false,
            revisionAtStart: showRevision() - 1,
        };
        expect(
            await setHoldCommand.run(
                { performers: [1], when: { page: page2 } },
                ctx,
            ),
        ).toMatchObject({ ok: false, code: "stale_revision" });
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });
});

describeDbTests("hold commands make the person's edits", (it) => {
    it("Hold from last keyframe", async ({ db, marchersAndPages: _ }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        await expectSameEdit(
            db,
            [1, 2, 3],
            () => holdFromPreviousOn(PAGE2, [1, 2, 3], db),
            () =>
                agent(db, setHoldCommand, {
                    performers: [1, 2, 3],
                    when: { page: page2 },
                }),
        );
    });

    it("Hold from start flag to playhead", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        await expectSameEdit(
            db,
            [1, 2],
            () =>
                holdOverWindowOn({ start: 12, end: 20 }, [1, 2], undefined, db),
            () =>
                agent(db, setHoldCommand, {
                    performers: [1, 2],
                    when: { start_beat: 12, end_beat: 20 },
                }),
        );
    });

    it("Hold style", async ({ db, marchersAndPages: _ }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        await agent(db, setHoldCommand, {
            performers: [1, 2],
            when: { page: page2 },
        });
        await expectSameEdit(
            db,
            [1, 2],
            // The person's Hold style at the paused playhead on page 2's flag
            () =>
                setHoldStyle({
                    db,
                    marcherIds: [1, 2],
                    beat: 17,
                    style: "markTime",
                }),
            () =>
                agent(db, setHoldStyleCommand, {
                    performers: [1, 2],
                    when: { page: page2 },
                    style: "mark_time",
                }),
        );
    });

    it("Define as shown", async ({ db, marchersAndPages: _ }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        await agent(db, unsetKeyframesCommand, {
            performers: [4],
            when: { page: page2 },
            later_pages: "follow_back",
        });
        await expectSameEdit(
            db,
            [4],
            () => setAsShownOn(PAGE2, [4], db),
            () =>
                agent(db, defineAsShownCommand, {
                    performers: [4],
                    when: { page: page2 },
                }),
        );
    });

    it("Unset here, and later pages move back too", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const page3 = await pageStarting(db, 17);
        // Page 3 follows page 2's spot, so keeping later pages or not differs
        await agent(db, unsetKeyframesCommand, {
            performers: [1, 2],
            when: { page: page3 },
            later_pages: "follow_back",
        });
        await timelineResolverSettled();
        expect(positionAt(1, 25)).toEqual(positionAt(1, 17));
        await expectSameEdit(
            db,
            [1, 2],
            () => unsetHere([1, 2], { beat: 17, database: db }),
            () =>
                agent(db, unsetKeyframesCommand, {
                    performers: [1, 2],
                    when: { page: page2 },
                }),
        );
        await performUndo(db);
        await timelineResolverSettled();
        await expectSameEdit(
            db,
            [1, 2],
            () => unsetHereAndFollowing([1, 2], { beat: 17, database: db }),
            () =>
                agent(db, unsetKeyframesCommand, {
                    performers: [1, 2],
                    when: { page: page2 },
                    later_pages: "follow_back",
                }),
        );
    });
});
