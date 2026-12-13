/* eslint-disable max-lines-per-function */
import { afterEach, beforeEach, describe, expect, it as unit } from "vitest";
import { asc, eq } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { callAgentTool } from "@/test/agentHarness";
import {
    getCurrentUndoGroup,
    incrementUndoGroup,
    performRedo,
    performUndo,
} from "@/db-functions/history";
import { resetHistorySteps } from "@/db-functions/historySteps";
import { showClosed, showOpened } from "@/agents/openShow";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { usePreviewModeStore } from "@/stores/PreviewModeStore";
import { readAudioOffsetSeconds, writeAudioOffset } from "@/tempo/audioOffset";
import {
    deleteArgsFor,
    insertArgsFor,
    lostMarksForRemove,
    planAddCounts,
    planRemoveCounts,
    wouldRemoveAnyPage,
} from "@/tempo/countEditPlan";
import {
    parseHoldSeconds,
    planEditHold,
    planToggleHold,
} from "@/tempo/holdPlan";
import { readMeters } from "@/tempo/meters";
import { laneChangesOf, unitsOf } from "@/tempo/setTempoPlan";
import {
    deleteCounts,
    insertCounts,
    moveRehearsalMark,
    readHiddenSetsIn,
    readMovesIn,
    setMeasureNumber,
    setRehearsalMark,
    writeDurations,
    writeMarks,
} from "@/tempo/tempoWrites";
import { buildRichShow } from "@/tempo/__test__/countEditShow";
import { readTempo } from "../setTempo";
import { setTimeSignatureCommand } from "../setTimeSignature";
import { deleteCountsCommand, insertCountsCommand } from "../countEdits";
import {
    editMeasureCommand,
    setAudioOffsetCommand,
    setHeldCountsCommand,
} from "../musicEdits";
import { runCommand } from "../runCommand";
import { isValidResult } from "../result";
import type { AnyCommand } from "../types";

/**
 * Music and timing agent tools (gap audit T1, T2, T3, T4, T5, T7):
 * - `insert_counts`, `delete_counts`, `edit_measure`, `set_held_counts`, `set_audio_offset`.
 * Tests parity with Edit music's real paths, one-step undo/redo/undo, dry-run safety,
 * revision checks, Basic/Expert/playing/Preview boundaries, and `get_music` round trips.
 */

const run = (
    db: DbConnection,
    cmd: AnyCommand,
    params: unknown,
    dryRun = false,
) => runCommand(cmd, params, { surface: "agent", db, dryRun });

afterEach(() => {
    showClosed();
    useEditorModeStore.setState({ mode: "expert" });
    useIsPlayingStore.setState({ isPlaying: false });
    usePreviewModeStore.setState({ isPreview: false });
});

/** Snapshot of beats, measures, pages, timelines and tempo_settings for parity & undo checks */
async function musicSnapshot(db: DbConnection): Promise<string> {
    const beats = await db
        .select({
            id: schema.beats.id,
            duration: schema.beats.duration,
            hold: schema.beats.tempo_hold,
            change: schema.beats.tempo_change,
            notes: schema.beats.notes,
        })
        .from(schema.beats)
        .orderBy(asc(schema.beats.position))
        .all();
    const ordinal = new Map(beats.map((b, i) => [b.id, i]));
    const measures = (await db.select().from(schema.measures).all())
        .map((m) => ({
            start: ordinal.get(m.start_beat) ?? -1,
            meter: m.meter,
            grouping: m.grouping,
            number_override: m.number_override,
            mark: m.rehearsal_mark,
            notes: m.notes,
        }))
        .sort((a, b) => a.start - b.start);
    const pages = (await db.select().from(schema.pages).all())
        .map((p) => ({
            id: p.id,
            start: ordinal.get(p.start_beat) ?? -1,
        }))
        .sort((a, b) => a.start - b.start);
    const timelines = (
        await db
            .select({
                start: schema.timelines.start_beat,
                end: schema.timelines.end_beat,
            })
            .from(schema.timelines)
            .all()
    ).sort((a, b) => a.start - b.start || a.end - b.end);
    const offset = await readAudioOffsetSeconds(db, 0);
    return JSON.stringify({
        beats: beats.map(({ duration, hold, change, notes }) => ({
            duration: Math.round(duration * 1e6) / 1e6,
            hold,
            change,
            notes,
        })),
        measures,
        pages,
        timelines,
        offset,
    });
}

