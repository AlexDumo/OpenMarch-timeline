/* eslint-disable max-lines-per-function */
import { afterEach, beforeAll, beforeEach, expect } from "vitest";
import { eq } from "drizzle-orm";
import tolgee from "@/global/singletons/Tolgee";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { callAgentTool, readFirstBeatId } from "@/test/agentHarness";
import {
    getCurrentUndoGroup,
    performRedo,
    performUndo,
} from "@/db-functions/history";
import { readStepReport } from "@/db-functions/historyReport";
import { resetHistorySteps } from "@/db-functions/historySteps";
import { appendPageOfCounts } from "@/db-functions/appendPages";
import { createItems } from "@/db-functions/items";
import { updatePages } from "@/db-functions/page";
import { addPageFlag, movePageFlag } from "@/db-functions/pageFlags";
import {
    deleteTimelineAndCompare,
    renameTimeline,
    shiftTimeline,
} from "@/db-functions/timelineCommands";
import { readHeldMarks } from "@/db-functions/timelineHeldMarks";
import { setHoldEdge, splitHoldAt } from "@/db-functions/timelineHoldExtent";
import { resizeTimeline } from "@/db-functions/timelineResize";
import {
    mergeMoves,
    splitMarchersIntoNewMove,
} from "@/db-functions/timelineSplitMoves";
import {
    CLICK_GUARD_MS,
    resetAgentRequests,
    useAgentRequestStore,
} from "@/agents/agentRequestStore";
import { showClosed, showOpened } from "@/agents/openShow";
import { showRevision } from "@/agents/showRevision";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { usePreviewModeStore } from "@/stores/PreviewModeStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { pageTimelineIds } from "@/timeline/timelineViewModel";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { agentCommands } from "../registry";
import { setHoldCommand } from "../holds";
import { editPagesCommand } from "../pages";
import { runCommand } from "../runCommand";

/**
 * Wave 3 "Pages, moves and holds" agent tools (P1-P8, P10, R3):
 * parity with the person's writes, limits, dry runs, undo/redo/undo, and `delete_move`'s
 * destructive request card.
 */

beforeAll(async () => {
    await tolgee.run();
});

beforeEach(() => {
    resetHistorySteps();
    resetAgentRequests();
});

afterEach(() => {
    stopTimelineResolver();
    showClosed();
    useTimelineSelectionStore.getState().reset();
    useEditorModeStore.setState({ mode: "expert" });
    useIsPlayingStore.setState({ isPlaying: false });
    usePreviewModeStore.setState({ isPreview: false });
});

const MARCHERS = [1, 2, 3, 4];

const flagsOf = async (db: DbConnection) =>
    pageFlags((await readShowTiming(db)).pages);

const pageStarting = async (db: DbConnection, start: number) =>
    (await flagsOf(db)).find((f) => f.range?.start === start)!.page.id;

/** Compact snapshot of pages, timelines, assignments, held marks and resolver positions */
async function showSnapshot(db: DbConnection) {
    await timelineResolverSettled();
    const flags = await flagsOf(db);
    const pages = flags.map((f) => ({
        id: f.page.id,
        name: f.page.name,
        counts: f.page.counts,
        isSubset: f.page.isSubset,
        notes: f.page.notes ?? null,
        range: f.range,
    }));
    const timelines = (await db.select().from(schema.timelines).all())
        .map((t) => ({
            name: t.name,
            start: t.start_beat,
            end: t.end_beat,
        }))
        .sort(
            (a, b) =>
                a.start - b.start ||
                a.end - b.end ||
                (a.name ?? "").localeCompare(b.name ?? ""),
        );
    const assignments = (
        await db.select().from(schema.timeline_assignments).all()
    )
        .map((a) => `${a.marcher_id}:${a.start_beat}-${a.end_beat}:L${a.layer}`)
        .sort();
    const holds = (await readHeldMarks(db))
        .map((h) => `${h.marcherId}:${h.start}-${h.end}:${h.style ?? ""}`)
        .sort();
    const resolver = useTimelineResolverStore.getState().resolver;
    const positions = resolver
        ? MARCHERS.map((id) =>
              flags.map((f) => resolver.positionAt(id, f.range?.end ?? 0)),
          )
        : [];
    return { pages, timelines, assignments, holds, positions };
}

