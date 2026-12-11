/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it as plainIt } from "vitest";
import { eq, or } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { agentResult } from "@/agents/agentResults";
import { allAgentTools } from "@/agents/agentTools";
import { showClosed, showOpened } from "@/agents/openShow";
import { runAgentCall } from "@/agents/runAgentCall";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import { readStepReport } from "@/db-functions/historyReport";
import { getBeats } from "@/db-functions/beat";
import { getMeasures } from "@/db-functions/measures";
import { deletePagesWithMoves } from "@/db-functions/pageDelete";
import { deletePageFlags } from "@/db-functions/pageFlags";
import { splitTimelineAtBeat } from "@/db-functions/timelineSplitAtBeat";
import {
    mergeMoves,
    splitMarchersIntoNewMove,
} from "@/db-functions/timelineSplitMoves";
import { calculateTimestamps, fromDatabaseBeat } from "@/global/classes/Beat";
import { fromDatabaseMeasures } from "@/global/classes/Measure";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { readMeters } from "@/tempo/meters";
import { rampLengths, retime } from "@/tempo/tempoMath";
import { changesFrom, laneTempos, typedChanges } from "@/tempo/tempoShape";
import { laneChangesOf, planSetTempo, unitsOf } from "@/tempo/setTempoPlan";
import { tempoDataOf } from "@/tempo/useTempoData";
import { writeDurations } from "@/tempo/tempoWrites";
import { createCountGrid } from "@/timeline/countGrid";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { pageTimelineIds } from "@/timeline/timelineViewModel";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { deletePagesCommand } from "../pageDeletes";
import { mergeMoveCommand, splitMoveCommand } from "../moveEdits";
import { setTempoCommand } from "../setTempo";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";
import type { AnyCommand } from "../types";

/**
 * Structure edits as an agent calls them (council plan 2026-12-11, Structure and checks), and the
 * same edits as the person's actions make them. The show is `marchersAndPages`: Home and pages 1
 * to 6 of 8 counts each; page 2's box is beats 9 to 17, page 3's 17 to 25.
 */

afterEach(() => {
    stopTimelineResolver();
    showClosed();
    useTimelineSelectionStore.getState().reset();
    useEditorModeStore.setState({ mode: "expert" });
});

const agent = (
    db: DbConnection,
    command: AnyCommand,
    params: unknown,
    dryRun = false,
) => runCommand(command, params, { surface: "agent", db, dryRun });

const flagsOf = async (db: DbConnection) =>
    pageFlags((await readShowTiming(db)).pages);

const pageStarting = async (db: DbConnection, start: number) =>
    (await flagsOf(db)).find((f) => f.range?.start === start)!.page.id;

const positionAt = (marcherId: number, beat: number) =>
    useTimelineResolverStore.getState().resolver!.positionAt(marcherId, beat);

/** The pages, the moves (without row ids) and some marchers' positions at every flag */
async function showState(db: DbConnection, marcherIds: number[]) {
    await timelineResolverSettled();
    const flags = await flagsOf(db);
    const pages = flags.map((f) => ({
        id: f.page.id,
        name: f.page.name,
        range: f.range,
    }));
    const moves = (await db.select().from(schema.timeline_assignments).all())
        .map((r) => `${r.marcher_id}:${r.start_beat}-${r.end_beat}`)
        .sort();
    const ends = flags.map((f) => f.range?.end ?? 0);
    const positions = marcherIds.map((id) =>
        ends.map((beat) => positionAt(id, beat)),
    );
    const beats = (
        await db
            .select({
                duration: schema.beats.duration,
                hold: schema.beats.tempo_hold,
                change: schema.beats.tempo_change,
            })
            .from(schema.beats)
            .orderBy(schema.beats.position)
            .all()
    ).map((b) => `${b.duration.toFixed(6)}:${b.hold ?? 0}:${b.change ?? 0}`);
    return { pages, moves, positions, beats };
}