/** Verify one undo step, then undo -> redo -> undo brings the DB back cleanly */
async function expectUndoRedoUndo(
    db: DbConnection,
    before: string,
    after: string,
    groupBefore: number,
) {
    expect(await getCurrentUndoGroup(db)).toBe(groupBefore + 1);
    expect(after).not.toBe(before);
    await performUndo(db);
    expect(await musicSnapshot(db)).toBe(before);
    await performRedo(db);
    expect(await musicSnapshot(db)).toBe(after);
    await performUndo(db);
    expect(await musicSnapshot(db)).toBe(before);
}

describe("countEditPlan and holdPlan unit helpers", () => {
    unit("parseHoldSeconds accepts 0.05..600 with optional 's' suffix", () => {
        expect(parseHoldSeconds("2.5")).toBe(2.5);
        expect(parseHoldSeconds(" 2.5s ")).toBe(2.5);
        expect(parseHoldSeconds("0.05")).toBe(0.05);
        expect(parseHoldSeconds("600")).toBe(600);
        expect(parseHoldSeconds("0.04")).toBeNull();
        expect(parseHoldSeconds("601")).toBeNull();
        expect(parseHoldSeconds("abc")).toBeNull();
    });

    unit(
        "planToggleHold and planEditHold update holds and durations cleanly",
        () => {
            const toggled = planToggleHold(new Set([3]), 5);
            expect(toggled.making).toBe(true);
            expect([...toggled.holds].sort((a, b) => a - b)).toEqual([3, 5]);
            const cleared = planToggleHold(toggled.holds, 5);
            expect(cleared.making).toBe(false);
            expect([...cleared.holds]).toEqual([3]);

            const retimed = planEditHold([0, 0.5, 0.5, 0.5], 2, 3.25);
            expect(retimed.durations).toEqual([0, 0.5, 3.25, 0.5]);
        },
    );

    unit(
        "lostMarksForRemove and wouldRemoveAnyPage match tempoWrites rules",
        () => {
            const measures = [
                {
                    start: 1,
                    number: 1,
                    mark: "A",
                    counts: 4,
                    id: 1,
                    overridden: false,
                },
                {
                    start: 5,
                    number: 2,
                    mark: "B",
                    counts: 4,
                    id: 2,
                    overridden: false,
                },
                {
                    start: 9,
                    number: 3,
                    mark: "C",
                    counts: 4,
                    id: 3,
                    overridden: false,
                },
            ];
            // Removing m2 alone: survivor m3 already has "C", so "B" is lost
            expect(
                lostMarksForRemove(measures, 5, 9).map((m) => m.mark),
            ).toEqual(["B"]);
            // Removing m1 + m2 when m3 has no mark: m1's "A" carries onto m3, "B" is lost
            const noC = measures.map((m) =>
                m.number === 3 ? { ...m, mark: null } : m,
            );
            expect(lostMarksForRemove(noC, 1, 9).map((m) => m.mark)).toEqual([
                "B",
            ]);

            expect(
                wouldRemoveAnyPage(
                    [null, { start: 1, end: 9 }, { start: 9, end: 17 }],
                    9,
                    17,
                ),
            ).toBe(true);
            expect(
                wouldRemoveAnyPage(
                    [null, { start: 1, end: 9 }, { start: 9, end: 17 }],
                    9,
                    16,
                ),
            ).toBe(false);
        },
    );
});

