/* eslint-disable max-lines-per-function */
import { afterEach, expect } from "vitest";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { getCurrentUndoGroup, performUndo } from "@/db-functions/history";
import { readStepReport } from "@/db-functions/historyReport";
import { resetHistorySteps } from "@/db-functions/historySteps";
import { createItems } from "@/db-functions/items";
import { getMarcherRowsIncludingItems } from "@/db-functions/marcher";
import { readAllShapeRecipes } from "@/db-functions/shapeRecipes";
import { readOrderForms } from "@/db-functions/rememberedOrder";
import { dbMarcherToMarcher } from "@/global/classes/Marcher";
import { queryClient } from "@/global/queryClient";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { allAgentTools } from "@/agents/agentTools";
import { openShow, showClosed, showOpened } from "@/agents/openShow";
import { runAgentCall } from "@/agents/runAgentCall";
import { showRevision } from "@/agents/showRevision";
import { useBasicLocksStore } from "@/timeline/basicLocks";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { setShapeField } from "@/shapes/field/shapeField";
import {
    invalidatePlacedBoxes,
    placedBoxesRead,
    usePlacedBoxStore,
} from "@/shapes/placed/placedBoxStore";
import {
    findGroupDrawTarget,
    findPathTarget,
    findTrailTarget,
} from "@/pathways/pathTarget";
import {
    clearPath,
    finishDrawing,
    removePath,
    setDrawnPoints,
    showPath,
    startDrawing,
    usePathPenStore,
} from "@/pathways/pathPenStore";
import { openFollowTool } from "@/pathways/followTool";
import {
    clearOrder,
    keepOrderSweep,
    reverseOrder,
} from "@/pathways/marcherOrderCommands";
import {
    cancelOrderSweep,
    openOrderSweep,
    updateOrderSweep,
} from "@/pathways/marcherOrderStore";
import { placePerformersCommand } from "../arrange";
import { placeShapeCommand } from "../placeShape";
import { setPathCommand, removePathCommand } from "../paths";
import { setMarcherOrderCommand } from "../marcherOrder";
import { runCommand } from "../runCommand";
import type { CommandDefinition } from "../types";
import { isValidResult } from "../result";

/**
 * The path tools as agents call them (fork #1600, pathways), each against the person's own tool on
 * the same show: the person's write is made, read and undone, then the agent's, and both must make
 * one undo step with the same change report, the same rows and the same walk. The show is
 * `marchersAndPages`: Home and pages 1 to 6 of 8 counts each; page 1 is beats 1 to 9, page 2 is
 * beats 9 to 17.
 */

afterEach(() => {
    stopTimelineResolver();
    showClosed();
    clearPath();
    cancelOrderSweep();
    setShapeField(null);
    useBasicLocksStore.setState({ boxes: [], locked: new Map() });
    useTimelineSelectionStore.getState().reset();
    useEditorModeStore.setState({ mode: "expert" });
    useIsPlayingStore.setState({ isPlaying: false });
    usePlacedBoxStore.setState({ recipes: [], ends: new Map() });
});

const resolver = () => useTimelineResolverStore.getState().resolver!;
const positionAt = (id: number, beat: number) =>
    resolver().positionAt(id, beat);

const pageStarting = async (db: DbConnection, start: number) =>
    pageFlags((await readShowTiming(db)).pages).find(
        (f) => f.range?.start === start,
    )!.page.id;

const homeOf = async (db: DbConnection) =>
    pageFlags((await readShowTiming(db)).pages).find((f) => !f.range)!.page.id;

const field = () => queryClient.fetchQuery(fieldPropertiesQueryOptions());

/** A spot in steps from the center front, in field units */
async function pixels(x_steps: number, y_steps: number) {
    const f = await field();
    return {
        x: f.centerFrontPoint.xPixels + x_steps * f.pixelsPerStep,
        y: f.centerFrontPoint.yPixels - y_steps * f.pixelsPerStep,
    };
}

const agent = <P extends Record<string, unknown>>(
    db: DbConnection,
    command: CommandDefinition<P>,
    params: unknown,
    dryRun = false,
) => runCommand(command, params, { surface: "agent", db, dryRun });