/** Runs person's edit, records report + state, undoes, runs agent's edit, checks parity + undo/redo/undo */
async function expectParityAndUndo(
    db: DbConnection,
    person: () => Promise<unknown>,
    byAgent: () => Promise<Record<string, unknown>>,
) {
    const initial = await showSnapshot(db);
    const g0 = await getCurrentUndoGroup(db);
    await person();
    expect(await getCurrentUndoGroup(db)).toBe(g0 + 1);
    const personReport = await readStepReport(db, "undo", g0 + 1);
    const personState = await showSnapshot(db);

    await performUndo(db);
    expect(await showSnapshot(db)).toEqual(initial);

    const g1 = await getCurrentUndoGroup(db);
    const res = await byAgent();
    expect(res.ok, JSON.stringify(res)).toBe(true);
    expect(await getCurrentUndoGroup(db)).toBe(g1 + 1);
    expect(await readStepReport(db, "undo", g1 + 1)).toEqual(personReport);
    expect(await showSnapshot(db)).toEqual(personState);

    // Undo -> Redo -> Undo
    await performUndo(db);
    expect(await showSnapshot(db)).toEqual(initial);
    await performRedo(db);
    expect(await showSnapshot(db)).toEqual(personState);
    await performUndo(db);
    expect(await showSnapshot(db)).toEqual(initial);
    // Leave applied for any follow-up assertions
    await performRedo(db);
    return res;
}

/** Finds the page timeline id over `range` */
async function pageMoveOver(
    db: DbConnection,
    range: { start: number; end: number },
) {
    const timelines = await db
        .select({
            id: schema.timelines.id,
            start: schema.timelines.start_beat,
            end: schema.timelines.end_beat,
        })
        .from(schema.timelines)
        .all();
    const boxes = (await flagsOf(db)).flatMap((f) =>
        f.range ? [f.range] : [],
    );
    const pageIds = pageTimelineIds(timelines, boxes);
    return timelines.find(
        (t) =>
            pageIds.has(t.id) && t.start === range.start && t.end === range.end,
    )!.id;
}

