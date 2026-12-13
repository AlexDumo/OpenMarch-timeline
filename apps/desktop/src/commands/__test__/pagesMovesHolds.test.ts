/* eslint-disable max-lines-per-function */
import { afterEach, beforeAll, beforeEach, expect, vi } from "vitest";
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
import { deletePagesWithMoves } from "@/db-functions/pageDelete";
import {
    addPageFlag,
    deletePageFlags,
    movePageFlag,
} from "@/db-functions/pageFlags";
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
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import * as moveEdits from "../moveEdits";
import { agentCommands } from "../registry";
import { setHoldCommand, setHoldEndCommand } from "../holds";
import { editPagesCommand, movePageFlagCommand } from "../pages";
import { runCommand } from "../runCommand";
import type { AnyCommand } from "../types";

/**
 * Agent tools for pages, moves and holds (#357 wave 3): each matches the person's edit and its
 * undo step, a dry run refuses what the write refuses, and `delete_moves` and `delete_pages`
 * go only through the person's request card, checked again inside the write.
 */

beforeAll(async () => {
    await tolgee.run();
});

beforeEach(() => {
    resetHistorySteps();
    resetAgentRequests();
});

afterEach(() => {
    vi.restoreAllMocks();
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

/** The move over exactly `start`–`end` */
const moveOver = async (db: DbConnection, start: number, end: number) =>
    (await moveEdits.readMoves(db)).moves.find(
        (m) => m.start === start && m.end === end,
    )!.id;

type Result = Record<string, unknown> & { ok: boolean };

/** Opens a show and returns a caller for its agent tools, plus page ids by first beat */
async function openShow(db: DbConnection) {
    await startTimelineResolver(db);
    const show = showOpened("Show");
    const call = (tool: string, args: Record<string, unknown>) =>
        callAgentTool(tool, { show: show.id, ...args }) as Promise<Result>;
    const pg = async (start: number) => `pg_${await pageStarting(db, start)}`;
    return { call, pg };
}

/** Pages, moves, assignments, holds and positions at every page end */
async function showSnapshot(db: DbConnection) {
    await timelineResolverSettled();
    const flags = await flagsOf(db);
    const pages = flags.map((f) => ({
        id: f.page.id,
        name: f.page.name,
        isSubset: f.page.isSubset,
        notes: f.page.notes ?? null,
        range: f.range,
    }));
    const timelines = (await db.select().from(schema.timelines).all())
        .map((t) => `${t.name ?? ""}:${t.start_beat}-${t.end_beat}`)
        .sort();
    const assignments = (
        await db.select().from(schema.timeline_assignments).all()
    )
        .map((a) => `${a.marcher_id}:${a.start_beat}-${a.end_beat}:L${a.layer}`)
        .sort();
    const holds = (await readHeldMarks(db))
        .map((h) => `${h.marcherId}:${h.start}-${h.end}:${h.style ?? ""}`)
        .sort();
    const resolver = useTimelineResolverStore.getState().resolver!;
    const positions = MARCHERS.map((id) =>
        flags.map((f) => resolver.positionAt(id, f.range?.end ?? 0)),
    );
    return { pages, timelines, assignments, holds, positions };
}

/**
 * The person's edit and the agent's make the same show and the same undo step, and the agent's
 * undoes, redoes and undoes cleanly. Leaves the agent's edit applied.
 */
async function expectSameEdit(
    db: DbConnection,
    person: () => Promise<unknown>,
    byAgent: () => Promise<Result>,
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
    for (const [step, state] of [
        [performUndo, initial],
        [performRedo, personState],
        [performUndo, initial],
        [performRedo, personState],
    ] as const) {
        await step(db);
        expect(await showSnapshot(db)).toEqual(state);
    }
    return res;
}

/** A dry run refuses exactly as the write does, and neither writes */
async function expectSameRefusal(
    db: DbConnection,
    command: AnyCommand,
    params: unknown,
    write: () => Promise<Result>,
    expected: Record<string, unknown>,
) {
    const group = await getCurrentUndoGroup(db);
    const dry = await runCommand(command, params, {
        surface: "agent",
        db,
        dryRun: true,
    });
    const wrote = await write();
    expect(wrote).toMatchObject({ ok: false, ...expected });
    expect(dry.result).toMatchObject({
        ok: false,
        code: wrote.code,
        reason: wrote.reason,
    });
    expect(await getCurrentUndoGroup(db)).toBe(group);
}

/** Opens a request card and returns its id and lines */
async function openCard(
    call: (tool: string, args: Record<string, unknown>) => Promise<Result>,
    tool: string,
    args: Record<string, unknown>,
) {
    const req = await call(tool, args);
    expect(req, JSON.stringify(req)).toMatchObject({
        ok: true,
        status: "waiting_for_person",
    });
    const active = useAgentRequestStore.getState().active!;
    expect(active.destructive).toBe(true);
    return { id: req.request_id as string, lines: active.detailItems ?? [] };
}

/** The person approves the card; returns what the waiting agent gets */
async function approve(requestId: string) {
    const waited = callAgentTool("wait_for_request", {
        request_id: requestId,
        timeout_ms: 5000,
    });
    await useAgentRequestStore.getState().approve(requestId, {
        trusted: true,
        now: Date.now() + CLICK_GUARD_MS + 50,
    });
    return (await waited) as {
        ok: boolean;
        status: string;
        result: Result;
    };
}

describeDbTests("edit_pages, and subset on split_page and add_pages", (it) => {
    it("match the person's page edits", async ({ db, marchersAndPages: _ }) => {
        const { call, pg } = await openShow(db);
        const home = (await flagsOf(db))[0]!.page.id;
        const page2 = await pageStarting(db, 9);

        await expectSameEdit(
            db,
            () =>
                updatePages({
                    db,
                    modifiedPages: [
                        { id: page2, is_subset: true, notes: "<p>Horns</p>" },
                    ],
                }),
            () =>
                call("edit_pages", {
                    pages: [`pg_${page2}`],
                    subset: true,
                    notes: "<p>Horns</p>",
                }),
        );
        // Home can't be a subset page, in the dry run too
        await expectSameRefusal(
            db,
            editPagesCommand,
            { pages: [home], subset: true },
            () => call("edit_pages", { pages: [`pg_${home}`], subset: true }),
            { code: "edit_refused", param: "pages", ids: [`pg_${home}`] },
        );

        await expectSameEdit(
            db,
            () =>
                addPageFlag({ db, beat: 21, splitMoves: false, subset: true }),
            async () =>
                call("split_page", {
                    page: await pg(17),
                    at_count: 4,
                    subset: true,
                }),
        );
        await expectSameEdit(
            db,
            () => appendPageOfCounts({ db, counts: 8, subset: true }),
            () => call("add_pages", { counts: [8], subset: true }),
        );
    });
});

describeDbTests("move_page_flag", (it) => {
    it("drags a page's flag like the person, within the timeline's limits", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { call, pg } = await openShow(db);
        const page2 = await pageStarting(db, 9); // [9, 17), then [17, 25)

        await expectSameEdit(
            db,
            () => movePageFlag({ db, pageId: page2, beat: 20 }),
            () => call("move_page_flag", { page: `pg_${page2}`, by_counts: 3 }),
        );
        await expectSameEdit(
            db,
            () => movePageFlag({ db, pageId: page2, beat: 17 }),
            () => call("move_page_flag", { page: `pg_${page2}`, counts: 8 }),
        );
        // The next flag and a page of no counts stop it, in the dry run too
        for (const by_counts of [8, -8])
            await expectSameRefusal(
                db,
                movePageFlagCommand,
                { page: page2, by_counts },
                () =>
                    call("move_page_flag", { page: `pg_${page2}`, by_counts }),
                { code: "edit_refused", param: "by_counts" },
            );
        expect(
            await call("move_page_flag", {
                page: `pg_${(await flagsOf(db))[0]!.page.id}`,
                by_counts: 2,
            }),
        ).toMatchObject({ ok: false, code: "edit_refused", param: "page" });
        // Not while a move is isolated
        useTimelineSelectionStore.setState({
            isolation: {
                timelineId: await moveOver(db, 17, 25),
                start: 17,
                end: 25,
                restore: { startBeat: 17, playheadBeat: 25 },
            },
        });
        expect(
            await call("move_page_flag", { page: await pg(17), by_counts: 2 }),
        ).toMatchObject({ ok: false, code: "edit_refused" });
    });
});

describeDbTests("list_moves and the move tools", (it) => {
    it("list, split out, rename, retime, merge and split moves like the person", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { call, pg } = await openShow(db);
        const page2Move = await moveOver(db, 9, 17);
        const page3Move = await moveOver(db, 17, 25);

        const listed = (await callAgentTool("list_moves", {
            page: await pg(9),
        })) as {
            moves: unknown[];
        };
        expect(listed.moves).toEqual([
            {
                id: `mv_${page2Move}`,
                name: "Page 2",
                page: await pg(9),
                start_beat: 9,
                end_beat: 17,
                members: expect.arrayContaining(["m_1", "m_4"]),
            },
        ]);

        const split = (await expectSameEdit(
            db,
            () =>
                splitMarchersIntoNewMove({
                    db,
                    timelineId: page2Move,
                    marcherIds: [1, 2],
                }),
            () =>
                call("split_marchers_out", {
                    move: `mv_${page2Move}`,
                    performers: ["m_1", "m_2"],
                }),
        )) as { changed: { moves: string[] } };
        const own = split.changed.moves[0]!;
        const ownId = Number(own.slice(3));

        for (const name of ["Trumpet feature", null])
            await expectSameEdit(
                db,
                () => renameTimeline({ db, timelineId: ownId, name }),
                () => call("rename_move", { move: own, name }),
            );
        expect(
            await call("rename_move", { move: `mv_${page2Move}`, name: "No" }),
        ).toMatchObject({ ok: false, code: "edit_refused", param: "move" });

        // Page 2 count 2 is beat 11
        await expectSameEdit(
            db,
            () => resizeTimeline({ db, timelineId: ownId, start: 11, end: 17 }),
            async () =>
                call("retime_move", {
                    move: own,
                    start: { page: await pg(9), count: 2 },
                }),
        );
        await expectSameEdit(
            db,
            () => shiftTimeline({ db, timelineId: ownId, delta: -1 }),
            () => call("retime_move", { move: own, by_counts: -1 }),
        );
        await expectSameRefusal(
            db,
            moveEdits.retimeMoveCommand,
            { move: ownId, by_counts: -20 },
            () => call("retime_move", { move: own, by_counts: -20 }),
            { code: "edit_refused" },
        );
        expect(
            await call("retime_move", {
                move: `mv_${page3Move}`,
                by_counts: 2,
            }),
        ).toMatchObject({ ok: false, code: "edit_refused", param: "move" });

        const second = (
            (await call("split_marchers_out", {
                move: `mv_${page2Move}`,
                performers: ["m_3", "m_4"],
            })) as { changed: { moves: string[] } }
        ).changed.moves[0]!;
        await expectSameEdit(
            db,
            () =>
                mergeMoves({
                    db,
                    sourceId: Number(second.slice(3)),
                    targetId: ownId,
                }),
            () => call("merge_move_into_page", { move: second, into: own }),
        );
        // Its performers are already in page 3's move: the dry run refuses the same way
        await expectSameRefusal(
            db,
            moveEdits.mergeMoveCommand,
            { move: ownId, into: page3Move },
            () =>
                call("merge_move_into_page", {
                    move: own,
                    into: `mv_${page3Move}`,
                }),
            { code: "edit_refused" },
        );

        // Page 2 count 4 is beat 13, inside [10, 16)
        expect(
            await call("split_move", {
                move: own,
                at: { page: await pg(9), count: 4 },
            }),
        ).toMatchObject({
            ok: true,
            changed: { moves: [expect.any(String), own] },
        });

        // A locked prop stays as it is
        const [prop] = await createItems({
            db,
            newItems: [
                {
                    kind: "prop",
                    home: [100, 100],
                    beatId: await readFirstBeatId(db),
                    locked: true,
                    geometry: { outlineType: "rectangle", width: 2, depth: 1 },
                },
            ],
        });
        const locked = `m_${prop!.marcher_id}`;
        expect(
            await call("split_marchers_out", {
                move: `mv_${page3Move}`,
                performers: [locked],
            }),
        ).toMatchObject({ ok: false, code: "locked", ids: [locked] });
    });
});