/** Runs a tool through the agent boundary: typed ids in, typed ids out */
async function agentCalls(tool: string, args: Record<string, unknown>) {
    const show = openShow() ?? showOpened("Show");
    const tools = new Map(allAgentTools().map((t) => [t.listing.name, t]));
    return (
        await runAgentCall(
            {
                callId: "c1",
                tool,
                args: { show: show.id, ...args },
                client: "Test Agent",
            },
            tools,
            new AbortController().signal,
        )
    ).result as Record<string, unknown>;
}

const m = (ids: readonly number[]) => ids.map((id) => `m_${id}`);

/** Puts marchers on spots (in steps) at the end of a page */
async function place(
    db: DbConnection,
    page: number,
    positions: { performer: number; x_steps: number; y_steps: number }[],
) {
    const outcome = await agent(db, placePerformersCommand, {
        positions,
        when: { page },
    });
    expect(outcome.result.ok, JSON.stringify(outcome.result)).toBe(true);
    await timelineResolverSettled();
}

/** A route's geometry without its point ids, which are random */
const shapeOfRoute = (geometry: string) => {
    const g = JSON.parse(geometry) as {
        points: { id: string }[];
    } & Record<string, unknown>;
    return {
        ...g,
        points: g.points.map(({ id: _id, ...p }) => p),
    };
};

const round = (value: unknown) =>
    JSON.parse(JSON.stringify(value), (_key, v: unknown) =>
        typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v,
    ) as unknown;

/**
 * What the paths of the show are, without row ids: every lane by its move's beats and slot with
 * its route's geometry, every follow move's style and trail, the shapes and the line orders
 * saved, and where `ids` walk over pages 1 to 3 every quarter count
 */
async function pathState(db: DbConnection, ids: readonly number[]) {
    await timelineResolverSettled();
    const T = schema.timeline_transitions;
    const transitions = new Map(
        (await db.select().from(T).all()).map((t) => [t.id, t]),
    );
    const routes = new Map(
        (await db.select().from(schema.timeline_routes).all()).map((r) => [
            r.id,
            r,
        ]),
    );
    const beats = (id: number) => {
        const t = transitions.get(id)!;
        return `${t.start_beat}-${t.end_beat}`;
    };
    const lanes = (await db.select().from(schema.timeline_lanes).all())
        .map((l) => ({
            move: beats(l.transition_id),
            slot: l.slot_index,
            offset: [l.offset_x, l.offset_y],
            adjust: l.adjust,
            route: shapeOfRoute(routes.get(l.route_id)!.geometry),
        }))
        .sort((a, b) =>
            `${a.move}:${a.slot}`.localeCompare(`${b.move}:${b.slot}`),
        );
    const follows = [...transitions.values()]
        .filter((t) => t.path_style !== "direct" || t.route_id !== null)
        .map((t) => ({
            move: beats(t.id),
            style: t.path_style,
            params: t.path_params,
            order: t.order_mode,
            trail:
                t.route_id === null
                    ? null
                    : shapeOfRoute(routes.get(t.route_id)!.geometry),
        }))
        .sort((a, b) => a.move.localeCompare(b.move));
    const recipes = (await readAllShapeRecipes(db))
        .map(({ id: _id, timelineId: _t, members, ...recipe }) => ({
            ...recipe,
            members: [...members].sort((a, b) => a.marcherId - b.marcherId),
        }))
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const orders = (await readOrderForms(db, ids)).map((f) =>
        JSON.stringify(f),
    );
    const walk = ids.map((id) =>
        Array.from({ length: 4 * 24 + 1 }, (_, i) => positionAt(id, 1 + i / 4)),
    );
    return round({
        lanes,
        follows,
        recipes,
        orders,
        routes: routes.size,
        walk,
    });
}

/**
 * Runs the person's edit, then undoes it and runs the agent's: both make one undo step with the
 * same change report and leave the same paths
 */
async function expectSameEdit(
    db: DbConnection,
    ids: readonly number[],
    person: () => Promise<unknown>,
    byAgent: () => Promise<Record<string, unknown>>,
) {
    const group = await getCurrentUndoGroup(db);
    await person();
    await timelineResolverSettled();
    expect(await getCurrentUndoGroup(db)).toBe(group + 1);
    const personReport = await readStepReport(db, "undo", group + 1);
    const personState = await pathState(db, ids);
    await performUndo(db);
    await timelineResolverSettled();
    clearPath();
    const before = await getCurrentUndoGroup(db);
    const result = await byAgent();
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(await getCurrentUndoGroup(db)).toBe(before + 1);
    expect(await readStepReport(db, "undo", before + 1)).toEqual(personReport);
    expect(await pathState(db, ids)).toEqual(personState);
    return result;
}