describeDbTests(
    "P1 & P2: edit_pages, subset on split_page and add_pages",
    (it) => {
        it("toggles subset and edits/clears notes with parity to updatePages, and supports subset on split_page and add_pages", async ({
            db,
            marchersAndPages: _,
        }) => {
            await startTimelineResolver(db);
            const show = showOpened("Pages Show");
            const flags = await flagsOf(db);
            const home = flags[0]!.page.id;
            const page2 = await pageStarting(db, 9);
            const page3 = await pageStarting(db, 17);

            // Dry run writes nothing
            const gDry = await getCurrentUndoGroup(db);
            const dry = await runCommand(
                editPagesCommand,
                { pages: [page2], subset: true, notes: "<p>Horns up</p>" },
                { surface: "agent", db, dryRun: true },
            );
            expect(dry.result).toMatchObject({ ok: true, dryRun: true });
            expect(await getCurrentUndoGroup(db)).toBe(gDry);

            // Parity: edit_pages subset + notes
            await expectParityAndUndo(
                db,
                () =>
                    updatePages({
                        db,
                        modifiedPages: [
                            {
                                id: page2,
                                is_subset: true,
                                notes: "<p>Horns up</p>",
                            },
                        ],
                    }),
                () =>
                    callAgentTool("edit_pages", {
                        show: show.id,
                        pages: [`pg_${page2}`],
                        subset: true,
                        notes: "<p>Horns up</p>",
                    }),
            );

            // Repeating the same values is a no-op (no undo step)
            const gSame = await getCurrentUndoGroup(db);
            const same = await callAgentTool("edit_pages", {
                show: show.id,
                pages: [`pg_${page2}`],
                subset: true,
                notes: "<p>Horns up</p>",
            });
            expect(same).toMatchObject({ ok: true, changed: { pages: [] } });
            expect(await getCurrentUndoGroup(db)).toBe(gSame);

            // Home accepts notes but refuses subset
            const homeNotes = await callAgentTool("edit_pages", {
                show: show.id,
                pages: [`pg_${home}`],
                notes: "Pre-show",
            });
            expect(homeNotes).toMatchObject({
                ok: true,
                changed: { pages: [`pg_${home}`] },
            });
            expect(
                await callAgentTool("edit_pages", {
                    show: show.id,
                    pages: [`pg_${home}`],
                    subset: true,
                }),
            ).toMatchObject({
                ok: false,
                code: "edit_refused",
                param: "pages",
                ids: [`pg_${home}`],
            });

            // Clear notes with ""
            const cleared = await callAgentTool("edit_pages", {
                show: show.id,
                pages: [`pg_${page2}`],
                notes: "",
            });
            expect(cleared).toMatchObject({ ok: true });
            expect(
                (await flagsOf(db)).find((f) => f.page.id === page2)!.page
                    .notes,
            ).toBeNull();

            // split_page with subset: true matches addPageFlag({ subset: true })
            await expectParityAndUndo(
                db,
                () =>
                    addPageFlag({
                        db,
                        beat: 21,
                        splitMoves: false,
                        subset: true,
                    }),
                () =>
                    callAgentTool("split_page", {
                        show: show.id,
                        page: `pg_${page3}`,
                        at_count: 4,
                        subset: true,
                    }),
            );

            // add_pages with subset: true matches appendPageOfCounts({ subset: true })
            await expectParityAndUndo(
                db,
                () => appendPageOfCounts({ db, counts: 8, subset: true }),
                () =>
                    callAgentTool("add_pages", {
                        show: show.id,
                        counts: [8],
                        subset: true,
                    }),
            );
        });
    },
);

describeDbTests("P3: move_page_flag (roll edit with limits)", (it) => {
    it("matches movePageFlag via by_counts and to_count, enforces limits and isolation, and undoes cleanly", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const show = showOpened("Flags Show");
        const flags = await flagsOf(db);
        const home = flags[0]!.page.id;
        const page2 = await pageStarting(db, 9); // beats [9, 17)
        const page3 = await pageStarting(db, 17); // beats [17, 25)

        // Parity: by_counts +3 rolls page2's flag from 17 to 20
        await expectParityAndUndo(
            db,
            () => movePageFlag({ db, pageId: page2, beat: 20 }),
            () =>
                callAgentTool("move_page_flag", {
                    show: show.id,
                    page: `pg_${page2}`,
                    by_counts: 3,
                }),
        );

        // Parity: to_count 8 brings page2 back to 8 counts (beat 17)
        await expectParityAndUndo(
            db,
            () => movePageFlag({ db, pageId: page2, beat: 17 }),
            () =>
                callAgentTool("move_page_flag", {
                    show: show.id,
                    page: `pg_${page2}`,
                    to_count: 8,
                }),
        );

        // Neighbor flag limit: page2 can't reach page3's end (25) or shrink to 0
        expect(
            await callAgentTool("move_page_flag", {
                show: show.id,
                page: `pg_${page2}`,
                by_counts: 8,
            }),
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "by_counts",
        });
        expect(
            await callAgentTool("move_page_flag", {
                show: show.id,
                page: `pg_${page2}`,
                by_counts: -8,
            }),
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "by_counts",
        });

        // Home is refused
        expect(
            await callAgentTool("move_page_flag", {
                show: show.id,
                page: `pg_${home}`,
                by_counts: 2,
            }),
        ).toMatchObject({ ok: false, code: "edit_refused", param: "page" });

        // Isolated move refuses
        useTimelineSelectionStore.setState({
            isolation: {
                timelineId: await pageMoveOver(db, { start: 17, end: 25 }),
                start: 17,
                end: 25,
                restore: { startBeat: 17, playheadBeat: 25 },
            },
        });
        expect(
            await callAgentTool("move_page_flag", {
                show: show.id,
                page: `pg_${page3}`,
                by_counts: 2,
            }),
        ).toMatchObject({ ok: false, code: "edit_refused" });
    });
});