describeDbTests("delete_moves", (it) => {
    /** Splits marchers 1 and 2 out of page 2's move into a move of their own */
    async function ownMove(db: DbConnection) {
        const split = await splitMarchersIntoNewMove({
            db,
            timelineId: await moveOver(db, 9, 17),
            marcherIds: [1, 2],
        });
        await timelineResolverSettled();
        return split.timeline.id;
    }

    it("deletes only after the person approves a card naming the move and everyone in it", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { call } = await openShow(db);
        const own = await ownMove(db);
        expect(agentCommands().some((c) => c.id === "deleteMoves")).toBe(false);

        await expectSameEdit(
            db,
            () => deleteTimelineAndCompare({ db, timelineId: own }),
            async () => {
                const card = await openCard(call, "delete_moves", {
                    moves: [`mv_${own}`],
                });
                expect(card.lines).toEqual([
                    "Move 1 (Page 2, counts 1–8) · 2 performers",
                    "T1 · Trumpet",
                    "T2 · Trumpet",
                ]);
                const out = await approve(card.id);
                expect(out).toMatchObject({ ok: true, status: "done" });
                return out.result;
            },
        );
        await performUndo(db);

        // A page's move, Basic mode: refused before any card
        expect(
            await call("delete_moves", {
                moves: [`mv_${await moveOver(db, 17, 25)}`],
            }),
        ).toMatchObject({ ok: false, code: "edit_refused", param: "moves" });
        useEditorModeStore.setState({ mode: "basic" });
        expect(
            await call("delete_moves", { moves: [`mv_${own}`] }),
        ).toMatchObject({ ok: false, code: "expert_only" });
        expect(useAgentRequestStore.getState().active).toBeNull();
    });

    it("refuses when the move is renamed while the card is open", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { call } = await openShow(db);
        const own = await ownMove(db);
        const card = await openCard(call, "delete_moves", {
            moves: [`mv_${own}`],
        });
        await renameTimeline({ db, timelineId: own, name: "Solo" });
        const group = await getCurrentUndoGroup(db);
        expect(await approve(card.id)).toMatchObject({
            status: "failed",
            result: { ok: false, code: "stale_revision", ids: [`mv_${own}`] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });

    it("the write checks the list again: a change after the card's check deletes nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { call } = await openShow(db);
        const own = await ownMove(db);
        const card = await openCard(call, "delete_moves", {
            moves: [`mv_${own}`],
        });
        // The card's check passes, then the move changes before the write starts
        vi.spyOn(moveEdits, "verifyListedMoves").mockImplementationOnce(
            async () => {
                await renameTimeline({ db, timelineId: own, name: "Solo" });
                return { ok: true };
            },
        );
        const group = await getCurrentUndoGroup(db);
        expect(await approve(card.id)).toMatchObject({
            status: "failed",
            result: { ok: false, code: "stale_revision", ids: [`mv_${own}`] },
        });
        // The rename is the only new step
        expect(await getCurrentUndoGroup(db)).toBe(group + 1);
        expect(
            (await moveEdits.readMoves(db)).moves.some((m) => m.id === own),
        ).toBe(true);
    });
});

