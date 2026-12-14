/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, test, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { and, eq } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import {
    performRedo,
    performUndo,
    transactionWithHistory,
} from "@/db-functions/history";
import { setPositionsAtBeatInTransaction } from "@/db-functions/timelinePointMoves";
import { setMovePath } from "@/db-functions/timelineCommands";
import { readAllShapeRecipes } from "@/db-functions/shapeRecipes";
import { holdFromPreviousPage } from "@/db-functions/timelineHoldFromPrevious";
import { moveMarchersAndOfferFollowUp } from "@/timeline/timelineMoveThemToo";
import { readBasicRows } from "@/db-functions/basicRows";
import { splitTimelineAtBeat } from "@/db-functions/timelineSplitAtBeat";
import {
    onShapeTurnReport,
    shapeTurnsOutOfTrue,
    stopsWrittenAmong,
    type ShapeTurnReport,
} from "@/db-functions/shapeTurnUpkeep";
import {
    drawnLanesOfTransitions,
    dropRiderLanesInTransaction,
    riderRoutesOf,
    slotKey,
} from "@/db-functions/timelineLanes";
import {
    arcPoint,
    MAX_FRAME_TURN,
    TICKS_PER_BEAT,
    validateRouteGeometry,
    type RouteGeometry,
} from "@openmarch/core";
import { noteShapeMarksEdited } from "@/db-functions/shapeMarksEdited";
import {
    deleteMarchers,
    getMarcherRowsIncludingItems,
} from "@/db-functions/marcher";
import { dbMarcherToMarcher } from "@/global/classes/Marcher";
import { queryClient } from "@/global/queryClient";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { allAgentTools } from "@/agents/agentTools";
import { openShow, showClosed, showOpened } from "@/agents/openShow";
import { runAgentCall } from "@/agents/runAgentCall";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import {
    startTimelineResolver,
    stopTimelineResolver,
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { useEditorModeStore } from "@/stores/EditorModeStore";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import type { CanvasEditPlan } from "@/timeline/timelineCoordinateWrites";
import { exactToolEnv, readPlacedShapesAt } from "@/commands/shapeHelpers";
import { setShapeField } from "@/shapes/field/shapeField";
import { pivotPoint } from "@/shapes/frame/frame";
import { scrubTurn, turnShape } from "@/shapes/frame/gestures";
import { pivotOf, withPivot } from "@/shapes/frame/pivot";
import { drawnTurnOf, withDrawnTurn } from "@/shapes/frame/drawnTurn";
import { commitBox } from "@/shapes/placed/commitBox";
import { writeMatchPreviousPage } from "@/shapes/placed/matchPreviousPage";
import {
    invalidatePlacedBoxes,
    placedBoxesRead,
    usePlacedBoxStore,
} from "@/shapes/placed/placedBoxStore";

/**
 * Turning shapes (#355, bean council D1 and D5): a member that rides a turned move between two
 * marks of its shape walks its own lane in the turn, so the shape wheels as one. On the
 * `marchersAndPages` show page N's box is `[8N − 7, 8N + 1)`: a shape placed on page 2 has its mark
 * at count 17, one on page 3 at count 25.
 */

afterEach(() => {
    stopTimelineResolver();
    showClosed();
    setShapeField(null);
    useEditorModeStore.setState({ mode: "expert" });
    useTimelineSelectionStore.getState().reset();
    usePlacedBoxStore.setState({ recipes: [], ends: new Map() });
});

const IDS = [1, 2, 3, 4, 5, 6];
const performers = IDS.map((id) => `m_${id}`);

const positionAt = (marcherId: number, beat: number) =>
    useTimelineResolverStore.getState().resolver!.positionAt(marcherId, beat);

const pageAt = async (db: DbConnection, start: number) =>
    pageFlags((await readShowTiming(db)).pages).find(
        (f) => f.range?.start === start,
    )!.page.id;

async function callAgent(tool: string, args: Record<string, unknown>) {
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

/** The blend links, lanes and routes the show stores, by id */
async function blends(db: DbConnection) {
    const links = await db
        .select()
        .from(schema.timeline_route_sources)
        .where(eq(schema.timeline_route_sources.kind, "recipe"))
        .all();
    const lanes = await db.select().from(schema.timeline_lanes).all();
    const routes = await db.select().from(schema.timeline_routes).all();
    return { links, lanes, routes };
}

const centerOf = (points: readonly (readonly [number, number])[]) =>
    [
        points.reduce((s, p) => s + p[0], 0) / points.length,
        points.reduce((s, p) => s + p[1], 0) / points.length,
    ] as const;

/** A box placed on page 2 (count 17), its members cleared off page 3 so page 3 carries it */
async function boxOnPage2(db: DbConnection) {
    await startTimelineResolver(db);
    const page2 = await pageAt(db, 9);
    const page3 = await pageAt(db, 17);
    const placed = await callAgent("place_shape", {
        performers,
        when: { page: `pg_${page2}` },
        shape: {
            kind: "box",
            center: { x_steps: 0, y_steps: 30 },
            columns: 3,
        },
    });
    expect(placed).toMatchObject({ ok: true });
    const shape = (placed.changed as { shapes: string[] }).shapes[0]!;
    await callAgent("clear_positions", {
        performers,
        page: `pg_${page3}`,
    });
    await timelineResolverSettled();
    return { page2, page3, shape };
}

type P = readonly [number, number];

/** `v` turned `a` radians (clockwise on screen, +x toward +y) */
const turned = ([x, y]: P, a: number): P => [
    x * Math.cos(a) - y * Math.sin(a),
    x * Math.sin(a) + y * Math.cos(a),
];

/**
 * The members keep their places in the form: at `beat` each one's offset from the first member is
 * its offset at `from`, turned `a`
 */
function expectRigid(
    ids: readonly number[],
    from: number,
    beat: number,
    a: number,
) {
    const [x0, y0] = positionAt(ids[0]!, from);
    const [u0, v0] = positionAt(ids[0]!, beat);
    for (const id of ids.slice(1)) {
        const [x, y] = positionAt(id, from);
        const [u, v] = positionAt(id, beat);
        const [ex, ey] = turned([x - x0, y - y0], a);
        expect(u - u0).toBeCloseTo(ex, 6);
        expect(v - v0).toBeCloseTo(ey, 6);
    }
}

/** Everyone walks straight from `from` to `to`: at `beat` they're `share` of the way */
function expectStraight(
    ids: readonly number[],
    from: number,
    to: number,
    beat: number,
) {
    const share = (beat - from) / (to - from);
    for (const id of ids) {
        const [ax, ay] = positionAt(id, from);
        const [bx, by] = positionAt(id, to);
        const [x, y] = positionAt(id, beat);
        expect(x).toBeCloseTo(ax + (bx - ax) * share, 6);
        expect(y).toBeCloseTo(ay + (by - ay) * share, 6);
    }
}

/** An Expert edit window over `[start, end)`, as `planCanvasEdit` returns it */
const plan = (start: number, end: number): CanvasEditPlan => ({
    ok: true,
    target: { kind: "range", start, end },
    beat: end,
});

/** The box of `boxOnPage2` turned a quarter on page 3 with the agent's `edit_shape` */
async function turnedBox(db: DbConnection) {
    const placed = await boxOnPage2(db);
    const turned = await callAgent("edit_shape", {
        shape: placed.shape,
        when: { page: `pg_${placed.page3}` },
        rotation_degrees: 90,
    });
    expect(turned).toMatchObject({ ok: true });
    await timelineResolverSettled();
    const onPage3 = (turned.changed as { shapes: string[] }).shapes[0]!;
    return { ...placed, onPage3 };
}

async function registerField(db: DbConnection, beat: number) {
    const field = await queryClient.fetchQuery(fieldPropertiesQueryOptions());
    const marchers = (await getMarcherRowsIncludingItems({ db })).map(
        dbMarcherToMarcher,
    );
    setShapeField({
        fieldProperties: () => field,
        zoom: () => 1,
        marchers: () => marchers,
        drawn: (ids) =>
            new Map(
                ids.map((id) => {
                    const [x, y] = positionAt(id, beat);
                    return [id, { x, y }];
                }),
            ),
    });
    return field;
}

/**
 * The knob on the shape shown at `beat` (`turned` is its turn so far, in pixels: 2 px is a degree)
 * dragged `px` pixels round, with the move from `from` selected, as the field's rotate gesture
 * commits it
 */
async function knobTurn(
    db: DbConnection,
    from: number,
    beat: number,
    px: number,
    /** The turn as drawn the gesture ends with, when it isn't what the scrub adds up to */
    drawn?: number,
) {
    const field = await registerField(db, beat);
    invalidatePlacedBoxes();
    await placedBoxesRead();
    const [box] = await readPlacedShapesAt(
        db,
        beat,
        useTimelineResolverStore.getState().resolver!,
    );
    useTimelineSelectionStore.getState().selectRange(from, beat);
    const turned = scrubTurn(
        box!.kind,
        box!.params,
        box!.spots,
        px,
        pivotOf(box!.params),
        exactToolEnv(field),
    );
    await commitBox(
        box!,
        drawn === undefined ? turned : withDrawnTurn(turned, drawn),
        new QueryClient(),
    );
    await timelineResolverSettled();
    useTimelineSelectionStore.getState().reset();
}

const markAt = async (db: DbConnection, beat: number) =>
    (await readAllShapeRecipes(db)).find((r) => r.beat === beat)!;

/** Each of `ids` set at count `beat` of page 3 by Basic's edit, where `at` puts it */
async function setOnPage3(
    db: DbConnection,
    beat: number,
    ids: readonly number[],
    at: (id: number) => readonly [number, number] = (id) =>
        positionAt(id, beat),
) {
    await transactionWithHistory(db, "setPositionsAtBeat", (tx) =>
        setPositionsAtBeatInTransaction({
            tx,
            beat,
            box: { start: 17, end: 25 },
            // Set even where it stands, as a shape's edit sets every member
            keepUnchanged: true,
            moves: ids.map((marcherId) => {
                const [x, y] = at(marcherId);
                return { marcherId, x, y };
            }),
        }),
    );
    await timelineResolverSettled();
}

/** The move (timeline) the turned box's riders walk on page 3 */
async function riddenMove(db: DbConnection) {
    const { lanes } = await blends(db);
    const T = schema.timeline_transitions;
    return (await db
        .select({ id: T.timeline_id })
        .from(T)
        .where(eq(T.id, lanes[0]!.transition_id))
        .get())!.id;
}

describeDbTests("turning shapes", (it) => {
    it("a box turned a quarter on page 3 wheels about its center, in one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, shape } = await boxOnPage2(db);
        // Nothing turns yet: no links, no lanes
        expect((await blends(db)).links).toEqual([]);
        const from = IDS.map((id) => positionAt(id, 17));
        const center = centerOf(from);

        const turned = await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            rotation_degrees: 90,
        });
        expect(turned).toMatchObject({ ok: true });
        await timelineResolverSettled();
        const marks = await readAllShapeRecipes(db);
        expect(marks.map((m) => m.beat)).toEqual([17, 25]);
        expect(marks[0]!.shapeKey).toBe(marks[1]!.shapeKey);

        const laid = await blends(db);
        expect(laid.links).toHaveLength(IDS.length);
        for (const link of laid.links)
            expect(JSON.parse(link.data!)).toEqual({
                v: 1,
                shapeKey: marks[0]!.shapeKey,
                role: "blend",
            });

        // Halfway, every member is an eighth of a turn round the center, as far from it as ever
        IDS.forEach((id, i) => {
            const [ax, ay] = from[i]!;
            const dx = ax - center[0];
            const dy = ay - center[1];
            const c = Math.cos(Math.PI / 4);
            const s = Math.sin(Math.PI / 4);
            const [x, y] = positionAt(id, 21);
            expect(x).toBeCloseTo(center[0] + c * dx - s * dy, 6);
            expect(y).toBeCloseTo(center[1] + s * dx + c * dy, 6);
            // And it arrives on its spot, exactly
            const [bx, by] = positionAt(id, 25);
            expect(bx).toBeCloseTo(center[0] - dy, 6);
            expect(by).toBeCloseTo(center[1] + dx, 6);
        });

        // Undo takes the turn and its lanes away in one step; redo brings back the same rows
        await performUndo(db);
        await timelineResolverSettled();
        expect((await blends(db)).links).toEqual([]);
        expect((await readAllShapeRecipes(db)).map((m) => m.beat)).toEqual([
            17,
        ]);
        await performRedo(db);
        await timelineResolverSettled();
        expect(await blends(db)).toEqual(laid);
    });
    it("editing the earlier page lays the turn again on the same rows; the form still wheels", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page2, shape } = await turnedBox(db);
        const before = await blends(db);
        const moved = await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page2}` },
            center: { x_steps: 4, y_steps: 26 },
        });
        expect(moved).toMatchObject({ ok: true });
        await timelineResolverSettled();
        const after = await blends(db);
        expect(after.links.map((l) => l.id)).toEqual(
            before.links.map((l) => l.id),
        );
        expect(after.routes.map((r) => r.id)).toEqual(
            before.routes.map((r) => r.id),
        );
        expect(after.routes).not.toEqual(before.routes);
        expectRigid(IDS, 17, 21, Math.PI / 4);
        expectRigid(IDS, 17, 25, Math.PI / 2);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });

    it("Basic: splitting the turned page keeps the turn on both halves", async ({
        db,
        marchersAndPages: _,
    }) => {
        useEditorModeStore.setState({ mode: "basic" });
        const { page3 } = await turnedBox(db);
        const at21 = IDS.map((id) => positionAt(id, 21));
        const split = await callAgent("split_page", {
            page: `pg_${page3}`,
            at_count: 4,
        });
        expect(split).toMatchObject({ ok: true });
        await timelineResolverSettled();
        expect((await blends(db)).links).toHaveLength(2 * IDS.length);
        IDS.forEach((id, i) => {
            expect(positionAt(id, 21)[0]).toBeCloseTo(at21[i]![0], 6);
            expect(positionAt(id, 21)[1]).toBeCloseTo(at21[i]![1], 6);
        });
        expectRigid(IDS, 17, 19, Math.PI / 8);
        expectRigid(IDS, 17, 23, (3 * Math.PI) / 8);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });

    it("Basic: every rider set where it stands at a count inside the turn keeps turning", async ({
        db,
        marchersAndPages: _,
    }) => {
        useEditorModeStore.setState({ mode: "basic" });
        await turnedBox(db);
        await setOnPage3(db, 21, IDS);
        expect((await blends(db)).links).toHaveLength(2 * IDS.length);
        expectRigid(IDS, 17, 19, Math.PI / 8);
        expectRigid(IDS, 17, 23, (3 * Math.PI) / 8);
    });

    it("Basic: a split's stop moves with the turn when the later page changes, and splitting again keeps the turn", async ({
        db,
        marchersAndPages: _,
    }) => {
        useEditorModeStore.setState({ mode: "basic" });
        const { page3, onPage3 } = await turnedBox(db);
        expect(
            await callAgent("split_page", {
                page: `pg_${page3}`,
                at_count: 4,
            }),
        ).toMatchObject({ ok: true });
        await timelineResolverSettled();
        expect((await blends(db)).links).toHaveLength(2 * IDS.length);
        // The later page's shape moves: the walk runs elsewhere, and the cut's stops go with it
        const moved = await callAgent("edit_shape", {
            shape: onPage3,
            when: { page: `pg_${await pageAt(db, 21)}` },
            center: { x_steps: 6, y_steps: 24 },
        });
        expect(moved).toMatchObject({ ok: true });
        await timelineResolverSettled();
        expect((await blends(db)).links).toHaveLength(2 * IDS.length);
        const middle = centerOf(IDS.map((id) => positionAt(id, 21)));
        const start = centerOf(IDS.map((id) => positionAt(id, 17)));
        const end = centerOf(IDS.map((id) => positionAt(id, 25)));
        expect(middle[0]).toBeCloseTo((start[0] + end[0]) / 2, 6);
        expect(middle[1]).toBeCloseTo((start[1] + end[1]) / 2, 6);
        expectRigid(IDS, 17, 19, Math.PI / 8);
        expectRigid(IDS, 17, 23, (3 * Math.PI) / 8);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
        // Splitting the first half again rebuilds the rows: everyone still turns, in three moves
        expect(
            await callAgent("split_page", {
                page: `pg_${page3}`,
                at_count: 2,
            }),
        ).toMatchObject({ ok: true });
        await timelineResolverSettled();
        expect((await blends(db)).links).toHaveLength(3 * IDS.length);
        expectRigid(IDS, 17, 18, Math.PI / 16);
        expectRigid(IDS, 17, 20, (3 * Math.PI) / 16);
        expectRigid(IDS, 17, 23, (3 * Math.PI) / 8);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });

    it("Basic: a stop set by hand where a split left one is the member's own: it walks straight, the rest turn", async ({
        db,
        marchersAndPages: _,
    }) => {
        useEditorModeStore.setState({ mode: "basic" });
        const { page3 } = await turnedBox(db);
        await callAgent("split_page", { page: `pg_${page3}`, at_count: 4 });
        await timelineResolverSettled();
        const reports: ShapeTurnReport[] = [];
        const off = onShapeTurnReport((report) => reports.push(report));
        try {
            const [own, ...rest] = IDS;
            const [x, y] = positionAt(own!, 21);
            await transactionWithHistory(db, "setPositionsAtBeat", (tx) =>
                setPositionsAtBeatInTransaction({
                    tx,
                    beat: 21,
                    box: { start: 17, end: 21 },
                    moves: [{ marcherId: own!, x: x + 20, y }],
                }),
            );
            await timelineResolverSettled();
            expect((await blends(db)).links).toHaveLength(2 * rest.length);
            expect(positionAt(own!, 21)[0]).toBeCloseTo(x + 20, 9);
            expectStraight([own!], 17, 21, 19);
            expectStraight([own!], 21, 25, 23);
            expectRigid(rest, 17, 21, Math.PI / 4);
            expect(await shapeTurnsOutOfTrue(db)).toEqual({
                lay: 0,
                end: 0,
            });
            expect(reports.at(-1)!.ended).toEqual([
                expect.objectContaining({ marcherId: own, reason: "removed" }),
                expect.objectContaining({ marcherId: own, reason: "removed" }),
            ]);
        } finally {
            off();
        }
    });

    it("a member given a stop of its own inside the turn walks straight to it and on; the rest turn", async ({
        db,
        marchersAndPages: _,
    }) => {
        useEditorModeStore.setState({ mode: "basic" });
        await turnedBox(db);
        const [own, ...rest] = IDS;
        const [x, y] = positionAt(own!, 21);
        await setOnPage3(db, 21, [own!], () => [x + 20, y]);
        const { links, lanes } = await blends(db);
        expect(links).toHaveLength(rest.length);
        const walkers = (await readBasicRows(db, { marcherIds: [own!] }))
            .filter((r) => r.start >= 17 && r.end <= 25)
            .map((r) => `${r.transitionId}:${r.slotIndex}`);
        expect(walkers).toHaveLength(2);
        for (const lane of lanes)
            expect(walkers).not.toContain(
                `${lane.transition_id}:${lane.slot_index}`,
            );
        expectStraight([own!], 17, 21, 19);
        expectStraight([own!], 21, 25, 23);
        expectRigid(rest, 17, 21, Math.PI / 4);
    });

    it("Basic: a turn kept by Ungroup doesn't lock the rows; editing a member walks it straight", async ({
        db,
        marchersAndPages: _,
    }) => {
        useEditorModeStore.setState({ mode: "basic" });
        const { page3, onPage3 } = await turnedBox(db);
        await callAgent("ungroup_shape", {
            shape: onPage3,
            when: { page: `pg_${page3}` },
        });
        await timelineResolverSettled();
        expect((await blends(db)).lanes).toHaveLength(IDS.length);
        const rows = (await readBasicRows(db, { marcherIds: IDS })).filter(
            (r) => r.start === 17 && r.end === 25,
        );
        expect(rows.filter((r) => r.laned)).toEqual([]);
        const [one, ...rest] = IDS;
        // Not locked: a move at the page's end goes through, and the turn takes it to its new spot
        const moved = await callAgent("move_performers", {
            performers: [`m_${one}`],
            toward: "side_2",
            steps: 2,
            when: { page: `pg_${page3}` },
        });
        expect(moved).toMatchObject({ ok: true });
        await timelineResolverSettled();
        // An edit that rebuilds its row drops the turn: it walks straight
        const [x, y] = positionAt(one!, 21);
        await setOnPage3(db, 21, [one!], () => [x + 20, y]);
        expect((await blends(db)).lanes).toHaveLength(rest.length);
        expectStraight([one!], 17, 21, 19);
        expectStraight([one!], 21, 25, 23);
        expectRigid(rest, 17, 21, Math.PI / 4);
    });

    it("Straight on the Move card replaces the riders: they walk straight and the turn's links end", async ({
        db,
        marchersAndPages: _,
    }) => {
        await turnedBox(db);
        expect(
            await setMovePath({
                db,
                timelineId: await riddenMove(db),
                style: "direct",
            }),
        ).toBeGreaterThan(0);
        await timelineResolverSettled();
        const { links, lanes, routes } = await blends(db);
        expect(links).toEqual([]);
        expect(lanes).toHaveLength(IDS.length);
        for (const route of routes)
            expect(
                (JSON.parse(route.geometry) as RouteGeometry).frame,
            ).toBeUndefined();
        expectStraight(IDS, 17, 25, 21);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });

    it("Arc on the Move card replaces the riders, even on a move already that arc", async ({
        db,
        marchersAndPages: _,
    }) => {
        await turnedBox(db);
        // The move was an arc of this bulge before the shape turned: the riders walk the turn
        const timelineId = await riddenMove(db);
        const T = schema.timeline_transitions;
        await db
            .update(T)
            .set({
                path_style: "arc",
                path_params: JSON.stringify({ bulge: 0.25 }),
            })
            .where(eq(T.timeline_id, timelineId));
        expect((await blends(db)).links).toHaveLength(IDS.length);
        expect(
            await setMovePath({
                db,
                timelineId,
                style: "arc",
                bulge: 0.25,
            }),
        ).toBeGreaterThan(0);
        await timelineResolverSettled();
        expect((await blends(db)).links).toEqual([]);
        for (const id of IDS) {
            const arc = arcPoint(
                positionAt(id, 17),
                positionAt(id, 25),
                0.25,
                0.5,
            );
            expect(positionAt(id, 21)[0]).toBeCloseTo(arc[0], 6);
            expect(positionAt(id, 21)[1]).toBeCloseTo(arc[1], 6);
        }
    });

    it("the upkeep's report lists every link it ended, whose and why, once the edit commits", async ({
        db,
        marchersAndPages: _,
    }) => {
        const reports: ShapeTurnReport[] = [];
        const off = onShapeTurnReport((report) => reports.push(report));
        try {
            const { page3, onPage3 } = await turnedBox(db);
            expect(reports.at(-1)).toMatchObject({
                written: IDS.length,
                ended: [],
            });
            const key = (await markAt(db, 25)).shapeKey;
            reports.length = 0;
            await callAgent("ungroup_shape", {
                shape: onPage3,
                when: { page: `pg_${page3}` },
            });
            expect(reports).toHaveLength(1);
            expect(
                [...reports[0]!.ended].sort(
                    (a, b) => a.marcherId! - b.marcherId!,
                ),
            ).toEqual(
                IDS.map((marcherId) => ({
                    shapeKey: key,
                    marcherId,
                    reason: "unlinked",
                })),
            );
        } finally {
            off();
        }
    });

    it("the report lists the links an edit's own writes took away: a stop of its own, a cleared page, a deleted marcher, deleted pages", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3 } = await turnedBox(db);
        const key = (await markAt(db, 25)).shapeKey;
        const reports: ShapeTurnReport[] = [];
        const off = onShapeTurnReport((report) => reports.push(report));
        const endedBy = async (edit: () => Promise<unknown>) => {
            reports.length = 0;
            await edit();
            await timelineResolverSettled();
            expect(reports).toHaveLength(1);
            return [...reports[0]!.ended].sort(
                (a, b) => a.marcherId! - b.marcherId!,
            );
        };
        try {
            // Basic sets marcher 1 somewhere of its own inside the turn: its row is rebuilt
            useEditorModeStore.setState({ mode: "basic" });
            const [x, y] = positionAt(1, 21);
            expect(
                await endedBy(() => setOnPage3(db, 21, [1], () => [x + 20, y])),
            ).toEqual([{ shapeKey: key, marcherId: 1, reason: "removed" }]);
            useEditorModeStore.setState({ mode: "expert" });
            // Marcher 2's page 3 cleared
            expect(
                await endedBy(() =>
                    callAgent("clear_positions", {
                        performers: ["m_2"],
                        page: `pg_${page3}`,
                    }),
                ),
            ).toEqual([{ shapeKey: key, marcherId: 2, reason: "removed" }]);
            // Marcher 3 deleted
            expect(
                await endedBy(() =>
                    deleteMarchers({ db, marcherIds: new Set([3]) }),
                ),
            ).toEqual([{ shapeKey: key, marcherId: 3, reason: "removed" }]);
            // Page 3 and its moves deleted
            expect(
                await endedBy(() =>
                    callAgent("delete_pages", {
                        pages: [`pg_${page3}`],
                        moves: "delete",
                    }),
                ),
            ).toEqual(
                [4, 5, 6].map((marcherId) => ({
                    shapeKey: key,
                    marcherId,
                    reason: "removed",
                })),
            );
            expect((await blends(db)).links).toEqual([]);
        } finally {
            off();
        }
    });

    it("an edit that takes a rider's lane away and leaves its link is refused before the pass, so no ended link is nobody's", async ({
        db,
        marchersAndPages: _,
    }) => {
        await turnedBox(db);
        const key = (await markAt(db, 25)).shapeKey;
        const L = schema.timeline_lanes;
        const A = schema.timeline_assignments;
        const lane = (await db
            .select({ id: L.id })
            .from(L)
            .innerJoin(
                A,
                and(
                    eq(A.transition_id, L.transition_id),
                    eq(A.slot_index, L.slot_index),
                ),
            )
            .where(eq(A.marcher_id, 1))
            .get())!;
        const before = await blends(db);
        const reports: ShapeTurnReport[] = [];
        const off = onShapeTurnReport((report) => reports.push(report));
        try {
            // Marcher 1's lane goes and its route and link stay, in an edit to the shape's marks:
            // the commit check the pass runs first refuses a route nobody walks (E-R3)
            await expect(
                transactionWithHistory(db, "drop a lane", async (tx) => {
                    await tx.delete(L).where(eq(L.id, lane.id));
                    noteShapeMarksEdited(tx, [key]);
                }),
            ).rejects.toMatchObject({
                name: "TimelineCommitViolationError",
                message: expect.stringContaining("E-R3"),
            });
            expect(reports).toEqual([]);
            expect(await blends(db)).toEqual(before);
        } finally {
            off();
        }
    });

    it("a report listener that throws doesn't stop the others hearing it, nor the edit", async ({
        db,
        marchersAndPages: _,
    }) => {
        const heard: ShapeTurnReport[] = [];
        const failing = onShapeTurnReport(() => {
            throw new Error("listener failed");
        });
        const hearing = onShapeTurnReport((report) => heard.push(report));
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            await turnedBox(db);
            expect(heard).toHaveLength(1);
            expect(heard[0]!.written).toBe(IDS.length);
            expect(logged).toHaveBeenCalled();
        } finally {
            failing();
            hearing();
            logged.mockRestore();
        }
    });

    it("an edit that leaves a rider's slot with no spot is refused as the commit would, not resolved", async ({
        db,
        marchersAndPages: _,
    }) => {
        await turnedBox(db);
        const before = await blends(db);
        const { lanes } = before;
        const D = schema.timeline_slot_destinations;
        await expect(
            transactionWithHistory(db, "drop spots", async (tx) => {
                await tx
                    .delete(D)
                    .where(eq(D.transition_id, lanes[0]!.transition_id))
                    .run();
            }),
        ).rejects.toMatchObject({ name: "TimelineCommitViolationError" });
        expect(await blends(db)).toEqual(before);
    });

    it("a member that leaves the later mark walks straight; the others keep turning", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3 } = await turnedBox(db);
        await callAgent("clear_positions", {
            performers: ["m_1"],
            page: `pg_${page3}`,
        });
        await timelineResolverSettled();
        const mark = await markAt(db, 25);
        expect(mark.members.map((m) => m.marcherId)).not.toContain(1);
        const { links, lanes } = await blends(db);
        expect(links).toHaveLength(IDS.length - 1);
        expect(lanes).toHaveLength(IDS.length - 1);
        expectRigid(IDS.slice(1), 17, 21, Math.PI / 4);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });

    it("a drag of page 4's hold from before it moves the turned mark it lands on; the turn is laid to it again", async ({
        db,
        marchersAndPages: _,
    }) => {
        await turnedBox(db);
        await holdFromPreviousPage({
            db,
            pageBox: { start: 25, end: 33 },
            marcherIds: IDS,
        });
        await timelineResolverSettled();
        const before = await markAt(db, 25);
        const D = { x: 30, y: 10 };
        // The flag at 17, before the hold: the whole hold moves, landing at its start (count 25)
        await moveMarchersAndOfferFollowUp({
            database: db,
            target: { kind: "range", start: 17, end: 33 },
            moves: IDS.map((marcherId) => {
                const [x, y] = positionAt(marcherId, 33);
                return { marcherId, x: x + D.x, y: y + D.y };
            }),
            quiet: true,
        });
        await timelineResolverSettled();
        // The membership rule moved the mark at 25 with everyone standing in it (rule 2)
        const after = await markAt(db, 25);
        after.members.forEach((m, i) => {
            expect(m.x).toBeCloseTo(before.members[i]!.x + D.x, 9);
            expect(m.y).toBeCloseTo(before.members[i]!.y + D.y, 9);
        });
        expect(
            (await readAllShapeRecipes(db)).map((r) => r.beat).sort(),
        ).toEqual([17, 25]);
        // The riders turn to the moved mark
        expect((await blends(db)).links).toHaveLength(IDS.length);
        expectRigid(IDS, 17, 21, Math.PI / 4);
        expectRigid(IDS, 17, 25, Math.PI / 2);
        IDS.forEach((id) => {
            const [x, y] = positionAt(id, 25);
            const m = after.members.find((x) => x.marcherId === id)!;
            expect(x).toBeCloseTo(m.x, 6);
            expect(y).toBeCloseTo(m.y, 6);
        });
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });

    it("Make shape match previous page takes the turn away with the mark", async ({
        db,
        marchersAndPages: _,
    }) => {
        await turnedBox(db);
        useTimelineSelectionStore.getState().selectRange(17, 25);
        expect(
            await writeMatchPreviousPage({
                mark: await markAt(db, 25),
                previous: await markAt(db, 17),
                plan: plan(17, 25),
                queryClient: new QueryClient(),
                failure: "failed",
            }),
        ).toBe(true);
        await timelineResolverSettled();
        expect((await readAllShapeRecipes(db)).map((m) => m.beat)).toEqual([
            17,
        ]);
        const { links, lanes, routes } = await blends(db);
        expect([links, lanes, routes]).toEqual([[], [], []]);
        expectStraight(IDS, 17, 25, 21);
    });

    it("ungrouping on the later page keeps the turn: the lanes stay, only the links go", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, onPage3 } = await turnedBox(db);
        const at21 = IDS.map((id) => positionAt(id, 21));
        const before = await blends(db);
        const ungrouped = await callAgent("ungroup_shape", {
            shape: onPage3,
            when: { page: `pg_${page3}` },
        });
        expect(ungrouped).toMatchObject({ ok: true });
        await timelineResolverSettled();
        const after = await blends(db);
        expect(after.links).toEqual([]);
        expect(after.lanes).toEqual(before.lanes);
        expect(after.routes).toEqual(before.routes);
        expect(IDS.map((id) => positionAt(id, 21))).toEqual(at21);
    });

    it("a change of layout on the later page walks straight", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, onPage3 } = await turnedBox(db);
        const changed = await callAgent("edit_shape", {
            shape: onPage3,
            when: { page: `pg_${page3}` },
            columns: 2,
        });
        expect(changed).toMatchObject({ ok: true });
        await timelineResolverSettled();
        const { links, lanes, routes } = await blends(db);
        expect([links, lanes, routes]).toEqual([[], [], []]);
        expectStraight(IDS, 17, 25, 21);
    });

    it("a move or a resize alone writes nothing: parity with a straight walk", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, shape } = await boxOnPage2(db);
        const moved = await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            center: { x_steps: 6, y_steps: 24 },
            spacing_steps: 3,
        });
        expect(moved).toMatchObject({ ok: true });
        await timelineResolverSettled();
        expect((await readAllShapeRecipes(db)).map((m) => m.beat)).toEqual([
            17, 25,
        ]);
        const { links, lanes, routes } = await blends(db);
        expect([links, lanes, routes]).toEqual([[], [], []]);
        expectStraight(IDS, 17, 25, 21);
    });

    it("a gate turn about a line's end keeps the member at the pivot still", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageAt(db, 9);
        const page3 = await pageAt(db, 17);
        const placed = await callAgent("place_shape", {
            performers,
            when: { page: `pg_${page2}` },
            shape: {
                kind: "line",
                start: { x_steps: -10, y_steps: 20 },
                end: { x_steps: 10, y_steps: 20 },
            },
        });
        expect(placed).toMatchObject({ ok: true });
        await callAgent("clear_positions", {
            performers,
            page: `pg_${page3}`,
        });
        await timelineResolverSettled();
        const field = await registerField(db, 25);
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const [line] = await readPlacedShapesAt(
            db,
            25,
            useTimelineResolverStore.getState().resolver!,
        );
        const env = exactToolEnv(field);
        const onEnd = withPivot(line!.params, "e");
        const gate = turnShape(
            line!.kind,
            onEnd,
            line!.spots,
            Math.PI / 2,
            "e",
            env,
        );
        const pivot = pivotPoint(line!.kind.frameOf(onEnd, line!.spots), "e");
        useTimelineSelectionStore.getState().selectRange(17, 25);
        await commitBox(line!, gate, new QueryClient());
        await timelineResolverSettled();

        const { links } = await blends(db);
        expect(links.length).toBeGreaterThan(0);
        const still = IDS.find((id) => {
            const [x, y] = positionAt(id, 17);
            return Math.hypot(x - pivot.x, y - pivot.y) < 1e-6;
        })!;
        expect(still).toBeDefined();
        for (const beat of [19, 21, 23, 25]) {
            const [x, y] = positionAt(still, beat);
            expect(x).toBeCloseTo(pivot.x, 9);
            expect(y).toBeCloseTo(pivot.y, 9);
        }
        // Everyone else swings round it at their distance
        for (const id of IDS) {
            const [ax, ay] = positionAt(id, 17);
            const [x, y] = positionAt(id, 21);
            expect(Math.hypot(x - pivot.x, y - pivot.y)).toBeCloseTo(
                Math.hypot(ax - pivot.x, ay - pivot.y),
                6,
            );
        }
        // The frame's pivot doesn't move: `at` and `to` are the same numbers
        for (const route of (await blends(db)).routes) {
            const frame = (
                JSON.parse(route.geometry) as {
                    frame: { at: P; to: P };
                }
            ).frame;
            expect(frame.to).toEqual(frame.at);
        }
    });

    it("in Basic a turned move isn't locked as a drawn path, and turns there too", async ({
        db,
        marchersAndPages: _,
    }) => {
        useEditorModeStore.setState({ mode: "basic" });
        await turnedBox(db);
        expect((await blends(db)).links).toHaveLength(IDS.length);
        const rows = (await readBasicRows(db, { marcherIds: IDS })).filter(
            (r) => r.start === 17 && r.end === 25,
        );
        expect(rows).toHaveLength(IDS.length);
        for (const row of rows) expect(row.laned).toBe(false);
        expectRigid(IDS, 17, 21, Math.PI / 4);
    });

    it("a walk round a shape's link isn't a rider: it stays when the riders go, and neither locks Basic", async ({
        db,
        marchersAndPages: _,
    }) => {
        await turnedBox(db);
        const { links, lanes } = await blends(db);
        // One rider becomes a walk round the shape: an exact path, linked with role "walk"
        const walk = links[0]!;
        const lane = lanes.find((l) => l.route_id === walk.route_id)!;
        const R = schema.timeline_routes;
        const route = (await db
            .select()
            .from(R)
            .where(eq(R.id, walk.route_id))
            .get())!;
        const { from, to } = JSON.parse(route.geometry) as {
            from: [number, number];
            to: [number, number];
        };
        await db
            .update(R)
            .set({
                exact_path: JSON.stringify({
                    v: 1,
                    from,
                    shapes: [{ kind: "points", points: [to] }],
                    keys: [
                        { tick: 0, u: 0 },
                        { tick: 8 * TICKS_PER_BEAT, u: 1 },
                    ],
                }),
            })
            .where(eq(R.id, route.id));
        const S = schema.timeline_route_sources;
        await db
            .update(S)
            .set({
                data: JSON.stringify({
                    ...(JSON.parse(walk.data!) as object),
                    role: "walk",
                }),
            })
            .where(eq(S.id, walk.id));

        expect(await riderRoutesOf(db, [walk.route_id])).toEqual(new Map());
        expect(
            (await drawnLanesOfTransitions(db, [lane.transition_id])).map(
                (l) => l.id,
            ),
        ).toContain(lane.id);
        // Neither locks Basic: a walk is the shape's too, and a Basic edit of its row ends it
        // (#1208, `dropWalkLanesInTransaction`)
        const rows = (await readBasicRows(db, { marcherIds: IDS })).filter(
            (r) => r.start === 17 && r.end === 25,
        );
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.filter((r) => r.laned)).toEqual([]);

        // Taking the riders off leaves the walk's lane, route and link
        const dropped = await db.transaction((tx) =>
            dropRiderLanesInTransaction(tx, {
                transitionIds: lanes.map((l) => l.transition_id),
            }),
        );
        expect(dropped).toBe(IDS.length - 1);
        const after = await blends(db);
        expect(after.links.map((l) => l.id)).toEqual([walk.id]);
        expect(after.lanes.map((l) => l.id)).toContain(lane.id);
        expect(after.routes.map((r) => r.id)).toContain(walk.route_id);
    });

    it("splitting the turned move at a count plays the same, and the halves stay the shape's", async ({
        db,
        marchersAndPages: _,
    }) => {
        await turnedBox(db);
        const beats = [18, 19.5, 21, 22.25, 24];
        const playing = beats.map((b) => IDS.map((id) => positionAt(id, b)));
        const { lanes } = await blends(db);
        const transition = await db
            .select()
            .from(schema.timeline_transitions)
            .where(eq(schema.timeline_transitions.id, lanes[0]!.transition_id))
            .get();
        await splitTimelineAtBeat({
            db,
            timelineId: transition!.timeline_id,
            beat: 21,
        });
        await timelineResolverSettled();
        beats.forEach((b, i) =>
            IDS.forEach((id, j) => {
                const [x, y] = positionAt(id, b);
                expect(x).toBeCloseTo(playing[i]![j]![0], 9);
                expect(y).toBeCloseTo(playing[i]![j]![1], 9);
            }),
        );
        expect((await blends(db)).links).toHaveLength(2 * IDS.length);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
        await performUndo(db);
        await timelineResolverSettled();
        expect((await blends(db)).links).toHaveLength(IDS.length);
    });

    it("Straight on one half of a cut turn walks that half straight; the other half keeps turning", async ({
        db,
        marchersAndPages: _,
    }) => {
        await turnedBox(db);
        await splitTimelineAtBeat({
            db,
            timelineId: await riddenMove(db),
            beat: 21,
        });
        await timelineResolverSettled();
        const T = schema.timeline_transitions;
        const halves = await db
            .select({ timeline: T.timeline_id, start: T.start_beat })
            .from(T)
            .where(eq(T.end_beat, 21))
            .all();
        const first = halves.find((h) => h.start === 17)!.timeline;
        const at21 = IDS.map((id) => positionAt(id, 21));
        expect(
            await setMovePath({ db, timelineId: first, style: "direct" }),
        ).toBeGreaterThan(0);
        await timelineResolverSettled();
        expect((await blends(db)).links).toHaveLength(IDS.length);
        expectStraight(IDS, 17, 21, 19);
        IDS.forEach((id, i) => {
            expect(positionAt(id, 21)[0]).toBeCloseTo(at21[i]![0], 9);
            expect(positionAt(id, 21)[1]).toBeCloseTo(at21[i]![1], 9);
        });
        expectRigid(IDS, 17, 23, (3 * Math.PI) / 8);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });

    it("after Straight on one half of a cut turn, a change to the marks keeps the other half turning from its stop", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, onPage3 } = await turnedBox(db);
        await splitTimelineAtBeat({
            db,
            timelineId: await riddenMove(db),
            beat: 21,
        });
        await timelineResolverSettled();
        const T = schema.timeline_transitions;
        const first = (await db
            .select({ timeline: T.timeline_id })
            .from(T)
            .where(and(eq(T.start_beat, 17), eq(T.end_beat, 21)))
            .get())!.timeline;
        await setMovePath({ db, timelineId: first, style: "direct" });
        await timelineResolverSettled();
        const at21 = IDS.map((id) => positionAt(id, 21));
        const reports: ShapeTurnReport[] = [];
        const off = onShapeTurnReport((report) => reports.push(report));
        try {
            // The later page's shape moves: the turn's walk runs elsewhere
            const moved = await callAgent("edit_shape", {
                shape: onPage3,
                when: { page: `pg_${page3}` },
                center: { x_steps: 6, y_steps: 24 },
            });
            expect(moved).toMatchObject({ ok: true });
            await timelineResolverSettled();
        } finally {
            off();
        }
        expect(reports.flatMap((r) => r.ended)).toEqual([]);
        expect((await blends(db)).links).toHaveLength(IDS.length);
        // The straight half ends where it did; the other half turns on from there
        IDS.forEach((id, i) => {
            expect(positionAt(id, 21)[0]).toBeCloseTo(at21[i]![0], 9);
            expect(positionAt(id, 21)[1]).toBeCloseTo(at21[i]![1], 9);
        });
        expectRigid(IDS, 17, 23, (3 * Math.PI) / 8);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });

    it("a mark put in between two keeps the turn its own edit drew; the later mark keeps the rest", async ({
        db,
        marchersAndPages: _,
    }) => {
        await startTimelineResolver(db);
        const page2 = await pageAt(db, 9);
        const page3 = await pageAt(db, 17);
        const placed = await callAgent("place_shape", {
            performers,
            when: { page: `pg_${page2}` },
            shape: {
                kind: "box",
                center: { x_steps: 0, y_steps: 30 },
                columns: 3,
            },
        });
        expect(placed).toMatchObject({ ok: true });
        const shape = (placed.changed as { shapes: string[] }).shapes[0]!;
        for (const start of [17, 25])
            await callAgent("clear_positions", {
                performers,
                page: `pg_${await pageAt(db, start)}`,
            });
        await timelineResolverSettled();

        // Page 4: the knob taken round a turn and a quarter clockwise (900 px is 450°)
        await knobTurn(db, 25, 33, 900);
        expect(drawnTurnOf((await markAt(db, 33)).params) ?? 0).toBeCloseTo(
            2.5 * Math.PI,
            9,
        );
        expect((await blends(db)).links).toHaveLength(IDS.length);

        // A mark on page 3, the box only moved over: it keeps the turn its own edit drew, none,
        // so page 3 walks straight and page 4 keeps the whole turn and a quarter
        const moved = await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            center: { x_steps: 2, y_steps: 30 },
        });
        expect(moved).toMatchObject({ ok: true });
        await timelineResolverSettled();
        const turns = (await readAllShapeRecipes(db))
            .map((m) => [m.beat, drawnTurnOf(m.params) ?? 0] as const)
            .sort((a, b) => a[0] - b[0]);
        expect(turns.map(([b]) => b)).toEqual([17, 25, 33]);
        expect(turns[1]![1]).toBe(0);
        expect(turns[2]![1]).toBeCloseTo(2.5 * Math.PI, 9);
        expectStraight(IDS, 17, 25, 21);
        expectRigid(IDS, 25, 29, 1.25 * Math.PI);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });

    it("a nudge on a held page before a turn keeps the turn on the page that turned", async ({
        db,
        marchersAndPages: _,
    }) => {
        // A whole turn clockwise on page 4, page 3 held: nudging page 3 must not pull the spin onto it
        await startTimelineResolver(db);
        const page2 = await pageAt(db, 9);
        const page3 = await pageAt(db, 17);
        const placed = await callAgent("place_shape", {
            performers,
            when: { page: `pg_${page2}` },
            shape: {
                kind: "box",
                center: { x_steps: 0, y_steps: 30 },
                columns: 3,
            },
        });
        const shape = (placed.changed as { shapes: string[] }).shapes[0]!;
        for (const start of [17, 25])
            await callAgent("clear_positions", {
                performers,
                page: `pg_${await pageAt(db, start)}`,
            });
        await timelineResolverSettled();
        await knobTurn(db, 25, 33, 720);
        expect(drawnTurnOf((await markAt(db, 33)).params) ?? 0).toBeCloseTo(
            2 * Math.PI,
            9,
        );
        await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            center: { x_steps: 1, y_steps: 30 },
        });
        await timelineResolverSettled();
        expect(drawnTurnOf((await markAt(db, 25)).params) ?? 0).toBe(0);
        expect(drawnTurnOf((await markAt(db, 33)).params) ?? 0).toBeCloseTo(
            2 * Math.PI,
            9,
        );
        expectStraight(IDS, 17, 25, 21);
        expectRigid(IDS, 25, 29, Math.PI);
    });

    it("two whole turns by the knob store a frame within two turns, and the earlier page still edits", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page2, shape } = await boxOnPage2(db);
        // Sixteen 45° steps of the knob add up to a hair over 720°, which the mark keeps (a turn as
        // drawn is good within a millionth of a radian)
        await knobTurn(db, 17, 25, 1440, 4 * Math.PI + 3.552713678800501e-15);
        expect(drawnTurnOf((await markAt(db, 25)).params)).toBeGreaterThan(
            4 * Math.PI,
        );
        const { links, routes } = await blends(db);
        expect(links).toHaveLength(IDS.length);
        for (const link of links) {
            const route = routes.find((r) => r.id === link.route_id)!;
            const geometry = JSON.parse(route.geometry) as RouteGeometry;
            expect(Math.abs(geometry.frame!.turn)).toBeLessThanOrEqual(
                MAX_FRAME_TURN,
            );
            expect(validateRouteGeometry(geometry).ok).toBe(true);
        }
        expectRigid(IDS, 17, 21, 2 * Math.PI);
        const edited = await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page2}` },
            center: { x_steps: 1, y_steps: 30 },
        });
        expect(edited).toMatchObject({ ok: true });
    });
});