describeDbTests("T1: insert_counts", (it) => {
    beforeEach(() => resetHistorySteps());

    it("inserts 1 count with keep, shift and adjust, matching Edit music's askAdd", async ({
        db,
        marchersAndPages: _,
    }) => {
        // Parity with TempoBand askAdd -> Keep everything else in place (before m4 count 2)
        const before = await musicSnapshot(db);
        const group = await getCurrentUndoGroup(db);
        const keepOutcome = await run(db, insertCountsCommand, {
            at: { measure: 4, count: 2, position: "before" },
            counts: 1,
            drill: "keep",
        });
        expect(isValidResult(keepOutcome.result)).toBe(true);
        expect(keepOutcome.result).toMatchObject({
            ok: true,
            summary: "Added 1 count before measure 4 count 2.",
        });
        const byAgentKeep = await musicSnapshot(db);
        await expectUndoRedoUndo(db, before, byAgentKeep, group);

        // Drive the person's path: planAddCounts + insertCounts(insertArgsFor(plan, "keep"))
        const tempo = await readTempo(db);
        const m4 = tempo.data.measures.find((m) => m.number === 4)!;
        const pageStarts = new Set(
            tempo.flags.flatMap((f) => (f.range ? [f.range.start] : [])),
        );
        const plan = planAddCounts({
            data: tempo.data,
            at: m4.start + 1,
            count: 1,
            moves: await readMovesIn(db),
            isPageStart: (b) => pageStarts.has(b),
        });
        await insertCounts(insertArgsFor(plan, "keep")!);
        expect(await musicSnapshot(db)).toBe(byAgentKeep);
        await performUndo(db);

        // Parity with TempoBand askAdd -> Shift everything after (after m4 count 4)
        const adjustOutcome = await run(db, insertCountsCommand, {
            at: { measure: 4, count: 4, position: "after" },
            counts: 1,
            drill: "adjust",
        });
        expect(adjustOutcome.result).toMatchObject({
            ok: true,
            summary: "Added 1 count after measure 4 count 4.",
        });
        const byAgentAdjust = await musicSnapshot(db);
        await performUndo(db);
        const planAfter = planAddCounts({
            data: tempo.data,
            at: m4.start + 4,
            count: 1,
            moves: await readMovesIn(db),
            isPageStart: (b) => pageStarts.has(b),
        });
        await insertCounts(insertArgsFor(planAfter, "adjust")!);
        expect(await musicSnapshot(db)).toBe(byAgentAdjust);
        await performUndo(db);

        // Shift mode: shifts music later while moves keep their count length
        const beforeShift = await musicSnapshot(db);
        const shiftGroup = await getCurrentUndoGroup(db);
        const shiftOutcome = await run(db, insertCountsCommand, {
            at: { measure: 4, count: 2 },
            counts: 2,
            drill: "shift",
        });
        expect(shiftOutcome.result).toMatchObject({
            ok: true,
            summary: "Added 2 counts before measure 4 count 2.",
        });
        const byShift = await musicSnapshot(db);
        await expectUndoRedoUndo(db, beforeShift, byShift, shiftGroup);
    });

    it("inserts whole measures before and after a measure, preserving time signatures, and supports dry run", async ({
        db,
        marchersAndPages: _,
    }) => {
        // Put 3/4 on measure 3 so we test copying following meter (before) vs inheriting previous (after)
        await run(db, setTimeSignatureCommand, {
            measure: 3,
            time_signature: "3/4",
        });
        const before = await musicSnapshot(db);
        const group = await getCurrentUndoGroup(db);

        // Dry run writes nothing
        const dry = await run(
            db,
            insertCountsCommand,
            { at: { measure: 3 }, measures: 1, drill: "adjust" },
            true,
        );
        expect(dry.result).toMatchObject({
            ok: true,
            dryRun: true,
            summary: "Would add 1 measure before measure 3.",
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(await musicSnapshot(db)).toBe(before);

        // Add 1 measure before m3 (3/4): parity with TempoBand "Add a measure before"
        const resBefore = await run(db, insertCountsCommand, {
            at: { measure: 3 },
            measures: 1,
            drill: "adjust",
        });
        expect(resBefore.result).toMatchObject({
            ok: true,
            summary: "Added 1 measure before measure 3.",
        });
        const byAgent = await musicSnapshot(db);
        const m3Now = (await readTempo(db)).data.measures.find(
            (m) => m.number === 3,
        )!;
        expect(m3Now).toMatchObject({ counts: 3, meter: "3/4" });
        await performUndo(db);

        // Person's path
        const tempo = await readTempo(db);
        const m3 = tempo.data.measures.find((m) => m.number === 3)!;
        const pageStarts = new Set(
            tempo.flags.flatMap((f) => (f.range ? [f.range.start] : [])),
        );
        const plan = planAddCounts({
            data: tempo.data,
            at: m3.start,
            count: m3.counts,
            asMeasure: true,
            moves: await readMovesIn(db),
            isPageStart: (b) => pageStarts.has(b),
        });
        await insertCounts(insertArgsFor(plan, "adjust")!);
        expect(await musicSnapshot(db)).toBe(byAgent);
        await performUndo(db);

        // Add 2 measures after m2 (4/4, right before 3/4 m3): inherits 4/4, leaves 3/4 on m5
        const afterRes = await run(db, insertCountsCommand, {
            at: { measure: 2, position: "after" },
            measures: 2,
            drill: "adjust",
        });
        expect(afterRes.result).toMatchObject({
            ok: true,
            summary: "Added 2 measures after measure 2.",
        });
        const ms = (await readTempo(db)).data.measures;
        expect(ms.find((m) => m.number === 3)).toMatchObject({ counts: 4 });
        expect(ms.find((m) => m.number === 4)).toMatchObject({ counts: 4 });
        expect(ms.find((m) => m.number === 5)).toMatchObject({
            counts: 3,
            meter: "3/4",
        });
        await expectUndoRedoUndo(db, before, await musicSnapshot(db), group);
    });
});

describeDbTests("T2: delete_counts", (it) => {
    beforeEach(() => resetHistorySteps());

    it("removes counts and measures with keep, shift and adjust, matching Edit music's askRemove", async ({
        db,
        marchersAndPages: _,
    }) => {
        const before = await musicSnapshot(db);
        const group = await getCurrentUndoGroup(db);

        // Dry run writes nothing
        const dry = await run(
            db,
            deleteCountsCommand,
            {
                range: { start: { measure: 4, count: 2 } },
                drill: "keep",
            },
            true,
        );
        expect(dry.result).toMatchObject({
            ok: true,
            dryRun: true,
            summary: "Would remove 1 count.",
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(await musicSnapshot(db)).toBe(before);

        // Remove 1 count with keep: parity with TempoBand askRemove -> Keep everything else in place
        const resKeep = await run(db, deleteCountsCommand, {
            range: { start: { measure: 4, count: 2 } },
            drill: "keep",
        });
        expect(isValidResult(resKeep.result)).toBe(true);
        expect(resKeep.result).toMatchObject({
            ok: true,
            summary: "Removed 1 count.",
        });
        const byAgentKeep = await musicSnapshot(db);
        await expectUndoRedoUndo(db, before, byAgentKeep, group);

        // Person's path
        const tempo = await readTempo(db);
        const m4 = tempo.data.measures.find((m) => m.number === 4)!;
        const plan = planRemoveCounts({
            data: tempo.data,
            from: m4.start + 1,
            to: m4.start + 2,
            moves: await readMovesIn(db),
            hidden: [],
        });
        await deleteCounts(deleteArgsFor(plan, "keep")!);
        expect(await musicSnapshot(db)).toBe(byAgentKeep);
        await performUndo(db);

        // Remove a whole measure with adjust: parity with TempoBand "Remove this measure"
        const resMeasure = await run(db, deleteCountsCommand, {
            measures: { first_measure: 4 },
            drill: "adjust",
        });
        expect(resMeasure.result).toMatchObject({
            ok: true,
            summary: "Removed 4 counts.",
        });
        const byAgentMeasure = await musicSnapshot(db);
        await performUndo(db);
        const planM4 = planRemoveCounts({
            data: tempo.data,
            from: m4.start,
            to: m4.start + m4.counts,
            moves: await readMovesIn(db),
            hidden: [],
        });
        await deleteCounts(deleteArgsFor(planM4, "adjust")!);
        expect(await musicSnapshot(db)).toBe(byAgentMeasure);
        await performUndo(db);

        // Refuses removing a whole page (2 measures = 8 counts = Page 2)
        const pageRefused = await run(db, deleteCountsCommand, {
            measures: { first_measure: 3, last_measure: 4 },
            drill: "adjust",
        });
        expect(pageRefused.result).toMatchObject({
            ok: false,
            code: "edit_refused",
        });
        // Refuses `keep` for removing more than 1 count
        const keepRefused = await run(db, deleteCountsCommand, {
            measures: { first_measure: 4 },
            drill: "keep",
        });
        expect(keepRefused.result).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "drill",
        });
    });

    it("warns on lost rehearsal marks, refuses emptying a move, and enforces hidden-set checks with end_hidden_moves_early", async ({
        db,
        marchersAndPages: _,
    }) => {
        await buildRichShow(db);
        // Seal raw setup writes from buildRichShow before measuring our command's single undo step
        await incrementUndoGroup(db);
        const show = showOpened("Rich Show");
        const before = await musicSnapshot(db);
        const group = await getCurrentUndoGroup(db);

        // Removing every count of keyframe (counts 11–13 = m3 c3 .. m4 c1) is refused even on dry run
        const emptyDry = await run(
            db,
            deleteCountsCommand,
            {
                range: {
                    start: { measure: 3, count: 3 },
                    end: { measure: 4, count: 1 },
                },
                drill: "adjust",
            },
            true,
        );
        expect(emptyDry.result).toMatchObject({
            ok: false,
            code: "edit_refused",
        });

        // Counts 14–16 = m4 c2 .. m4 c4: removing hides page 2's set under keyframe (11–14)
        const hiddenRefused = await callAgentTool("delete_counts", {
            show: show.id,
            range: {
                start: { measure: 4, count: 2 },
                end: { measure: 4, count: 4 },
            },
            drill: "adjust",
        });
        expect(hiddenRefused).toMatchObject({
            ok: false,
            code: "edit_refused",
            current: {
                hidden_sets: 1,
                can_end_early: true,
                max_safe_counts: 2,
            },
        });
        // Marcher ids encoded with m_ prefix
        expect(
            ((hiddenRefused as { ids?: string[] }).ids ?? []).every((id) =>
                /^m_\d+$/.test(id),
            ),
        ).toBe(true);
        expect(await musicSnapshot(db)).toBe(before);

        // With end_hidden_moves_early: true, matches TempoBand's "End the keyframe a count earlier, then remove"
        const endEarly = await run(db, deleteCountsCommand, {
            range: {
                start: { measure: 4, count: 2 },
                end: { measure: 4, count: 4 },
            },
            drill: "adjust",
            end_hidden_moves_early: true,
        });
        expect(endEarly.result).toMatchObject({
            ok: true,
            summary:
                "Removed 3 counts. Ended hidden inner moves one count earlier so the set under them still shows.",
        });
        const byEndEarly = await musicSnapshot(db);
        await expectUndoRedoUndo(db, before, byEndEarly, group);

        // Parity with person's BlockedAsk fix button
        const tempo = await readTempo(db);
        const hidden = await readHiddenSetsIn(db, 14, 17);
        const blockedPlan = planRemoveCounts({
            data: tempo.data,
            from: 14,
            to: 17,
            moves: await readMovesIn(db),
            hidden,
        });
        await deleteCounts(deleteArgsFor(blockedPlan, "adjust", true)!);
        expect(await musicSnapshot(db)).toBe(byEndEarly);
        await performUndo(db);

        // Lost rehearsal mark warning: put marks on m1 and m2, then remove m1 -> m1's mark is lost
        await run(db, editMeasureCommand, { measure: 1, rehearsal_mark: "A" });
        await run(db, editMeasureCommand, { measure: 2, rehearsal_mark: "B" });
        const removedMarked = await run(db, deleteCountsCommand, {
            measures: { first_measure: 1 },
            drill: "adjust",
        });
        expect(removedMarked.result).toMatchObject({
            ok: true,
            warnings: [{ code: "rehearsal_marks_removed" }],
        });
    });
});

describeDbTests("T3 & T5: edit_measure", (it) => {
    beforeEach(() => resetHistorySteps());

    it("adds, renames, moves and clears rehearsal marks, renumbers measures, matches Edit music and round-trips with get_music", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = showOpened("Show");
        const before = await musicSnapshot(db);
        const group = await getCurrentUndoGroup(db);

        // Dry run writes nothing
        const dry = await run(
            db,
            editMeasureCommand,
            { measure: 3, rehearsal_mark: "A", number: 101 },
            true,
        );
        expect(dry.result).toMatchObject({
            ok: true,
            dryRun: true,
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(await musicSnapshot(db)).toBe(before);

        // Add rehearsal mark A on m3: parity with TempoBand setRehearsalMark
        const addMark = await run(db, editMeasureCommand, {
            measure: 3,
            rehearsal_mark: "A",
        });
        expect(isValidResult(addMark.result)).toBe(true);
        expect(addMark.result).toMatchObject({
            ok: true,
            summary: "Set the rehearsal mark on measure 3.",
        });
        const afterAdd = await musicSnapshot(db);
        await expectUndoRedoUndo(db, before, afterAdd, group);

        // Person's path
        const m3 = (await readTempo(db)).data.measures.find(
            (m) => m.number === 3,
        )!;
        await setRehearsalMark({ measure: m3, mark: "A" });
        expect(await musicSnapshot(db)).toBe(afterAdd);

        // No-op when setting the same mark adds no undo step
        const gNoop = await getCurrentUndoGroup(db);
        const noop = await run(db, editMeasureCommand, {
            measure: 3,
            rehearsal_mark: "A",
        });
        expect(noop.committed).toBe(false);
        expect(await getCurrentUndoGroup(db)).toBe(gNoop);

        // Duplicate mark warning when setting "A" on m5
        const dup = await run(db, editMeasureCommand, {
            measure: 5,
            rehearsal_mark: "A",
        });
        expect(dup.result).toMatchObject({
            ok: true,
            warnings: [{ code: "duplicate_rehearsal_mark" }],
        });
        await performUndo(db);

        // Move mark from m3 to m5: parity with moveRehearsalMark
        const beforeMove = await musicSnapshot(db);
        const moveGroup = await getCurrentUndoGroup(db);
        const moved = await run(db, editMeasureCommand, {
            measure: 3,
            move_mark_to: 5,
        });
        expect(moved.result).toMatchObject({
            ok: true,
            summary: "Moved the rehearsal mark from measure 3 to measure 5.",
        });
        const afterMove = await musicSnapshot(db);
        await expectUndoRedoUndo(db, beforeMove, afterMove, moveGroup);
        const tNow = await readTempo(db);
        await moveRehearsalMark({
            fromId: tNow.data.measures.find((m) => m.number === 3)!.id!,
            to: tNow.data.measures.find((m) => m.number === 5)!,
            mark: "A",
        });
        expect(await musicSnapshot(db)).toBe(afterMove);

        // Refuses moving from a measure without a mark
        const noMark = await run(db, editMeasureCommand, {
            measure: 3,
            move_mark_to: 6,
        });
        expect(noMark.result).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "measure",
        });

        // Renumber m5 to 101 and clear mark in one undo step, then read back via get_music
        const beforeRenumber = await musicSnapshot(db);
        const renumberGroup = await getCurrentUndoGroup(db);
        const renumbered = await callAgentTool("edit_measure", {
            show: show.id,
            measure: 5,
            rehearsal_mark: null,
            number: 101,
        });
        expect(renumbered).toMatchObject({ ok: true });
        expect(await getCurrentUndoGroup(db)).toBe(renumberGroup + 1);
        const music = (await callAgentTool("get_music", {})) as {
            measures: { number: number; rehearsal_mark?: string }[];
        };
        expect(music.measures[4]).toMatchObject({ number: 101 });
        expect(music.measures[4]).not.toHaveProperty("rehearsal_mark");
        expect(music.measures[5]).toMatchObject({ number: 102 });

        // Clear the manual number override back to automatic numbering (parity with setMeasureNumber(null))
        const cleared = await run(db, editMeasureCommand, {
            measure: 101,
            number: null,
        });
        expect(cleared.result).toMatchObject({
            ok: true,
            summary: "Cleared the manual number on measure 101.",
        });
        const afterClear = await musicSnapshot(db);
        await performUndo(db);
        const m101 = (await readTempo(db)).data.measures.find(
            (m) => m.number === 101,
        )!;
        await setMeasureNumber({ measure: m101, number: null });
        expect(await musicSnapshot(db)).toBe(afterClear);
        await performUndo(db);
        await performUndo(db);
        expect(await musicSnapshot(db)).toBe(beforeRenumber);
    });
});

describeDbTests("T4: set_held_counts", (it) => {
    beforeEach(() => resetHistorySteps());

    it("makes, times and removes fermatas in one undo step, matching Edit music and get_music", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = showOpened("Show");
        const before = await musicSnapshot(db);
        const group = await getCurrentUndoGroup(db);

        // Dry run writes nothing
        const dry = await run(
            db,
            setHeldCountsCommand,
            {
                counts: [{ measure: 4, count: 2 }],
                held: true,
                seconds: 2.5,
            },
            true,
        );
        expect(dry.result).toMatchObject({
            ok: true,
            dryRun: true,
            summary: "Would mark 1 count as held for 2.5 s.",
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(await musicSnapshot(db)).toBe(before);

        // Make hold + set seconds in one undo step
        const made = await callAgentTool("set_held_counts", {
            show: show.id,
            counts: [{ measure: 4, count: 2 }],
            held: true,
            seconds: 2.5,
        });
        expect(made).toMatchObject({
            ok: true,
            summary: "Marked 1 count as held for 2.5 s.",
        });
        const afterHold = await musicSnapshot(db);
        // Verify get_music reads the exact fermata back
        const music = (await callAgentTool("get_music", {})) as {
            fermatas: { measure: number; count: number; seconds: number }[];
        };
        expect(music.fermatas).toEqual([
            { measure: 4, count: 2, seconds: 2.5 },
        ]);

        // No-op when setting the same hold and seconds again
        const gNoop = await getCurrentUndoGroup(db);
        const noop = await run(db, setHeldCountsCommand, {
            counts: [{ measure: 4, count: 2 }],
            held: true,
            seconds: 2.5,
        });
        expect(noop.committed).toBe(false);
        expect(await getCurrentUndoGroup(db)).toBe(gNoop);

        await expectUndoRedoUndo(db, before, afterHold, group);

        // Parity with person's TempoBand path: toggleHold -> saveHolds, then editHold -> commit
        const t1 = await readTempo(db);
        const beat = t1.data.measures.find((m) => m.number === 4)!.start + 1;
        await writeMarks({ holds: planToggleHold(t1.data.holds, beat).holds });
        const t2 = await readTempo(db);
        const units = unitsOf(t2.data.measures, readMeters(t2.data.measures));
        await writeDurations({
            before: t2.data.durations,
            after: planEditHold(t2.data.durations, beat, 2.5).durations,
            changes: laneChangesOf(t2.data, units),
        });
        expect(await musicSnapshot(db)).toBe(afterHold);

        // Take the hold away
        const clearGroup = await getCurrentUndoGroup(db);
        const cleared = await run(db, setHeldCountsCommand, {
            counts: [{ measure: 4, count: 2 }],
            held: false,
        });
        expect(cleared.result).toMatchObject({
            ok: true,
            summary: "Removed the hold on 1 count.",
        });
        expect(await getCurrentUndoGroup(db)).toBe(clearGroup + 1);
        const musicAfter = (await callAgentTool("get_music", {})) as {
            fermatas: unknown[];
        };
        expect(musicAfter.fermatas).toEqual([]);

        // Refuses count outside measure length
        const badCount = await run(db, setHeldCountsCommand, {
            counts: [{ measure: 4, count: 9 }],
            held: true,
        });
        expect(badCount.result).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "counts.0.count",
        });
    });
});

