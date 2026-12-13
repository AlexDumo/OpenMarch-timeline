/* eslint-disable max-lines-per-function */
import { afterEach, expect } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { eq } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { performRedo, performUndo } from "@/db-functions/history";
import { readAllShapeRecipes } from "@/db-functions/shapeRecipes";
import { readBasicRows } from "@/db-functions/basicRows";
import { splitTimelineAtBeat } from "@/db-functions/timelineSplitAtBeat";
import { shapeTurnsOutOfTrue } from "@/db-functions/shapeTurnUpkeep";
import {
    drawnLanesOfTransitions,
    dropRiderLanesInTransaction,
    riderRoutesOf,
} from "@/db-functions/timelineLanes";
import { TICKS_PER_BEAT } from "@openmarch/core";
import { getMarcherRowsIncludingItems } from "@/db-functions/marcher";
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
import { drawnTurnOf } from "@/shapes/frame/drawnTurn";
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

const markAt = async (db: DbConnection, beat: number) =>
    (await readAllShapeRecipes(db)).find((r) => r.beat === beat)!;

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

    it("a walk round a shape's link isn't a rider: it locks Basic and stays when the riders go", async ({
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
        // It locks Basic like a drawn path; the riders still don't
        const rows = (await readBasicRows(db, { marcherIds: IDS })).filter(
            (r) => r.start === 17 && r.end === 25,
        );
        expect(
            rows
                .filter((r) => r.laned)
                .map((r) => [r.transitionId, r.slotIndex]),
        ).toEqual([[lane.transition_id, lane.slot_index]]);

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

    it("a mark put in between two takes its share of the turn by counts", async ({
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
        const field = await registerField(db, 33);
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const [box] = await readPlacedShapesAt(
            db,
            33,
            useTimelineResolverStore.getState().resolver!,
        );
        useTimelineSelectionStore.getState().selectRange(25, 33);
        await commitBox(
            box!,
            scrubTurn(
                box!.kind,
                box!.params,
                box!.spots,
                900,
                pivotOf(box!.params),
                exactToolEnv(field),
            ),
            new QueryClient(),
        );
        await timelineResolverSettled();
        expect(drawnTurnOf((await markAt(db, 33)).params) ?? 0).toBeCloseTo(
            2.5 * Math.PI,
            9,
        );
        expect((await blends(db)).links).toHaveLength(IDS.length);

        // A mark on page 3, halfway, the box only moved over: its share of 450° is 225°, which it
        // takes as the whole turn nearest it, and page 4 keeps the quarter left
        useTimelineSelectionStore.getState().reset();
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
        expect(turns[1]![1]).toBeCloseTo(2 * Math.PI, 9);
        expect(turns[2]![1]).toBeCloseTo(Math.PI / 2, 9);
        // Page 3 is a whole turn: halfway, everyone is half round; page 4 a quarter
        expectRigid(IDS, 17, 21, Math.PI);
        expectRigid(IDS, 25, 29, Math.PI / 4);
        expect(await shapeTurnsOutOfTrue(db)).toEqual({ lay: 0, end: 0 });
    });
});
