/* eslint-disable max-lines-per-function */
import { afterEach, expect } from "vitest";
import { describeDbTests, type DbConnection } from "@/test/base";
import { getCurrentUndoGroup } from "@/db-functions/history";
import { queryClient } from "@/global/queryClient";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { setHoldCommand } from "@/commands/holds";
import { placeShapeCommand } from "@/commands/placeShape";
import { runCommand } from "@/commands/runCommand";
import { readTempo, setTempoCommand } from "@/commands/setTempo";
import { setTimeSignatureCommand } from "@/commands/setTimeSignature";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { setRehearsalMark, writeMarks } from "@/tempo/tempoWrites";
import { readShowTiming } from "@/timeline/showTiming";
import { timelineStepSize } from "@/timeline/timelinePaths";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { allAgentTools } from "../agentTools";
import { openShow, showClosed, showOpened } from "../openShow";
import { runAgentCall } from "../runAgentCall";

/**
 * `get_music` and `get_motion` as agents call them. The show is `marchersAndPages`: Home and
 * pages of 8 counts; the second page's box is beats 9 to 17, the third's 17 to 25.
 */

afterEach(() => {
    stopTimelineResolver();
    showClosed();
    useTimelineSelectionStore.getState().reset();
    useEditorModeStore.setState({ mode: "expert" });
});

type Result = Record<string, unknown> & { ok: boolean };

/** A read tool's call, as an agent makes it (reads take no `show`) */
async function callAgent(tool: string, args: Record<string, unknown>) {
    if (!openShow()) showOpened("Show");
    const tools = new Map(allAgentTools().map((t) => [t.listing.name, t]));
    return (
        await runAgentCall(
            {
                callId: "c1",
                tool,
                args,
                client: "Test Agent",
            },
            tools,
            new AbortController().signal,
        )
    ).result as Result;
}