describeDbTests("delete_pages", (it) => {
    it("deletes pages only after the person approves a card listing them", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { call } = await openShow(db);
        const page2 = await pageStarting(db, 9);
        const page4 = await pageStarting(db, 25);

        await expectSameEdit(
            db,
            () => deletePageFlags({ db, pageIds: new Set([page2]) }),
            async () => {
                const card = await openCard(call, "delete_pages", {
                    pages: [`pg_${page2}`],
                    moves: "keep",
                });
                expect(card.lines).toEqual(["Page 2 · 8 counts"]);
                return (await approve(card.id)).result;
            },
        );
        await performUndo(db);

        await expectSameEdit(
            db,
            () =>
                deletePagesWithMoves({ db, pageIds: new Set([page2, page4]) }),
            async () => {
                const card = await openCard(call, "delete_pages", {
                    pages: [`pg_${page4}`, `pg_${page2}`],
                    moves: "delete",
                });
                // Each page, in show order, then everyone whose motion on it goes
                const pageLines = card.lines.filter((l) =>
                    l.startsWith("Page"),
                );
                expect(pageLines).toEqual([
                    expect.stringMatching(
                        /^Page 2 · 8 counts · its moves for \d+ performers$/,
                    ),
                    expect.stringMatching(
                        /^Page 4 · 8 counts · its moves for \d+ performers$/,
                    ),
                ]);
                expect(card.lines[1]).toBe("B1 · Baritone");
                return (await approve(card.id)).result;
            },
        );
    });

    it("refuses when a listed page changes while the card is open", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { call } = await openShow(db);
        const page2 = await pageStarting(db, 9);
        const card = await openCard(call, "delete_pages", {
            pages: [`pg_${page2}`],
            moves: "keep",
        });
        await movePageFlag({ db, pageId: page2, beat: 19 });
        const group = await getCurrentUndoGroup(db);
        expect(await approve(card.id)).toMatchObject({
            status: "failed",
            result: { ok: false, code: "stale_revision" },
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });
});