/**
 * Runs the person's edit, then undoes it and runs the agent's: both make one undo step with the
 * same change report and leave the show the same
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
    const personState = await showState(db, marcherIds);
    await performUndo(db);
    await timelineResolverSettled();
    const before = await getCurrentUndoGroup(db);
    const outcome = await byAgent();
    expect(outcome.result.ok, JSON.stringify(outcome.result)).toBe(true);
    expect(isValidResult(outcome.result)).toBe(true);
    expect(await getCurrentUndoGroup(db)).toBe(before + 1);
    expect(await readStepReport(db, "undo", before + 1)).toEqual(personReport);
    expect(await showState(db, marcherIds)).toEqual(personState);
    return outcome;
}

const call = (tool: string, args: unknown) => ({
    callId: "c1",
    tool,
    args,
    client: "Test Agent",
});

/** Calls a tool as an agent over MCP would: typed ids in and out */
const agentOverMcp = () => {
    const show = showOpened("Show");
    const tools = new Map(allAgentTools().map((t) => [t.listing.name, t]));
    return async (tool: string, args: Record<string, unknown>) =>
        (
            await runAgentCall(
                // Write tools name the show they mean; read tools read the open one
                call(
                    tool,
                    tool === "run_checks" ? args : { show: show.id, ...args },
                ),
                tools,
                new AbortController().signal,
            )
        ).result;
};

/** The stored moves: which are pages' own, and who is in each */
async function movesOf(db: DbConnection) {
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
    return { timelines, pageMoves: pageTimelineIds(timelines, boxes) };
}

const pageMoveOver = async (
    db: DbConnection,
    range: { start: number; end: number },
) => {
    const { timelines, pageMoves } = await movesOf(db);
    return timelines.find(
        (t) =>
            pageMoves.has(t.id) &&
            t.start === range.start &&
            t.end === range.end,
    )!.id;
};

const MARCHERS = [1, 2, 3];

describeDbTests("delete_pages", (it) => {
    it('"keep" is the person\'s Delete page: same step, same show', async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const outcome = await expectSameEdit(
            db,
            MARCHERS,
            () => deletePageFlags({ db, pageIds: new Set([page2]) }),
            () =>
                agent(db, deletePagesCommand, {
                    pages: [page2],
                    moves: "keep",
                }),
        );
        const flags = await flagsOf(db);
        expect(flags.find((f) => f.page.id === page2)).toBeUndefined();
        // The page after it took its counts
        const grown = flags.find((f) => f.range?.start === 9)!;
        expect(grown.range).toEqual({ start: 9, end: 25 });
        expect(
            agentResult(outcome.result, deletePagesCommand.params),
        ).toMatchObject({
            ok: true,
            summary:
                "Deleted a page; its counts joined the page after it, and motion didn't change.",
            target: { pages: [`pg_${page2}`] },
            changed: {
                removed_pages: [`pg_${page2}`],
                pages: [`pg_${grown.page.id}`],
            },
            step: expect.stringMatching(/^st_/),
        });
    });

    it('"delete" is the person\'s Delete page and its moves: same step, same show', async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const page4 = await pageStarting(db, 25);
        const outcome = await expectSameEdit(
            db,
            MARCHERS,
            () =>
                deletePagesWithMoves({ db, pageIds: new Set([page2, page4]) }),
            () =>
                agent(db, deletePagesCommand, {
                    pages: [page4, page2],
                    moves: "delete",
                }),
        );
        const result = agentResult(outcome.result, deletePagesCommand.params);
        expect(result).toMatchObject({
            ok: true,
            summary: expect.stringMatching(
                /^Deleted 2 pages and their moves\./,
            ),
            changed: { removed_pages: [`pg_${page4}`, `pg_${page2}`] },
        });
        const flags = await flagsOf(db);
        expect(flags.map((f) => f.page.id)).not.toContain(page2);
        expect(flags.map((f) => f.page.id)).not.toContain(page4);
        // The page before each took its counts
        expect(flags.map((f) => f.range)).toEqual([
            null,
            { start: 1, end: 17 },
            { start: 17, end: 33 },
            { start: 33, end: 41 },
            { start: 41, end: 49 },
        ]);
    });

    it("refuses Home, unknown pages and bare numbers, writing nothing; a dry run writes nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const call = agentOverMcp();
        const home = (await flagsOf(db))[0]!.page.id;
        const page2 = await pageStarting(db, 9);
        const group = await getCurrentUndoGroup(db);
        expect(
            await call("delete_pages", {
                pages: [`pg_${page2}`, `pg_${home}`],
                moves: "keep",
            }),
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "pages",
            ids: [`pg_${home}`],
        });
        expect(
            await call("delete_pages", {
                pages: [`pg_${page2}`, "pg_9999"],
                moves: "delete",
            }),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "pages",
            ids: ["pg_9999"],
        });
        expect(
            await call("delete_pages", { pages: [page2], moves: "keep" }),
        ).toMatchObject({ ok: false, code: "invalid_params" });
        const before = await showState(db, MARCHERS);
        expect(
            (
                await agent(
                    db,
                    deletePagesCommand,
                    { pages: [page2], moves: "keep" },
                    true,
                )
            ).result,
        ).toMatchObject({ ok: true, summary: "Would delete a page." });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(await showState(db, MARCHERS)).toEqual(before);
    });
});