describeDbTests(
    "R3, P4, P5, P6, P7, P8: list_moves and Expert move tools",
    (it) => {
        it("lists moves with typed mv_ ids, splits marchers out, retimes, renames, merges into another move, and gates delete_move behind confirmation", async ({
            db,
            marchersAndPages: _,
        }) => {
            await startTimelineResolver(db);
            const show = showOpened("Moves Show");
            const page2 = await pageStarting(db, 9);
            const page3 = await pageStarting(db, 17);
            const page2MoveId = await pageMoveOver(db, { start: 9, end: 17 });
            const page3MoveId = await pageMoveOver(db, { start: 17, end: 25 });

            // No silent route for deleting a move
            expect(agentCommands().some((c) => c.id === "deleteMove")).toBe(
                false,
            );

            // R3: list_moves (all and filtered by page) opens no history step
            const gList = await getCurrentUndoGroup(db);
            const listed = (await callAgentTool("list_moves", {
                page: `pg_${page2}`,
            })) as {
                ok: boolean;
                moves: {
                    id: string;
                    is_page_move: boolean;
                    page_id: string | null;
                    start_beat: number;
                    end_beat: number;
                    counts: number;
                    members: string[];
                }[];
            };
            expect(listed.ok).toBe(true);
            expect(await getCurrentUndoGroup(db)).toBe(gList);
            expect(listed.moves).toContainEqual(
                expect.objectContaining({
                    id: `mv_${page2MoveId}`,
                    is_page_move: true,
                    page_id: `pg_${page2}`,
                    start_beat: 9,
                    end_beat: 17,
                    counts: 8,
                }),
            );

            // get_motion returns the same typed move id
            const motion = (await callAgentTool("get_motion", {
                at: { page: `pg_${page2}`, count: 4 },
                performers: ["m_1"],
            })) as { ok: boolean; performers: { move?: { id?: string } }[] };
            expect(motion.ok).toBe(true);
            expect(motion.performers[0]!.move?.id).toBe(`mv_${page2MoveId}`);

            // P4: split_marchers_out parity with splitMarchersIntoNewMove
            const splitRes = (await expectParityAndUndo(
                db,
                () =>
                    splitMarchersIntoNewMove({
                        db,
                        timelineId: page2MoveId,
                        marcherIds: [1, 2],
                    }),
                () =>
                    callAgentTool("split_marchers_out", {
                        show: show.id,
                        move: `mv_${page2MoveId}`,
                        performers: ["m_1", "m_2"],
                    }),
            )) as { changed: { moves: string[] } };
            const peeledIdStr = splitRes.changed.moves[0]!;
            const peeledId = Number(peeledIdStr.replace("mv_", ""));
            expect(peeledIdStr).toMatch(/^mv_\d+$/);

            // P8 part 1: rename_move parity with renameTimeline (custom name + reset to auto)
            await expectParityAndUndo(
                db,
                () =>
                    renameTimeline({
                        db,
                        timelineId: peeledId,
                        name: "Trumpet feature",
                    }),
                () =>
                    callAgentTool("rename_move", {
                        show: show.id,
                        move: peeledIdStr,
                        name: "Trumpet feature",
                    }),
            );
            // Reset back to auto "Move N"
            await expectParityAndUndo(
                db,
                () => renameTimeline({ db, timelineId: peeledId, name: null }),
                () =>
                    callAgentTool("rename_move", {
                        show: show.id,
                        move: peeledIdStr,
                        name: null,
                    }),
            );
            // Page move cannot be renamed
            expect(
                await callAgentTool("rename_move", {
                    show: show.id,
                    move: `mv_${page2MoveId}`,
                    name: "Nope",
                }),
            ).toMatchObject({ ok: false, code: "edit_refused", param: "move" });

            // P7: retime_move resize parity with resizeTimeline (shrink start 9 -> 11)
            await expectParityAndUndo(
                db,
                () =>
                    resizeTimeline({
                        db,
                        timelineId: peeledId,
                        start: 11,
                        end: 17,
                    }),
                () =>
                    callAgentTool("retime_move", {
                        show: show.id,
                        move: peeledIdStr,
                        start_beat: 11,
                    }),
            );

            // P6: retime_move shift parity with shiftTimeline (shift -1 -> [10, 16))
            await expectParityAndUndo(
                db,
                () => shiftTimeline({ db, timelineId: peeledId, delta: -1 }),
                () =>
                    callAgentTool("retime_move", {
                        show: show.id,
                        move: peeledIdStr,
                        shift_counts: -1,
                    }),
            );

            // Shift past show start (beat 1) is refused
            expect(
                await callAgentTool("retime_move", {
                    show: show.id,
                    move: peeledIdStr,
                    shift_counts: -20,
                }),
            ).toMatchObject({
                ok: false,
                code: "edit_refused",
                param: "shift_counts",
            });

            // Page move cannot be retimed via retime_move
            expect(
                await callAgentTool("retime_move", {
                    show: show.id,
                    move: `mv_${page3MoveId}`,
                    shift_counts: 2,
                }),
            ).toMatchObject({ ok: false, code: "edit_refused", param: "move" });

            // Peel a second custom move [3, 4] from page 2 so we can test P5 merge into another custom move
            const split2 = (await callAgentTool("split_marchers_out", {
                show: show.id,
                move: `mv_${page2MoveId}`,
                performers: ["m_3", "m_4"],
            })) as { ok: boolean; changed: { moves: string[] } };
            expect(split2.ok).toBe(true);
            const secondMoveStr = split2.changed.moves[0]!;
            const secondMoveId = Number(secondMoveStr.replace("mv_", ""));

            // P5: merge_move_into_page widened to merge custom move into another custom move (fitting counts)
            await expectParityAndUndo(
                db,
                () =>
                    mergeMoves({
                        db,
                        sourceId: secondMoveId,
                        targetId: peeledId,
                    }),
                () =>
                    callAgentTool("merge_move_into_page", {
                        show: show.id,
                        move: secondMoveStr,
                        into: peeledIdStr,
                    }),
            );

            // Also split_move accepts typed `move` id
            const splitByMove = await callAgentTool("split_move", {
                show: show.id,
                move: peeledIdStr,
                at: { page: `pg_${page2}`, count: 4 }, // beat 13, inside [10, 16)
            });
            expect(splitByMove).toMatchObject({ ok: true });
            await performUndo(db);
            await timelineResolverSettled();

            // Also test merging into a page by `into_page` (using page 3's id)
            const dryIntoPage = await callAgentTool("merge_move_into_page", {
                show: show.id,
                move: peeledIdStr,
                into_page: `pg_${page3}`,
            });
            expect(dryIntoPage).toMatchObject({
                ok: false,
                code: "edit_refused",
            }); // marchers 1..4 are already in page 3's move

            // P8 part 2: delete_move requires confirmation on the destructive request card
            // Basic mode refuses before showing a card
            useEditorModeStore.setState({ mode: "basic" });
            expect(
                await callAgentTool("delete_move", {
                    show: show.id,
                    move: peeledIdStr,
                }),
            ).toMatchObject({ ok: false, code: "expert_only" });
            useEditorModeStore.setState({ mode: "expert" });

            // Page move refuses before showing a card
            expect(
                await callAgentTool("delete_move", {
                    show: show.id,
                    move: `mv_${page3MoveId}`,
                }),
            ).toMatchObject({ ok: false, code: "edit_refused", param: "move" });

            // Parity + undo/redo/undo for delete_move upon person approval
            await expectParityAndUndo(
                db,
                () => deleteTimelineAndCompare({ db, timelineId: peeledId }),
                async () => {
                    const req = (await callAgentTool("delete_move", {
                        show: show.id,
                        move: peeledIdStr,
                    })) as { ok: boolean; status: string; request_id: string };
                    expect(req).toMatchObject({
                        ok: true,
                        status: "waiting_for_person",
                    });
                    const active = useAgentRequestStore.getState().active;
                    expect(active?.destructive).toBe(true);
                    expect(active?.detailItems?.[0]).toContain("beats 10–16");

                    const waited = callAgentTool("wait_for_request", {
                        request_id: req.request_id,
                        timeout_ms: 5000,
                    });
                    const approved = await useAgentRequestStore
                        .getState()
                        .approve(req.request_id, {
                            trusted: true,
                            now: Date.now() + CLICK_GUARD_MS + 50,
                        });
                    expect(approved).toEqual({ acted: true, status: "done" });
                    const out = (await waited) as {
                        ok: boolean;
                        status: string;
                        result: Record<string, unknown>;
                    };
                    expect(out).toMatchObject({ ok: true, status: "done" });
                    return out.result;
                },
            );
            expect(
                await db
                    .select()
                    .from(schema.timelines)
                    .where(eq(schema.timelines.id, peeledId))
                    .get(),
            ).toBeUndefined();

            // Stale snapshot guard: if the move changes while the card is open, approval is blocked
            await performUndo(db);
            await timelineResolverSettled();
            const staleReq = (await callAgentTool("delete_move", {
                show: show.id,
                move: peeledIdStr,
            })) as { ok: boolean; request_id: string };
            expect(staleReq.ok).toBe(true);
            // Shift the move before the person clicks approve
            await shiftTimeline({ db, timelineId: peeledId, delta: 1 });
            const staleWaited = callAgentTool("wait_for_request", {
                request_id: staleReq.request_id,
                timeout_ms: 5000,
            });
            const blocked = await useAgentRequestStore
                .getState()
                .approve(staleReq.request_id, {
                    trusted: true,
                    now: Date.now() + CLICK_GUARD_MS + 50,
                });
            expect(blocked).toEqual({ acted: true, status: "failed" });
            expect(await staleWaited).toMatchObject({
                ok: true,
                status: "failed",
                result: { ok: false, code: "stale_revision" },
            });
            // Move is still there!
            expect(
                await db
                    .select()
                    .from(schema.timelines)
                    .where(eq(schema.timelines.id, peeledId))
                    .get(),
            ).toBeDefined();

            // Locked prop guard on split_marchers_out
            const firstBeat = await readFirstBeatId(db);
            const [lockedProp] = await createItems({
                db,
                newItems: [
                    {
                        kind: "prop",
                        home: [100, 100],
                        beatId: firstBeat,
                        locked: true,
                        geometry: {
                            outlineType: "rectangle",
                            width: 2,
                            depth: 1,
                        },
                    },
                ],
            });
            expect(
                await callAgentTool("split_marchers_out", {
                    show: show.id,
                    move: `mv_${page3MoveId}`,
                    performers: [`m_${lockedProp!.marcher_id}`],
                }),
            ).toMatchObject({
                ok: false,
                code: "locked",
                param: "performers",
                ids: [`m_${lockedProp!.marcher_id}`],
            });
        });
    },
);