const edit = async (
    db: DbConnection,
    command: Parameters<typeof runCommand>[0],
    params: unknown,
) => {
    const { result } = await runCommand(command, params, {
        surface: "agent",
        db,
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    await timelineResolverSettled();
};

const flagsOf = async (db: DbConnection) =>
    pageFlags((await readShowTiming(db)).pages);

const pageStarting = async (db: DbConnection, start: number) =>
    (await flagsOf(db)).find((f) => f.range?.start === start)!.page.id;

describeDbTests("get_music", (it) => {
    it("reads measures, time signatures, tempos, rehearsal marks and fermatas as Edit music shows them", async ({
        db,
        marchersAndPages: _,
    }) => {
        const page2 = await pageStarting(db, 9);
        await edit(db, setTimeSignatureCommand, {
            measure: 3,
            time_signature: "7/8",
            grouping: "3+2+2",
            only_this_measure: true,
        });
        await edit(db, setTempoCommand, {
            range: { first_measure: 5, last_measure: 6 },
            bpm: 144,
        });
        const { data } = await readTempo(db);
        const m4 = data.measures.find((m) => m.number === 4)!;
        await setRehearsalMark({ measure: m4, mark: "B" });
        const fermata = m4.start + 1;
        await writeMarks({ holds: new Set([fermata]) });
        const group = await getCurrentUndoGroup(db);

        const music = await callAgent("get_music", {});
        expect(music.ok, JSON.stringify(music)).toBe(true);
        // Reading opens no step
        expect(await getCurrentUndoGroup(db)).toBe(group);
        const measures = music.measures as Record<string, unknown>[];
        expect(measures.map((m) => m.number)).toEqual(
            measures.map((_, i) => i + 1),
        );
        expect(measures[0]).toMatchObject({
            number: 1,
            counts: 4,
            time_signature: "4/4",
            page_count: 1,
        });
        expect(measures[1]).not.toHaveProperty("time_signature");
        // Set for that measure only: 7/8 counted 3+2+2, then 4/4 again
        expect(measures[2]).toMatchObject({
            time_signature: "7/8",
            grouping: "3+2+2",
            counts: 3,
        });
        expect(measures[3]).toMatchObject({
            time_signature: "4/4",
            rehearsal_mark: "B",
        });
        expect(measures[3]).not.toHaveProperty("grouping");
        const tempos = music.tempos as Record<string, unknown>[];
        expect(tempos).toContainEqual({
            start: { measure: 5, count: 1 },
            end: { measure: 6, count: 4 },
            bpm: 144,
            shape: "steady",
        });
        expect(music.fermatas).toEqual([
            {
                measure: 4,
                count: 2,
                seconds:
                    Math.round(
                        (await readTempo(db)).data.durations[fermata]! * 100,
                    ) / 100,
            },
        ]);

        // Only the second page: its measures, and the tempo over them
        const some = await callAgent("get_music", {
            when: { page: `pg_${page2}` },
        });
        const own = (some.measures as { page_id: string }[]).map(
            (m) => m.page_id,
        );
        expect(own.length).toBeGreaterThan(0);
        expect(own.length).toBeLessThan(measures.length);
        expect(own.every((id) => id === `pg_${page2}`)).toBe(true);
        // Measure 4 starts on that page now that measure 3 is shorter
        expect(some.fermatas).toEqual(music.fermatas);
        const later = await callAgent("get_music", {
            when: { page: `pg_${await pageStarting(db, 33)}` },
        });
        expect(later.fermatas).toEqual([]);
        expect(later.tempos).toEqual([
            expect.objectContaining({ shape: "steady" }),
        ]);
    });
});

describeDbTests("get_motion", (it) => {
    it("reads positions at any count with each marcher's state, move, hold, shape and step size", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const flags = await flagsOf(db);
        const home = flags[0]!.page.id;
        const page2 = await pageStarting(db, 9);
        const page3 = await pageStarting(db, 17);
        await edit(db, setHoldCommand, {
            performers: [1],
            when: { page: page2 },
            style: "mark_time",
        });
        await edit(db, placeShapeCommand, {
            performers: [3, 4, 5, 6],
            when: { page: page3 },
            shape: {
                kind: "circle",
                center: { x_steps: 0, y_steps: 40 },
                radius_steps: 6,
            },
        });
        const group = await getCurrentUndoGroup(db);
        const resolver = useTimelineResolverStore.getState().resolver!;
        const field = await queryClient.fetchQuery(
            fieldPropertiesQueryOptions(),
        );
        const byId = (result: Result) =>
            new Map(
                (result.performers as Record<string, unknown>[]).map((p) => [
                    p.id,
                    p,
                ]),
            );

        // Count 4 of the second page: beat 13, partway through its move
        const mid = await callAgent("get_motion", {
            at: { page: `pg_${page2}`, count: 4 },
        });
        expect(mid.ok, JSON.stringify(mid)).toBe(true);
        expect(await getCurrentUndoGroup(db)).toBe(group);
        expect(mid.at).toMatchObject({ beat: 13, page_id: `pg_${page2}` });
        const at13 = byId(mid);
        expect(at13.size).toBe(resolver.marcherIds().length);
        const [x, y] = resolver.positionAt(2, 13);
        expect(at13.get("m_2")).toMatchObject({
            x_steps:
                Math.round(
                    ((x - field.centerFrontPoint.xPixels) /
                        field.pixelsPerStep) *
                        100,
                ) / 100,
            y_steps:
                Math.round(
                    ((field.centerFrontPoint.yPixels - y) /
                        field.pixelsPerStep) *
                        100,
                ) / 100,
            state: "moving",
            move: { start_beat: 9, end_beat: 17, path: "straight" },
        });
        // The Inspector's step size for the page's move
        const { pages } = await readShowTiming(db);
        const index = pages.findIndex((p) => p.id === page2);
        const inspector = timelineStepSize({
            resolver,
            marcherId: 2,
            page: pages[index]!,
            previousPage: pages[index - 1],
            fieldProperties: field,
        })!.stepsPerFiveYards;
        expect(at13.get("m_2")!.step_size).toBe(
            Math.round(inspector * 10) / 10,
        );
        // Held through the page, with its style; no move, so no step size
        expect(at13.get("m_1")).toMatchObject({
            state: "held",
            hold: { start_beat: 9, end_beat: 17, style: "mark_time" },
        });
        expect(at13.get("m_1")).not.toHaveProperty("move");
        expect(at13.get("m_1")).not.toHaveProperty("step_size");

        // The third page's last count: where the circle's members land, in the shape
        const end3 = byId(
            await callAgent("get_motion", {
                at: { page: `pg_${page3}`, count: 8 },
                performers: ["m_3", "m_1"],
            }),
        );
        expect([...end3.keys()]).toEqual(["m_3", "m_1"]);
        expect(end3.get("m_3")).toMatchObject({ state: "defined" });
        expect(end3.get("m_3")!.shape).toMatch(/^sh_\d+$/);
        expect(end3.get("m_1")).not.toHaveProperty("shape");
        // The same spots get_page_positions reads at a page's end
        const positions = await callAgent("get_page_positions", {
            page: `pg_${page3}`,
        });
        const m3 = (positions.positions as { id: string }[]).find(
            (p) => p.id === "m_3",
        );
        expect(end3.get("m_3")).toMatchObject(m3!);

        // Home: everyone's starting spot, Defined
        const start = await callAgent("get_motion", {
            at: { page: `pg_${home}`, count: 0 },
            performers: ["m_2"],
        });
        expect(start.performers).toEqual([
            expect.objectContaining({ id: "m_2", state: "defined" }),
        ]);
        expect(
            (start.performers as Record<string, unknown>[])[0],
        ).not.toHaveProperty("step_size");

        // Unknown performers and counts outside the page are refused, naming them
        expect(
            await callAgent("get_motion", {
                at: { page: `pg_${page2}`, count: 4 },
                performers: ["m_999"],
            }),
        ).toMatchObject({
            ok: false,
            code: "not_found",
            param: "performers",
            ids: ["m_999"],
        });
        expect(
            await callAgent("get_motion", {
                at: { page: `pg_${page2}`, count: 9 },
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "at.count",
        });
    });
});