/** The marchers' and props' drill numbers, as the pen names them */
async function drills(db: DbConnection) {
    return new Map(
        (await getMarcherRowsIncludingItems({ db })).map((r) => [
            r.id,
            `${r.drill_prefix}${r.drill_order}`,
        ]),
    );
}

/** The person's field, which the Follow tool reads its step from */
async function registerField(db: DbConnection) {
    const f = await field();
    const marchers = (await getMarcherRowsIncludingItems({ db })).map(
        dbMarcherToMarcher,
    );
    setShapeField({
        fieldProperties: () => f,
        zoom: () => 1,
        marchers: () => marchers,
        drawn: () => new Map(),
    });
}

/** The person's playhead on page 2's set, the start flag at its start */
function personOnPage2(
    pageBoxes: { start: number; end: number; name: string }[] = [],
) {
    useTimelineSelectionStore.setState({
        selection: { kind: "range", start: 9, end: 17 },
        playheadBeat: 17,
        startBeat: 9,
        pageBoxes,
    });
}

const POINTS = [
    { x_steps: -4, y_steps: 30 },
    { x_steps: 2, y_steps: 36, smooth: true },
    { x_steps: 8, y_steps: 30 },
];

/** The same points as the pen draws them */
const penPoints = async (points: typeof POINTS) =>
    Promise.all(
        points.map(async (p) => ({
            at: await pixels(p.x_steps, p.y_steps),
            ...(p.smooth ? { tension: 1 } : {}),
        })),
    );