describeDbTests("split_move and merge_move_into_page", (it) => {
    it("split_move is the person's Split at playhead: same step, same show", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const move = await pageMoveOver(db, { start: 9, end: 17 });
        const outcome = await expectSameEdit(
            db,
            MARCHERS,
            () => splitTimelineAtBeat({ db, timelineId: move, beat: 13 }),
            () =>
                agent(db, splitMoveCommand, {
                    performer: 1,
                    at: { page: page2, count: 4 },
                }),
        );
        expect(
            agentResult(outcome.result, splitMoveCommand.params),
        ).toMatchObject({
            ok: true,
            summary: "Split the move in two.",
            target: { page: `pg_${page2}`, count: 4, beat: 13 },
            changed: { marchers: expect.arrayContaining(["m_1", "m_2"]) },
        });
        const ranges = (await movesOf(db)).timelines
            .filter((t) => t.start >= 9 && t.end <= 17)
            .map((t) => [t.start, t.end]);
        expect(ranges).toEqual(
            expect.arrayContaining([
                [9, 13],
                [13, 17],
            ]),
        );
    });

    it("merge_move_into_page is the person's Merge into page: same step, same show", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const pageMove = await pageMoveOver(db, { start: 9, end: 17 });
        // Marchers 1 and 2 get a move of their own over page 2
        const split = await splitMarchersIntoNewMove({
            db,
            timelineId: pageMove,
            marcherIds: [1, 2],
        });
        await timelineResolverSettled();
        const outcome = await expectSameEdit(
            db,
            MARCHERS,
            () =>
                mergeMoves({
                    db,
                    sourceId: split.timeline.id,
                    targetId: pageMove,
                }),
            () =>
                agent(db, mergeMoveCommand, {
                    performer: 2,
                    at: { page: page2, count: 5 },
                }),
        );
        expect(
            agentResult(outcome.result, mergeMoveCommand.params),
        ).toMatchObject({
            ok: true,
            summary: "Merged the move into the page.",
            target: { page: `pg_${page2}`, start_beat: 9, end_beat: 17 },
            changed: { marchers: ["m_1", "m_2"] },
            step: expect.stringMatching(/^st_/),
        });
    });

    it("refuses Basic, unknown performers and pages, counts outside the page, and no or a page's own move", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const call = agentOverMcp();
        const page2 = await pageStarting(db, 9);
        const home = (await flagsOf(db))[0]!.page.id;
        const group = await getCurrentUndoGroup(db);
        const at = { page: `pg_${page2}`, count: 4 };
        expect(
            await call("split_move", { performer: "m_9999", at }),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "performer",
            ids: ["m_9999"],
        });
        expect(
            await call("split_move", {
                performer: "m_1",
                at: { page: "pg_9999", count: 4 },
            }),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "at.page",
            ids: ["pg_9999"],
        });
        expect(
            await call("split_move", {
                performer: "m_1",
                at: { page: `pg_${home}`, count: 1 },
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "at.page",
        });
        expect(
            await call("split_move", {
                performer: "m_1",
                at: { page: `pg_${page2}`, count: 9 },
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "at.count",
        });
        // Its last count is the move's end: nothing to split there
        expect(
            await call("split_move", {
                performer: "m_1",
                at: { page: `pg_${page2}`, count: 8 },
            }),
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "performer",
        });
        // A page's own move isn't merged into a page
        expect(
            await call("merge_move_into_page", { performer: "m_1", at }),
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "performer",
            reason: "That performer has no move covering that count.",
        });
        expect(await call("split_move", { performer: 1, at })).toMatchObject({
            ok: false,
            code: "invalid_params",
        });
        useEditorModeStore.setState({ mode: "basic" });
        expect(
            await call("split_move", { performer: "m_1", at }),
        ).toMatchObject({ ok: false, code: "expert_only" });
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });
});