describeDbTests("T7: set_audio_offset and shared boundaries", (it) => {
    beforeEach(() => resetHistorySteps());

    it("sets the music offset with undo, matches writeAudioOffset, round-trips with get_music, and enforces playing/Preview/Basic/revision boundaries", async ({
        db,
        marchersAndPages: _,
    }) => {
        const show = showOpened("Show");
        const before = await musicSnapshot(db);
        const group = await getCurrentUndoGroup(db);

        // Dry run writes nothing
        const dry = await run(
            db,
            setAudioOffsetCommand,
            { seconds: 1.5 },
            true,
        );
        expect(dry.result).toMatchObject({
            ok: true,
            dryRun: true,
            summary: "Would set the music offset to 1.5 s.",
        });
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(await musicSnapshot(db)).toBe(before);

        // Set offset via agent boundary
        const setRes = await callAgentTool("set_audio_offset", {
            show: show.id,
            seconds: -1.25,
        });
        expect(setRes).toMatchObject({
            ok: true,
            summary: "Set the music offset to -1.25 s.",
        });
        const afterSet = await musicSnapshot(db);
        expect(
            (await callAgentTool("get_music", {})) as Record<string, unknown>,
        ).toMatchObject({ audio_offset_seconds: -1.25 });

        // Setting the same offset again adds no undo step
        const gNoop = await getCurrentUndoGroup(db);
        const noop = await run(db, setAudioOffsetCommand, { seconds: -1.25 });
        expect(noop.committed).toBe(false);
        expect(await getCurrentUndoGroup(db)).toBe(gNoop);

        await expectUndoRedoUndo(db, before, afterSet, group);

        // Parity with person's TempoMusicOffset -> writeAudioOffset
        await writeAudioOffset(-1.25);
        expect(await musicSnapshot(db)).toBe(afterSet);
        await performUndo(db);

        // Stale expect_revision is refused
        const stale = await callAgentTool("set_audio_offset", {
            show: show.id,
            expect_revision: -1,
            seconds: 2,
        });
        expect(stale).toMatchObject({ ok: false, code: "stale_revision" });

        // Playing and Preview refuse every music write tool
        useIsPlayingStore.setState({ isPlaying: true });
        for (const [tool, args] of [
            [
                "insert_counts",
                { at: { measure: 2, count: 1 }, counts: 1, drill: "adjust" },
            ],
            [
                "delete_counts",
                { range: { start: { measure: 2, count: 1 } }, drill: "adjust" },
            ],
            ["edit_measure", { measure: 2, rehearsal_mark: "A" }],
            [
                "set_held_counts",
                { counts: [{ measure: 2, count: 1 }], held: true },
            ],
            ["set_audio_offset", { seconds: 1 }],
        ] as const) {
            expect(
                await callAgentTool(tool, { show: show.id, ...args }),
                `${tool} while playing`,
            ).toMatchObject({ ok: false, code: "playing" });
        }
        useIsPlayingStore.setState({ isPlaying: false });

        usePreviewModeStore.setState({ isPreview: true });
        expect(
            await callAgentTool("set_audio_offset", {
                show: show.id,
                seconds: 1,
            }),
        ).toMatchObject({ ok: false, code: "read_only_view" });
        usePreviewModeStore.setState({ isPreview: false });

        // Works in Basic mode too (Edit music is available in Basic and Expert)
        useEditorModeStore.setState({ mode: "basic" });
        expect(
            await callAgentTool("set_audio_offset", {
                show: show.id,
                seconds: 0.75,
            }),
        ).toMatchObject({
            ok: true,
            summary: "Set the music offset to 0.75 s.",
        });
        expect(
            await db
                .select({ offset: schema.tempo_settings.audio_offset_seconds })
                .from(schema.tempo_settings)
                .where(eq(schema.tempo_settings.id, 0))
                .get(),
        ).toEqual({ offset: 0.75 });
    });
});