describeDbTests("path tools for agents", (it) => {
    it("set_path gives one marcher the path the Path pen draws, as one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        resetHistorySteps();
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        await place(db, page2, [{ performer: 1, x_steps: 10, y_steps: 30 }]);
        const drawn = await penPoints(POINTS);
        const names = await drills(db);

        const result = await expectSameEdit(
            db,
            [1],
            async () => {
                personOnPage2();
                const target = await findPathTarget(db, resolver(), 1, 17);
                startDrawing(target!, names.get(1)!);
                setDrawnPoints(drawn);
                await finishDrawing();
            },
            () =>
                agentCalls("set_path", {
                    performers: ["m_1"],
                    when: { page: `pg_${page2}` },
                    points: POINTS,
                }),
        );
        expect(result).toMatchObject({
            ok: true,
            summary: "Gave 1 marcher a path.",
            changed: { marchers: ["m_1"] },
            target: { page: `pg_${page2}` },
        });
        // It walks through the points it was given, and ends where it did
        expect(positionAt(1, 17)).toEqual(
            Object.values(await pixels(10, 30)) as [number, number],
        );

        // Drawn again the same: nothing changes, and no step is added
        const group = await getCurrentUndoGroup(db);
        expect(
            await agentCalls("set_path", {
                performers: ["m_1"],
                when: { page: `pg_${page2}` },
                points: POINTS,
            }),
        ).toMatchObject({ ok: true, changed: { marchers: [] } });
        expect(await getCurrentUndoGroup(db)).toBe(group);

        // Undo takes the path off again
        await performUndo(db);
        await timelineResolverSettled();
        expect(await db.select().from(schema.timeline_lanes).all()).toEqual([]);
    });

    it("set_path gives several marchers one group path, copies unless they are a placed shape, as the pen does", async ({
        db,
        marchersAndPages: _,
    }) => {
        resetHistorySteps();
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const ids = [1, 2, 3];
        await place(
            db,
            page2,
            ids.map((performer, i) => ({
                performer,
                x_steps: 10 + 2 * i,
                y_steps: 30,
            })),
        );
        const drawn = await penPoints(POINTS);

        // Not a placed shape: each is left on its own copy
        await expectSameEdit(
            db,
            ids,
            async () => {
                personOnPage2();
                const target = await findGroupDrawTarget(
                    db,
                    resolver(),
                    ids,
                    new Map(),
                    17,
                );
                if ("kind" in target) throw new Error(target.kind);
                startDrawing(target, "3");
                setDrawnPoints(drawn);
                await finishDrawing();
            },
            () =>
                agentCalls("set_path", {
                    performers: m(ids),
                    when: { page: `pg_${page2}` },
                    points: POINTS,
                }),
        );
        expect(
            new Set(
                (await db.select().from(schema.timeline_lanes).all()).map(
                    (l) => l.route_id,
                ),
            ).size,
        ).toBe(3);
        await performUndo(db);
        await timelineResolverSettled();

        // A placed circle: one live group path. The person's field knows the shape; the agent's
        // command reads it from the show
        const circle = await agent(db, placeShapeCommand, {
            performers: ids,
            when: { page: page2 },
            shape: {
                kind: "circle",
                center: { x_steps: 10, y_steps: 30 },
                radius_steps: 4,
            },
        });
        expect(circle.result.ok, JSON.stringify(circle.result)).toBe(true);
        await timelineResolverSettled();
        const result = await expectSameEdit(
            db,
            ids,
            async () => {
                personOnPage2();
                invalidatePlacedBoxes();
                await placedBoxesRead();
                const target = await findGroupDrawTarget(
                    db,
                    resolver(),
                    ids,
                    new Map(),
                    17,
                );
                if ("kind" in target) throw new Error(target.kind);
                startDrawing(target, "3");
                setDrawnPoints(drawn);
                await finishDrawing();
            },
            async () => {
                usePlacedBoxStore.setState({ recipes: [], ends: new Map() });
                return agentCalls("set_path", {
                    performers: m(ids),
                    when: { page: `pg_${page2}` },
                    points: POINTS,
                });
            },
        );
        expect(result).toMatchObject({
            summary: "Gave 3 marchers a group path.",
            changed: { marchers: m(ids) },
        });
        expect(
            new Set(
                (await db.select().from(schema.timeline_lanes).all()).map(
                    (l) => l.route_id,
                ),
            ).size,
        ).toBe(1);
    });

    it("remove_path takes an own path and a group path off as Remove path does, naming who else lost it", async ({
        db,
        marchersAndPages: _,
    }) => {
        resetHistorySteps();
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const ids = [1, 2, 3];
        await place(
            db,
            page2,
            ids.map((performer, i) => ({
                performer,
                x_steps: 10 + 2 * i,
                y_steps: 30,
            })),
        );
        const names = await drills(db);
        // Marcher 1 walks a path of its own
        expect(
            (
                await agent(db, setPathCommand, {
                    performers: [1],
                    when: { page: page2 },
                    points: POINTS,
                })
            ).result.ok,
        ).toBe(true);
        await timelineResolverSettled();
        const result = await expectSameEdit(
            db,
            [1],
            async () => {
                const target = await findPathTarget(db, resolver(), 1, 17);
                showPath(target!, names.get(1)!);
                await removePath();
            },
            () =>
                agentCalls("remove_path", {
                    performers: ["m_1"],
                    when: { page: `pg_${page2}` },
                }),
        );
        expect(result).toMatchObject({
            summary: "Removed the path of 1 marcher.",
            changed: { marchers: ["m_1"] },
        });
        expect(result.warnings).toBeUndefined();
        // Nothing left to remove: no step
        const group = await getCurrentUndoGroup(db);
        expect(
            await agentCalls("remove_path", {
                performers: ["m_1"],
                when: { page: `pg_${page2}` },
            }),
        ).toMatchObject({ ok: true, changed: { marchers: [] } });
        expect(await getCurrentUndoGroup(db)).toBe(group);

        // A live group path (a placed circle) goes for everyone on it
        await agent(db, placeShapeCommand, {
            performers: ids,
            when: { page: page2 },
            shape: {
                kind: "circle",
                center: { x_steps: 10, y_steps: 30 },
                radius_steps: 4,
            },
        });
        await timelineResolverSettled();
        expect(
            (
                await agent(db, setPathCommand, {
                    performers: ids,
                    when: { page: page2 },
                    points: POINTS,
                })
            ).result.ok,
        ).toBe(true);
        await timelineResolverSettled();
        const groupResult = await expectSameEdit(
            db,
            ids,
            async () => {
                personOnPage2();
                invalidatePlacedBoxes();
                await placedBoxesRead();
                const target = await findGroupDrawTarget(
                    db,
                    resolver(),
                    ids,
                    names,
                    17,
                );
                if ("kind" in target) throw new Error(target.kind);
                showPath(target, "3");
                await removePath();
            },
            () =>
                agentCalls("remove_path", {
                    performers: ["m_2"],
                    when: { page: `pg_${page2}` },
                }),
        );
        expect(groupResult).toMatchObject({
            changed: { marchers: m(ids) },
            warnings: [{ code: "others_on_path", ids: ["m_1", "m_3"] }],
        });
    });

    it("set_follow walks a line along a trail as the Follow tool does, and remove_path takes the trail off", async ({
        db,
        marchersAndPages: _,
    }) => {
        resetHistorySteps();
        await startTimelineResolver(db);
        await registerField(db);
        const page1 = await pageStarting(db, 1);
        const page2 = await pageStarting(db, 9);
        const ids = [1, 2, 3, 4];
        // A line two steps apart, marcher 4 at its right end, where page 2 starts
        await place(
            db,
            page1,
            ids.map((performer, i) => ({
                performer,
                x_steps: 2 * i,
                y_steps: 20,
            })),
        );
        const TRAIL = [
            { x_steps: 14, y_steps: 20 },
            { x_steps: 14, y_steps: 32 },
        ];
        const drawn = await penPoints(TRAIL);

        const result = await expectSameEdit(
            db,
            ids,
            async () => {
                personOnPage2();
                const refused = await openFollowTool(
                    resolver(),
                    ids,
                    await drills(db),
                    17,
                );
                expect(refused).toBeNull();
                const session = usePathPenStore.getState().session!;
                // The person presses marcher 4's end and drags the trail out of it
                usePathPenStore.setState({
                    session: {
                        ...session,
                        follow: { ...session.follow!, grabbed: 4 },
                        points: drawn,
                    },
                });
                await finishDrawing();
            },
            () =>
                agentCalls("set_follow", {
                    performers: m(ids),
                    when: { page: `pg_${page2}` },
                    trail: TRAIL,
                    leader: "m_4",
                }),
        );
        expect(result).toMatchObject({
            summary: "4 marchers follow the leader.",
            changed: { marchers: m(ids) },
        });
        expect(
            (result.changed as Record<string, string[]>).shapes,
        ).toHaveLength(1);
        // The leader ends where the trail does
        expect(positionAt(4, 17)).toEqual(
            Object.values(await pixels(14, 32)) as [number, number],
        );

        // The line again: refused, nothing written
        const group = await getCurrentUndoGroup(db);
        expect(
            await agentCalls("set_follow", {
                performers: m(ids),
                when: { page: `pg_${page2}` },
                trail: TRAIL,
            }),
        ).toMatchObject({ ok: false, code: "edit_refused" });
        expect(await getCurrentUndoGroup(db)).toBe(group);

        // Remove trail: everyone walks straight to the same end spots
        const names = await drills(db);
        const removed = await expectSameEdit(
            db,
            ids,
            async () => {
                const target = await findTrailTarget(
                    db,
                    resolver(),
                    ids,
                    names,
                    17,
                );
                showPath(target!, "4");
                await removePath();
            },
            () =>
                agentCalls("remove_path", {
                    performers: ["m_1"],
                    when: { page: `pg_${page2}` },
                }),
        );
        expect(removed).toMatchObject({
            changed: { marchers: m(ids) },
            warnings: [{ code: "others_on_path", ids: ["m_2", "m_3", "m_4"] }],
        });
    });

    it("set_follow with no leader named leads from the end the tool offers, and spaces evenly", async ({
        db,
        marchersAndPages: _,
    }) => {
        resetHistorySteps();
        await startTimelineResolver(db);
        await registerField(db);
        const page1 = await pageStarting(db, 1);
        const page2 = await pageStarting(db, 9);
        const ids = [1, 2, 3, 4];
        await place(
            db,
            page1,
            ids.map((performer, i) => ({
                performer,
                x_steps: 2 * i,
                y_steps: 20,
            })),
        );
        const TRAIL = [{ x_steps: 20, y_steps: 20 }];
        const drawn = await penPoints(TRAIL);
        await expectSameEdit(
            db,
            ids,
            async () => {
                personOnPage2();
                expect(
                    await openFollowTool(resolver(), ids, await drills(db), 17),
                ).toBeNull();
                const session = usePathPenStore.getState().session!;
                // The tool offers the last of the line as its leader
                const offered = session.target.trail!.leaderId;
                usePathPenStore.setState({
                    session: {
                        ...session,
                        follow: {
                            ...session.follow!,
                            grabbed: offered,
                            spacing: { kind: "even", steps: 3 },
                        },
                        points: drawn,
                    },
                });
                await finishDrawing();
            },
            () =>
                agentCalls("set_follow", {
                    performers: m(ids),
                    when: { page: `pg_${page2}` },
                    trail: TRAIL,
                    spacing_steps: 3,
                }),
        );
        // Even spacing too wide for the trail: refused, saying the limit
        await performUndo(db);
        await timelineResolverSettled();
        expect(
            await agentCalls("set_follow", {
                performers: m(ids),
                when: { page: `pg_${page2}` },
                trail: [{ x_steps: 8, y_steps: 20 }],
                spacing_steps: 50,
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "spacing_steps",
        });
        // A leader in the middle of the line, or not in it
        expect(
            await agentCalls("set_follow", {
                performers: m(ids),
                when: { page: `pg_${page2}` },
                trail: TRAIL,
                leader: "m_2",
            }),
        ).toMatchObject({ ok: false, code: "edit_refused" });
        expect(
            await agentCalls("set_follow", {
                performers: m(ids),
                when: { page: `pg_${page2}` },
                trail: TRAIL,
                leader: "m_9",
            }),
        ).toMatchObject({
            ok: false,
            code: "invalid_params",
            param: "leader",
            ids: ["m_9"],
        });
        // Home has no counts to walk
        expect(
            await agentCalls("set_follow", {
                performers: m(ids),
                when: { page: `pg_${await homeOf(db)}` },
                trail: TRAIL,
            }),
        ).toMatchObject({ ok: false, code: "edit_refused", param: "when" });
    });

    it("set_marcher_order sets, reverses and clears a line's order as the person's order actions do", async ({
        db,
        marchersAndPages: _,
    }) => {
        resetHistorySteps();
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        const ids = [1, 2, 3, 4];
        await place(
            db,
            page2,
            ids.map((performer, i) => ({
                performer,
                x_steps: 2 * i,
                y_steps: 20,
            })),
        );
        const at = new Map(
            ids.map((id) => {
                const [x, y] = positionAt(id, 17);
                return [id, { x, y }];
            }),
        );

        // Set order: the person sweeps 3, 1, 4, 2
        const set = await expectSameEdit(
            db,
            ids,
            async () => {
                openOrderSweep({
                    ids,
                    at,
                    beat: 17,
                    before: null,
                    beforeGuessed: true,
                });
                updateOrderSweep({ picked: [3, 1, 4, 2] });
                await keepOrderSweep(null);
            },
            () =>
                agentCalls("set_marcher_order", {
                    action: "set",
                    performers: m([3, 1, 4, 2]),
                    when: { page: `pg_${page2}` },
                }),
        );
        expect(set).toMatchObject({
            summary: "Set the line's order.",
            changed: { marchers: m([3, 1, 4, 2]) },
        });
        // The same order again: nothing changes
        const group = await getCurrentUndoGroup(db);
        expect(
            await agentCalls("set_marcher_order", {
                action: "set",
                performers: m([3, 1, 4, 2]),
                when: { page: `pg_${page2}` },
            }),
        ).toMatchObject({ ok: true, changed: { marchers: [] } });
        expect(await getCurrentUndoGroup(db)).toBe(group);

        // Reverse: the tail leads
        const reversed = await expectSameEdit(
            db,
            ids,
            () => reverseOrder(ids, 17, at, null),
            () =>
                agentCalls("set_marcher_order", {
                    action: "reverse",
                    performers: m(ids),
                    when: { page: `pg_${page2}` },
                }),
        );
        expect(reversed).toMatchObject({
            changed: { marchers: m([2, 4, 1, 3]) },
        });

        // Clear: guessed again from where they stand
        await expectSameEdit(
            db,
            ids,
            () => clearOrder(ids, 17, null),
            () =>
                agentCalls("set_marcher_order", {
                    action: "clear",
                    performers: m(ids),
                    when: { page: `pg_${page2}` },
                }),
        );
        // Nothing left to clear: no step
        const cleared = await getCurrentUndoGroup(db);
        expect(
            await agentCalls("set_marcher_order", {
                action: "clear",
                performers: m(ids),
                when: { page: `pg_${page2}` },
            }),
        ).toMatchObject({ ok: true, changed: { marchers: [] } });
        expect(await getCurrentUndoGroup(db)).toBe(cleared);

        // Reverse with no order set: the guessed one, turned round
        await expectSameEdit(
            db,
            ids,
            () => reverseOrder(ids, 17, at, null),
            () =>
                agentCalls("set_marcher_order", {
                    action: "reverse",
                    performers: m(ids),
                    when: { page: `pg_${page2}` },
                }),
        );
    });

    it("refuses while playing, while a move is isolated, and for unknown, locked or moveless performers, writing nothing", async ({
        db,
        marchersAndPages: _,
    }) => {
        resetHistorySteps();
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        await place(db, page2, [{ performer: 1, x_steps: 10, y_steps: 30 }]);
        const when = { page: `pg_${page2}` };
        const calls: [string, Record<string, unknown>][] = [
            ["set_path", { performers: ["m_1"], when, points: POINTS }],
            ["remove_path", { performers: ["m_1"], when }],
            ["set_follow", { performers: ["m_1", "m_2"], when, trail: POINTS }],
            [
                "set_marcher_order",
                { action: "set", performers: ["m_1", "m_2"], when },
            ],
        ];

        useIsPlayingStore.setState({ isPlaying: true });
        for (const [tool, args] of calls)
            expect(await agentCalls(tool, args)).toMatchObject({
                ok: false,
                code: "playing",
            });
        useIsPlayingStore.setState({ isPlaying: false });

        useTimelineSelectionStore.setState({
            isolation: {
                timelineId: 1,
                start: 9,
                end: 17,
                restore: { startBeat: 0, playheadBeat: 0 },
            },
        });
        for (const [tool, args] of calls)
            expect(await agentCalls(tool, args)).toMatchObject({
                ok: false,
                code: "edit_refused",
                param: "when",
            });
        useTimelineSelectionStore.getState().reset();

        for (const [tool, args] of calls)
            expect(
                await agentCalls(tool, {
                    ...args,
                    performers: ["m_1", "m_999"],
                }),
            ).toMatchObject({
                ok: false,
                code: "not_found",
                param: "performers",
                ids: ["m_999"],
            });

        // Equipment stays where it was set down until it is unlocked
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
        for (const [tool, args] of calls)
            expect(
                await agentCalls(tool, {
                    ...args,
                    performers: ["m_1", `m_${item!.marcher_id}`],
                }),
            ).toMatchObject({
                ok: false,
                code: "locked",
                ids: [`m_${item!.marcher_id}`],
            });

        // Home: nobody has a move arriving there to draw a path on
        expect(
            await agentCalls("set_path", {
                performers: ["m_1"],
                when: { page: `pg_${await homeOf(db)}` },
                points: POINTS,
            }),
        ).toMatchObject({
            ok: false,
            code: "edit_refused",
            param: "performers",
            ids: ["m_1"],
        });
        expect(await getCurrentUndoGroup(db)).toBe(afterItem);
    });

    it("dry runs write nothing, and a show changed after the call arrived is refused", async ({
        db,
        marchersAndPages: _,
    }) => {
        resetHistorySteps();
        await startTimelineResolver(db);
        const page2 = await pageStarting(db, 9);
        await place(db, page2, [{ performer: 1, x_steps: 10, y_steps: 30 }]);
        const group = await getCurrentUndoGroup(db);
        const params = {
            performers: [1],
            when: { page: page2 },
            points: POINTS,
        };
        const dry = await agent(db, setPathCommand, params, true);
        expect(dry.result).toMatchObject({
            ok: true,
            dryRun: true,
            changed: { marchers: [1] },
        });
        expect(isValidResult(dry.result)).toBe(true);
        expect(
            (
                await agent(
                    db,
                    removePathCommand,
                    { performers: [1], when: { page: page2 } },
                    true,
                )
            ).result,
        ).toMatchObject({ ok: true, changed: { marchers: [] } });
        expect(
            (
                await agent(
                    db,
                    setMarcherOrderCommand,
                    {
                        action: "set",
                        performers: [1, 2],
                        when: { page: page2 },
                    },
                    true,
                )
            ).result,
        ).toMatchObject({ ok: true, dryRun: true });
        expect(await getCurrentUndoGroup(db)).toBe(group);

        for (const [command, p] of [
            [setPathCommand, params],
            [
                setMarcherOrderCommand,
                { action: "set", performers: [1, 2], when: { page: page2 } },
            ],
        ] as const) {
            const stale = await command.run(p as never, {
                db,
                surface: "agent",
                dryRun: false,
                committed: () => false,
                revisionAtStart: showRevision() - 1,
            });
            expect(stale).toMatchObject({ ok: false, code: "stale_revision" });
        }
        expect(await getCurrentUndoGroup(db)).toBe(group);
    });
});