describeDbTests("set_tempo", (it) => {
    it("is the tempo band's Set tempo: same step, same counts and points", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const page3 = await pageStarting(db, 17);
        // The band's edit over the show as the band reads it: the timing objects
        // (`useTimingObjects`), the beat flags (`tempoMarksQuery`) and the lanes (`useTempoData`)
        const person = async () => {
            const beats = calculateTimestamps(
                (await getBeats({ db })).map((beat, i) =>
                    fromDatabaseBeat(beat, i),
                ),
            );
            const measures = fromDatabaseMeasures({
                databaseMeasures: await getMeasures({ db }),
                allBeats: beats,
                measurementNumberOffset: 1,
            });
            const marks = await db
                .select({
                    id: schema.beats.id,
                    hold: schema.beats.tempo_hold,
                    change: schema.beats.tempo_change,
                })
                .from(schema.beats)
                .where(
                    or(
                        eq(schema.beats.tempo_hold, 1),
                        eq(schema.beats.tempo_change, 1),
                    ),
                );
            const data = tempoDataOf({
                beats,
                measures,
                countGrid: createCountGrid({
                    beats,
                    measureStarts: measures.map((m) => m.startBeat.index),
                }),
                marks,
                beatCount: beats.length - 1,
                audioOffset: 0,
            });
            const units = unitsOf(data.measures, readMeters(data.measures));
            const plan = planSetTempo({
                durations: data.durations,
                holds: data.holds,
                units,
                changes: laneChangesOf(data, units),
                from: 9,
                to: 25,
                bpmFrom: 90,
                bpmTo: 140,
            });
            // `commitEdit`, as the band's commit runs it
            await writeDurations({
                before: data.durations,
                after: plan.durations,
                changes: plan.changes,
            });
        };
        const outcome = await expectSameEdit(db, MARCHERS, person, () =>
            agent(db, setTempoCommand, {
                range: { first_page: page2, last_page: page3 },
                bpm: 90,
                to_bpm: 140,
            }),
        );
        expect(
            agentResult(outcome.result, setTempoCommand.params),
        ).toMatchObject({
            ok: true,
            summary: "Set 16 counts to change from 90 to 140 BPM.",
            target: { start_beat: 9, end_beat: 25 },
            changed: { pages: [`pg_${page2}`, `pg_${page3}`] },
        });
        // Counts outside the range keep their lengths
        const durations = (
            await db
                .select({ duration: schema.beats.duration })
                .from(schema.beats)
                .orderBy(schema.beats.position)
                .all()
        ).map((b) => b.duration);
        expect(durations[9]).toBeCloseTo(60 / 90, 6);
        expect(durations[24]).toBeGreaterThan(60 / 140 - 1e-6);
    });

    it("a steady tempo already set changes nothing and adds no step; refusals name the part at fault", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const call = agentOverMcp();
        const page2 = `pg_${await pageStarting(db, 9)}`;
        const home = `pg_${(await flagsOf(db))[0]!.page.id}`;
        const set = {
            range: { first_page: page2, last_page: page2 },
            bpm: 100,
        };
        expect(await call("set_tempo", set)).toMatchObject({ ok: true });
        const group = await getCurrentUndoGroup(db);
        expect(await call("set_tempo", set)).toMatchObject({
            ok: true,
            summary: "The range already plays at that tempo; nothing changed.",
            changed: { pages: [] },
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(
            await call("set_tempo", {
                range: { first_page: page2, last_page: "pg_9999" },
                bpm: 100,
            }),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "range.last_page",
            ids: ["pg_9999"],
        });
        expect(
            await call("set_tempo", {
                range: { first_page: home, last_page: page2 },
                bpm: 100,
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "range.first_page",
        });
        const page4 = `pg_${await pageStarting(db, 25)}`;
        expect(
            await call("set_tempo", {
                range: { first_page: page4, last_page: page2 },
                bpm: 100,
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "range.last_page",
        });
        expect(
            await call("set_tempo", {
                range: { first_measure: 999, last_measure: 999 },
                bpm: 100,
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "range.first_measure",
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });
});

describe("planSetTempo", () => {
    plainIt("is the band's arithmetic as it was before it moved out", () => {
        const durations = [0, 0.5, 0.5, 0.5, 0.5, 0.6, 0.6, 0.6, 0.6, 0.5];
        const units = [2, 2, 2, 2, 2, 3, 3, 2, 2, 2];
        const holds = new Set([6]);
        const data = { durations, holds, changes: new Set<number>() };
        // What TempoBand computed inline before (setTempo, the lane's points)
        const changes = changesFrom(
            laneTempos(durations, units, holds, durations.length),
        );
        expect(laneChangesOf(data, units)).toEqual(changes);
        const stored = new Set([3, 7]);
        expect(laneChangesOf({ ...data, changes: stored }, units)).toBe(stored);
        for (const [from, to, a, b] of [
            [2, 8, 120, 120],
            [1, 9, 80, 160],
            [5, 7, 200, 60],
        ] as const) {
            const before = retime(
                durations,
                from,
                to,
                rampLengths(to - from, a, b).map(
                    (l, i) => (l * (units[from + i] ?? 2)) / 2,
                ),
                { fixed: holds },
            );
            expect(
                planSetTempo({
                    durations,
                    holds,
                    units,
                    changes: stored,
                    from,
                    to,
                    bpmFrom: a,
                    bpmTo: b,
                }),
            ).toEqual({
                ...before,
                changes: typedChanges(stored, from, to, durations.length),
            });
        }
    });

    plainIt("unitsOf reads each measure's grouping by spec beat", () => {
        expect(
            unitsOf(
                [{ start: 1 }, { start: 3 }],
                [{ units: [2, 2] }, { units: [2, 2, 3] }],
            ),
        ).toEqual([undefined, 2, 2, 2, 2, 3]);
    });
});

describeDbTests("run_checks", (it) => {
    it("reports collisions per page with performer ids, and refuses unknown pages", async ({
        db,
        marchersAndPages: _,
    }) => {
        // Marcher 2 starts on marcher 1's spot
        const one = await db
            .select()
            .from(schema.marchers)
            .where(eq(schema.marchers.id, 1))
            .get();
        await db
            .update(schema.marchers)
            .set({ home_x: one!.home_x, home_y: one!.home_y })
            .where(eq(schema.marchers.id, 2));
        await startTimelineResolver(db);
        const call = agentOverMcp();
        const all = (await call("run_checks", {})) as {
            ok: boolean;
            summary: string;
            pages: {
                page_id: string;
                collisions: { performers: string[] }[];
            }[];
        };
        expect(all.ok, JSON.stringify(all)).toBe(true);
        const flags = await flagsOf(db);
        // Every page, Home (the starting positions) included
        expect(all.pages.map((p) => p.page_id)).toEqual(
            flags.map((f) => `pg_${f.page.id}`),
        );
        expect(all.pages[0]!.collisions).toEqual([
            expect.objectContaining({ performers: ["m_1", "m_2"] }),
        ]);
        expect(all.summary).toMatch(/^Checked 7 pages: [1-9]\d* collisions?, /);
        const page2 = `pg_${await pageStarting(db, 9)}`;
        const onPage2 = (await call("run_checks", {
            pages: [page2],
            checks: ["collisions"],
        })) as { pages: { page_id: string; big_steps: unknown[] }[] };
        expect(onPage2.pages).toHaveLength(1);
        expect(onPage2.pages[0]).toMatchObject({
            page_id: page2,
            big_steps: [],
        });
        expect(
            await call("run_checks", { pages: [page2, "pg_9999"] }),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "pages",
            ids: ["pg_9999"],
        });
        expect(await call("run_checks", { pages: [2] })).toMatchObject({
            ok: false,
            code: "invalid_params",
        });
    });
});