describeDbTests("set_hold_end and split_hold", (it) => {
    it("change holds like the person, in Basic too", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { call, pg } = await openShow(db);
        const page2 = await pageStarting(db, 9);
        const page3 = await pageStarting(db, 17);
        await runCommand(
            setHoldCommand,
            { performers: [1, 2], when: { pages: [page2, page3] } },
            { surface: "agent", db },
        );
        await timelineResolverSettled();

        // Held over beats 9–25; page 3 count 4 is beat 21. Basic has them too
        useEditorModeStore.setState({ mode: "basic" });
        await expectSameEdit(
            db,
            () => setHoldEdge({ db, marcherIds: [1, 2], from: 25, to: 21 }),
            async () =>
                call("set_hold_end", {
                    performers: ["m_1", "m_2"],
                    from: { page: await pg(17), count: 8 },
                    to: { page: await pg(17), count: 4 },
                }),
        );
        // A hold keeps at least one count, in the dry run too
        await expectSameRefusal(
            db,
            setHoldEndCommand,
            { performers: [1], from: { beat: 21 }, to: { beat: 9 } },
            () =>
                call("set_hold_end", {
                    performers: ["m_1"],
                    from: { beat: 21 },
                    to: { beat: 9 },
                }),
            { code: "edit_refused", param: "to", ids: ["m_1"] },
        );

        await expectSameEdit(
            db,
            () => splitHoldAt({ db, marcherIds: [1], beat: 15 }),
            () => call("split_hold", { performers: ["m_1"], at: { beat: 15 } }),
        );
        const group = await getCurrentUndoGroup(db);
        expect(
            await call("split_hold", { performers: ["m_3"], at: { beat: 15 } }),
        ).toMatchObject({
            ok: true,
            changed: { marchers: [] },
            warnings: [{ code: "not_held", ids: ["m_3"] }],
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });
});

describeDbTests("every new tool", (it) => {
    it("refuses while playing, in Preview, and on an old revision", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { call, pg } = await openShow(db);
        const move = `mv_${await moveOver(db, 9, 17)}`;
        const calls: [string, Record<string, unknown>][] = [
            ["edit_pages", { pages: [await pg(9)], subset: true }],
            ["move_page_flag", { page: await pg(9), by_counts: 1 }],
            ["split_marchers_out", { move, performers: ["m_1"] }],
            ["retime_move", { move, by_counts: 1 }],
            ["rename_move", { move, name: "A" }],
            ["delete_moves", { moves: [move] }],
            ["delete_pages", { pages: [await pg(9)], moves: "keep" }],
            [
                "set_hold_end",
                { performers: ["m_1"], from: { beat: 9 }, to: { beat: 10 } },
            ],
            ["split_hold", { performers: ["m_1"], at: { beat: 13 } }],
        ];
        const group = await getCurrentUndoGroup(db);
        for (const [tool, args] of calls) {
            useIsPlayingStore.setState({ isPlaying: true });
            expect(await call(tool, args), tool).toMatchObject({
                ok: false,
                code: "playing",
            });
            useIsPlayingStore.setState({ isPlaying: false });
            usePreviewModeStore.setState({ isPreview: true });
            expect(await call(tool, args), tool).toMatchObject({
                ok: false,
                code: "read_only_view",
            });
            usePreviewModeStore.setState({ isPreview: false });
            if (tool.startsWith("delete_")) continue; // the card checks its own list
            expect(
                await call(tool, {
                    ...args,
                    expect_revision: showRevision() - 1,
                }),
                tool,
            ).toMatchObject({ ok: false, code: "stale_revision" });
        }
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });
});