describe("the stops an edit wrote", () => {
    const spot = (transition: number, slot: number, x: number, y: number) => ({
        transition,
        slot,
        x,
        y,
    });

    test("a slot moved down when a marcher left isn't a stop the edit wrote; a spot moved is", () => {
        expect(
            stopsWrittenAmong([
                // Slot compaction: slot 1 takes slot 3's spot, and slot 3 goes
                { before: spot(7, 1, 10, 20), after: spot(7, 1, 30, 40) },
                { before: spot(7, 3, 30, 40), after: null },
                // A stop moved by hand
                { before: spot(8, 0, 1, 2), after: spot(8, 0, 5, 6) },
                // Moved to where another move's spot stood: still written
                { before: spot(9, 0, 1, 1), after: spot(9, 0, 30, 40) },
                // A rebuilt row's new spot where an old one stood keeps it; a new one elsewhere
                // is written
                { before: spot(5, 0, 50, 60), after: null },
                { before: null, after: spot(11, 0, 50, 60) },
                { before: null, after: spot(11, 1, 70, 80) },
            ]),
        ).toEqual(new Set([slotKey(8, 0), slotKey(9, 0), slotKey(11, 1)]));
    });

    test("a member's piece cut out of a group's move keeps the stop the group's move had, though its slot took another marcher's spot rather than going (#1796)", () => {
        expect(
            stopsWrittenAmong([
                // The members leave the group's move: their slots take the spots of the
                // marchers left on it, whose own slots go
                { before: spot(2, 0, 10, 20), after: spot(2, 0, 90, 90) },
                { before: spot(2, 5, 90, 90), after: null },
                { before: spot(2, 1, 30, 40), after: spot(2, 1, 95, 90) },
                { before: spot(2, 6, 95, 90), after: null },
                // Their pieces end where the group's move ended
                { before: null, after: spot(31, 0, 10, 20) },
                { before: null, after: spot(32, 0, 30, 40) },
                // A new stop of the edit's own, elsewhere
                { before: null, after: spot(33, 0, 50, 50) },
            ]),
        ).toEqual(new Set([slotKey(33, 0)]));
    });
});