describeDbTests("P10: set_hold_end and split_hold", (it) => {
    it("shortens, extends, and splits holds with parity to setHoldEdge and splitHoldAt, in Basic and Expert", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const show = showOpened("Holds Show");
        const page2 = await pageStarting(db, 9); // [9, 17)
        const page3 = await pageStarting(db, 17); // [17, 25)

        // Create a hold across pages 2 and 3 (beats 9..25) for marchers 1 and 2
        const held = await runCommand(
            setHoldCommand,
            { performers: [1, 2], when: { pages: [page2, page3] } },
            { surface: "agent", db },
        );
        expect(held.result.ok).toBe(true);
        await timelineResolverSettled();

        // Shorten hold end from beat 25 to beat 21 (page 3 count 4) — parity with setHoldEdge
        await expectParityAndUndo(
            db,
            () => setHoldEdge({ db, marcherIds: [1, 2], from: 25, to: 21 }),
            () =>
                callAgentTool("set_hold_end", {
                    show: show.id,
                    performers: ["m_1", "m_2"],
                    from: { page: `pg_${page3}`, count: 8 },
                    to: { page: `pg_${page3}`, count: 4 },
                }),
        );

        // Extend hold end back from beat 21 to beat 25 (also works in Basic mode)
        useEditorModeStore.setState({ mode: "basic" });
        await expectParityAndUndo(
            db,
            () => setHoldEdge({ db, marcherIds: [1, 2], from: 21, to: 25 }),
            () =>
                callAgentTool("set_hold_end", {
                    show: show.id,
                    performers: ["m_1", "m_2"],
                    from: { beat: 21 },
                    to: { beat: 25 },
                }),
        );

        // Limit refusal: cannot shorten past start + 1 (hold starts at 9, min is 10)
        expect(
            await callAgentTool("set_hold_end", {
                show: show.id,
                performers: ["m_1"],
                from: { beat: 25 },
                to: { beat: 9 },
            }),
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "to",
            ids: ["m_1"],
        });

        // split_hold at beat 15 (strictly inside [9, 25)) — parity with splitHoldAt (also works in Basic)
        await expectParityAndUndo(
            db,
            () => splitHoldAt({ db, marcherIds: [1], beat: 15 }),
            () =>
                callAgentTool("split_hold", {
                    show: show.id,
                    performers: ["m_1"],
                    at: { beat: 15 },
                }),
        );

        // split_hold for a marcher not held there warns `not_held` and writes no undo step
        const gNoop = await getCurrentUndoGroup(db);
        const noop = await callAgentTool("split_hold", {
            show: show.id,
            performers: ["m_3"],
            at: { beat: 15 },
        });
        expect(noop).toMatchObject({
            ok: true,
            changed: { marchers: [] },
            warnings: [{ code: "not_held", ids: ["m_3"] }],
        });
        expect(await getCurrentUndoGroup(db)).toBe(gNoop);
    });

    it("refuses writes while playing, in Preview, or on stale revision", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const show = showOpened("Guards Show");
        const page2 = await pageStarting(db, 9);
        const staleRev = showRevision() - 1;

        expect(
            await callAgentTool("edit_pages", {
                show: show.id,
                expect_revision: staleRev,
                pages: [`pg_${page2}`],
                subset: true,
            }),
        ).toMatchObject({ ok: false, code: "stale_revision" });

        useIsPlayingStore.setState({ isPlaying: true });
        expect(
            await callAgentTool("move_page_flag", {
                show: show.id,
                page: `pg_${page2}`,
                by_counts: 1,
            }),
        ).toMatchObject({ ok: false, code: "playing" });
        useIsPlayingStore.setState({ isPlaying: false });

        usePreviewModeStore.setState({ isPreview: true });
        expect(
            await callAgentTool("split_hold", {
                show: show.id,
                performers: ["m_1"],
                at: { beat: 13 },
            }),
        ).toMatchObject({ ok: false, code: "read_only_view" });
    });
});
