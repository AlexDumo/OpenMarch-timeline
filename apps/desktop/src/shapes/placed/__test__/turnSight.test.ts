/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it as plainIt } from "vitest";
import {
    frameMotion,
    splitFrame,
    TICKS_PER_BEAT,
    type RouteFrame,
    type SpanInfo,
} from "@openmarch/core";
import type { ShapeWalkLink } from "@/db-functions/shapeWalkUpkeep";
import { QueryClient } from "@tanstack/react-query";
import { eq } from "drizzle-orm";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import { readAllShapeRecipes } from "@/db-functions/shapeRecipes";
import { splitTimelineAtBeat } from "@/db-functions/timelineSplitAtBeat";
import { addPageFlag } from "@/db-functions/pageFlags";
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
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import { exactToolEnv, readPlacedShapesAt } from "@/commands/shapeHelpers";
import { setShapeField } from "@/shapes/field/shapeField";
import { pivotPoint } from "@/shapes/frame/frame";
import { scrubTurn, turnShape } from "@/shapes/frame/gestures";
import { pivotOf, withPivot } from "@/shapes/frame/pivot";
import { liveTargets } from "@/shapes/placed/liveBox";
import { commitBox } from "@/shapes/placed/commitBox";
import {
    invalidatePlacedBoxes,
    placedBoxesRead,
    usePlacedBoxStore,
} from "@/shapes/placed/placedBoxStore";
import type { ShapeContext, XY } from "@/shapes/types";
import { walkShapeRound } from "@/db-functions/timelineShapeWalk";
import { spotsBetween } from "../turnMotion";
import {
    storeReads,
    turningShapeAt,
    turnWalks,
    walkThrough,
    type TurnReads,
} from "../turnSight";

const CIRCLE = {
    kind: "circle",
    center: { x_steps: 0, y_steps: 30 },
    radius_steps: 6,
};

/** A circle placed on page 2 (count 17), its members walking `spots` round it over page 3 */
async function walkedCircle(db: DbConnection, spots = 3) {
    const placed = await placedOnPage2(db, CIRCLE);
    const { shapeKey } = (await readAllShapeRecipes(db)).find(
        (r) => r.beat === 17,
    )!;
    const done = await walkShapeRound({
        db,
        target: { kind: "range", start: 17, end: 25 },
        shapeKey,
        spots,
    });
    expect(done.walking).toHaveLength(IDS.length);
    await timelineResolverSettled();
    invalidatePlacedBoxes();
    await placedBoxesRead();
    return { ...placed, shapeKey };
}

/** The center and radius the spots of a regular circle stand on */
function circleOf(spots: readonly XY[]) {
    const c = {
        x: spots.reduce((t, p) => t + p.x, 0) / spots.length,
        y: spots.reduce((t, p) => t + p.y, 0) / spots.length,
    };
    return { c, r: Math.hypot(spots[0]!.x - c.x, spots[0]!.y - c.y) };
}

/**
 * Seeing a turning shape (#355, bean council P9), against the show: the in-between outline's shape
 * stands where the resolver puts every rider at every count inside the turn (to 1e-9), and the
 * live walks of a mark being edited are the walks the resolver plays. On the `marchersAndPages`
 * show page N's box is `[8N − 7, 8N + 1)`: a shape placed on page 2 has its mark at count 17, one
 * on page 3 at count 25.
 */

afterEach(() => {
    stopTimelineResolver();
    showClosed();
    setShapeField(null);
    useTimelineSelectionStore.getState().reset();
    usePlacedBoxStore.setState({ recipes: [] });
});

const IDS = [1, 2, 3, 4, 5, 6];
const ALL = new Set(IDS);
const performers = IDS.map((id) => `m_${id}`);
const EXACT = 1e-9;
/** Counts inside page 3's move, the one that turns */
const INSIDE = [17.25, 18, 19.5, 21, 22.75, 24, 24.875];

const positionAt = (marcherId: number, beat: number): XY => {
    const [x, y] = useTimelineResolverStore
        .getState()
        .resolver!.positionAt(marcherId, beat);
    return { x, y };
};

const pageAt = async (db: DbConnection, start: number) =>
    pageFlags((await readShowTiming(db)).pages).find(
        (f) => f.range?.start === start,
    )!.page.id;

async function callAgent(tool: string, args: Record<string, unknown>) {
    const show = openShow() ?? showOpened("Show");
    const tools = new Map(allAgentTools().map((t) => [t.listing.name, t]));
    const result = (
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
    expect(result).toMatchObject({ ok: true });
    await timelineResolverSettled();
    return result;
}

/** `shape` placed on page 2 (count 17), its members cleared off page 3 so page 3 carries it */
async function placedOnPage2(db: DbConnection, shape: Record<string, unknown>) {
    await startTimelineResolver(db);
    const page2 = await pageAt(db, 9);
    const page3 = await pageAt(db, 17);
    const placed = await callAgent("place_shape", {
        performers,
        when: { page: `pg_${page2}` },
        shape,
    });
    await callAgent("clear_positions", { performers, page: `pg_${page3}` });
    return {
        page2,
        page3,
        shape: (placed.changed as { shapes: string[] }).shapes[0]!,
    };
}

const BOX = { kind: "box", center: { x_steps: 0, y_steps: 30 }, columns: 3 };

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
            new Map(ids.map((id) => [id, positionAt(id, beat)] as const)),
    });
    return field;
}

/** A context that lays spots out exactly, as the shape's recipe has them */
const exactContext = (stepPx: number): ShapeContext => ({
    stepPx,
    snapPoint: (p) => p,
});

/**
 * At every count inside the turn, the shape the field outlines for the selection stands where the
 * resolver has its riders: each member's spot at its slot, to 1e-9. At either end there's none.
 */
async function expectInBetweenOnRiders(
    db: DbConnection,
    beats: readonly number[] = INSIDE,
) {
    const recipes = await readAllShapeRecipes(db);
    const field = await queryClient.fetchQuery(fieldPropertiesQueryOptions());
    const ctx = exactContext(field.pixelsPerStep);
    for (const beat of beats) {
        const turning = turningShapeAt({
            beat,
            recipes,
            selected: ALL,
            reads: storeReads(),
        });
        expect(turning, `in between at ${beat}`).not.toBeNull();
        const spots = spotsBetween(turning!.between, ctx);
        for (const { marcherId, slot } of turning!.to!.members) {
            const want = positionAt(marcherId, beat);
            const got = spots[slot]!;
            expect(
                Math.abs(got.x - want.x),
                `x of ${marcherId} at ${beat}`,
            ).toBeLessThan(EXACT);
            expect(
                Math.abs(got.y - want.y),
                `y of ${marcherId} at ${beat}`,
            ).toBeLessThan(EXACT);
        }
    }
    for (const beat of [17, 25])
        expect(
            turningShapeAt({
                beat,
                recipes,
                selected: ALL,
                reads: storeReads(),
            }),
            `on the mark at ${beat}`,
        ).toBeNull();
}

describeDbTests("seeing a turning shape", (it) => {
    it("a box turned a quarter: the in-between shape is where its riders are, only while it's selected", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, shape } = await placedOnPage2(db, BOX);
        // Nothing turns yet: nothing in between
        const straight = await readAllShapeRecipes(db);
        expect(
            turningShapeAt({
                beat: 21,
                recipes: straight,
                selected: ALL,
                reads: storeReads(),
            }),
        ).toBeNull();
        await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            rotation_degrees: 90,
        });
        await expectInBetweenOnRiders(db);
        const recipes = await readAllShapeRecipes(db);
        const at21 = turningShapeAt({
            beat: 21,
            recipes,
            selected: ALL,
            reads: storeReads(),
        })!;
        expect(at21.between.p).toBe(0.5);
        expect(at21.run).toEqual({ start: 17, end: 25 });
        // Only for the shape selected whole: part of it, or more, isn't it
        for (const selected of [new Set(IDS.slice(1)), new Set([...IDS, 7])])
            expect(
                turningShapeAt({
                    beat: 21,
                    recipes,
                    selected,
                    reads: storeReads(),
                }),
            ).toBeNull();
    });

    it("turned, moved and spaced wider at once: it grows as it turns, still on its riders", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, shape } = await placedOnPage2(db, BOX);
        await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            rotation_degrees: 120,
            center: { x_steps: 6, y_steps: 24 },
            spacing_steps: 3,
        });
        await expectInBetweenOnRiders(db);
    });

    it("a circle turned and made bigger", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, shape } = await placedOnPage2(db, {
            kind: "circle",
            center: { x_steps: 0, y_steps: 30 },
            radius_steps: 6,
        });
        await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            rotation_degrees: 45,
            radius_steps: 8,
        });
        await expectInBetweenOnRiders(db);
    });

    it("a gate turn about a line's end, the member at the pivot standing still", async ({
        db,
        marchersAndPages: _,
    }) => {
        await placedOnPage2(db, {
            kind: "line",
            start: { x_steps: -10, y_steps: 20 },
            end: { x_steps: 10, y_steps: 20 },
        });
        const field = await registerField(db, 25);
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const [line] = await readPlacedShapesAt(
            db,
            25,
            useTimelineResolverStore.getState().resolver!,
        );
        const onEnd = withPivot(line!.params, "e");
        const gate = turnShape(
            line!.kind,
            onEnd,
            line!.spots,
            Math.PI / 2,
            "e",
            exactToolEnv(field),
        );
        useTimelineSelectionStore.getState().selectRange(17, 25);
        await commitBox(line!, gate, new QueryClient());
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();
        await expectInBetweenOnRiders(db);
        // The pivot stays put in the in-between shape too
        const pivot = pivotPoint(line!.kind.frameOf(onEnd, line!.spots), "e");
        const turning = turningShapeAt({
            beat: 21,
            recipes: await readAllShapeRecipes(db),
            selected: ALL,
            reads: storeReads(),
        })!;
        const placed = turning.between.place(pivot);
        expect(placed.x).toBeCloseTo(pivot.x, 9);
        expect(placed.y).toBeCloseTo(pivot.y, 9);
    });

    it("the turned move cut at a count: the halves play the whole, and so does the outline", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, shape } = await placedOnPage2(db, BOX);
        await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            rotation_degrees: 90,
        });
        const lanes = await db.select().from(schema.timeline_lanes).all();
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
        await expectInBetweenOnRiders(db, [18, 20.5, 21.5, 24]);
    });

    it("live walks: the riders' walks into the turned mark are the ones played, and follow an edit", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, shape } = await placedOnPage2(db, BOX);
        await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            rotation_degrees: 90,
        });
        const field = await registerField(db, 25);
        const resolver = useTimelineResolverStore.getState().resolver!;
        const recipes = await readAllShapeRecipes(db);
        const [box] = await readPlacedShapesAt(db, 25, resolver);
        const stored = turnWalks({
            box: box!,
            params: box!.params,
            spots: box!.recipe.members,
            count: 25,
            recipes,
        });
        expect(stored.into.map((w) => w.marcherId).sort()).toEqual(IDS);
        expect(stored.out).toEqual([]);
        for (const walk of stored.into) {
            expect(walk.via.length).toBeGreaterThan(0);
            for (const beat of INSIDE) {
                const got = walk.at((beat - 17) / 8);
                const want = positionAt(walk.marcherId, beat);
                expect(Math.abs(got.x - want.x)).toBeLessThan(EXACT);
                expect(Math.abs(got.y - want.y)).toBeLessThan(EXACT);
            }
        }

        // Dragged round another quarter: the walks end on the spots as dragged, round the turn
        const ctx = exactContext(field.pixelsPerStep);
        // The knob dragged a quarter further round (2 px a degree), not let go
        const further = scrubTurn(
            box!.kind,
            box!.params,
            box!.spots,
            180,
            pivotOf(box!.params),
            exactToolEnv(field),
        );
        const targets = liveTargets(box!, further, ctx).members;
        const live = turnWalks({
            box: box!,
            params: further,
            spots: targets,
            count: 25,
            recipes,
        });
        expect(live.into).toHaveLength(IDS.length);
        const center = box!.kind.frameOf(box!.params, box!.spots).center;
        for (const walk of live.into) {
            const target = targets.find((t) => t.marcherId === walk.marcherId)!;
            expect(walk.to).toEqual({ x: target.x, y: target.y });
            expect(walk.at(1)).toEqual(walk.to);
            // A half turn about the center: every point as far from it as the walk's start
            const r = Math.hypot(
                walk.from.x - center.x,
                walk.from.y - center.y,
            );
            for (const p of walk.via)
                expect(Math.hypot(p.x - center.x, p.y - center.y)).toBeCloseTo(
                    r,
                    9,
                );
        }

        // Page 2's mark edited: the walks out of it, into page 3's turn
        const [first] = await readPlacedShapesAt(db, 17, resolver);
        const out = turnWalks({
            box: first!,
            params: first!.params,
            spots: first!.recipe.members,
            count: 17,
            recipes,
        });
        expect(out.into).toEqual([]);
        expect(out.out).toHaveLength(IDS.length);
        for (const walk of out.out)
            for (const beat of INSIDE) {
                const got = walk.at((beat - 17) / 8);
                const want = positionAt(walk.marcherId, beat);
                expect(Math.abs(got.x - want.x)).toBeLessThan(EXACT);
                expect(Math.abs(got.y - want.y)).toBeLessThan(EXACT);
            }
    });
    it("split page part way through the turn: the later page's riders walk from where they stand mid-turn, as Preview plays them", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { page3, shape } = await placedOnPage2(db, BOX);
        await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            rotation_degrees: 90,
        });
        // Split page at page 3's count 4: a flag at 21, the move cut there
        await addPageFlag({ db, beat: 21, splitMoves: true });
        await timelineResolverSettled();
        await registerField(db, 25);
        const resolver = useTimelineResolverStore.getState().resolver!;
        const recipes = await readAllShapeRecipes(db);
        const [box] = await readPlacedShapesAt(db, 25, resolver);
        const walksFrom = (windowStart: number) =>
            turnWalks({
                box: box!,
                params: box!.params,
                spots: box!.recipe.members,
                count: 25,
                recipes,
                windowStart,
            }).into;

        // The later page, 21 to 25: from where each rider stands at its flag, part way round,
        // not from its spot on page 2
        const later = walksFrom(21);
        expect(later.map((w) => w.marcherId).sort()).toEqual(IDS);
        for (const walk of later) {
            const start = positionAt(walk.marcherId, 21);
            expect(Math.abs(walk.from.x - start.x)).toBeLessThan(EXACT);
            expect(Math.abs(walk.from.y - start.y)).toBeLessThan(EXACT);
            const onPage2 = positionAt(walk.marcherId, 17);
            expect(
                Math.hypot(walk.from.x - onPage2.x, walk.from.y - onPage2.y),
            ).toBeGreaterThan(1);
            expect(walk.via.length).toBeGreaterThan(0);
            for (const beat of [21, 21.5, 22.75, 24, 24.875, 25]) {
                const got = walk.at((beat - 21) / 4);
                const want = positionAt(walk.marcherId, beat);
                expect(Math.abs(got.x - want.x)).toBeLessThan(EXACT);
                expect(Math.abs(got.y - want.y)).toBeLessThan(EXACT);
            }
        }

        // A window from page 2's flag takes in both halves: the whole turn
        for (const walk of walksFrom(17))
            for (const beat of INSIDE) {
                const got = walk.at((beat - 17) / 8);
                const want = positionAt(walk.marcherId, beat);
                expect(Math.abs(got.x - want.x)).toBeLessThan(EXACT);
                expect(Math.abs(got.y - want.y)).toBeLessThan(EXACT);
            }
    });

    it("walked round: mid-walk it's the shape where the walk started, every walker on it", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shapeKey } = await walkedCircle(db);
        const recipes = await readAllShapeRecipes(db);
        const field = await queryClient.fetchQuery(
            fieldPropertiesQueryOptions(),
        );
        const ctx = exactContext(field.pixelsPerStep);
        const start = recipes.find((r) => r.beat === 17)!;
        for (const beat of INSIDE) {
            const walking = turningShapeAt({
                beat,
                recipes,
                selected: ALL,
                reads: storeReads(),
            })!;
            expect(walking, `in a walk at ${beat}`).toMatchObject({
                role: "walk",
                shapeKey,
                to: null,
                run: { start: 17, end: 25 },
            });
            expect(walking.from.id).toBe(start.id);
            expect(walking.between.p).toBeCloseTo((beat - 17) / 8, 12);
            const spots = spotsBetween(walking.between, ctx);
            const { c, r } = circleOf(spots);
            for (const id of IDS) {
                const at = positionAt(id, beat);
                expect(
                    Math.abs(Math.hypot(at.x - c.x, at.y - c.y) - r),
                    `${id} on the circle at ${beat}`,
                ).toBeLessThan(EXACT);
            }
        }
        for (const beat of [17, 25])
            expect(
                turningShapeAt({
                    beat,
                    recipes,
                    selected: ALL,
                    reads: storeReads(),
                }),
            ).toBeNull();
        expect(
            turningShapeAt({
                beat: 21,
                recipes,
                selected: new Set(IDS.slice(1)),
                reads: storeReads(),
            }),
        ).toBeNull();
    });

    it("walked round: the walks redrawn round the shape as it's dragged, the stored ones as played", async ({
        db,
        marchersAndPages: _,
    }) => {
        await walkedCircle(db);
        const field = await registerField(db, 17);
        const ctx = exactContext(field.pixelsPerStep);
        const resolver = useTimelineResolverStore.getState().resolver!;
        const recipes = await readAllShapeRecipes(db);
        const [box] = await readPlacedShapesAt(db, 17, resolver);
        const stored = turnWalks({
            box: box!,
            params: box!.params,
            spots: box!.recipe.members,
            count: 17,
            recipes,
        });
        expect(stored.into).toEqual([]);
        expect(stored.out.map((w) => w.marcherId).sort()).toEqual(IDS);
        for (const walk of stored.out) {
            expect(walk.via.length).toBeGreaterThan(2);
            for (const beat of INSIDE) {
                const got = walk.at((beat - 17) / 8);
                const want = positionAt(walk.marcherId, beat);
                expect(Math.abs(got.x - want.x)).toBeLessThan(EXACT);
                expect(Math.abs(got.y - want.y)).toBeLessThan(EXACT);
            }
            const end = positionAt(walk.marcherId, 25);
            expect(
                Math.hypot(walk.to.x - end.x, walk.to.y - end.y),
            ).toBeLessThan(EXACT);
        }

        // Made half as big again, not let go: each walk goes round the bigger circle, from its spot
        // there to the spot three on
        const frame = box!.kind.frameOf(box!.params, box!.spots);
        const bigger = box!.kind.withFrame(box!.params, box!.spots, {
            ...frame,
            halfWidth: frame.halfWidth * 1.5,
            halfDepth: frame.halfDepth * 1.5,
        });
        const targets = liveTargets(box!, bigger, ctx).members;
        const live = turnWalks({
            box: box!,
            params: bigger,
            spots: targets,
            count: 17,
            recipes,
        });
        expect(live.out).toHaveLength(IDS.length);
        const { c, r } = circleOf(targets);
        const bySlot = new Map(targets.map((t) => [t.slot, t]));
        for (const walk of live.out) {
            const from = targets.find((t) => t.marcherId === walk.marcherId)!;
            expect(
                Math.hypot(walk.from.x - from.x, walk.from.y - from.y),
            ).toBeLessThan(1e-9);
            const end = bySlot.get((from.slot + 3) % IDS.length)!;
            expect(
                Math.hypot(walk.to.x - end.x, walk.to.y - end.y),
            ).toBeLessThan(1e-9);
            for (const p of [...walk.via, walk.at(0.3), walk.at(0.8)])
                expect(
                    Math.abs(Math.hypot(p.x - c.x, p.y - c.y) - r),
                ).toBeLessThan(1e-9);
        }
    });

    it("walked round a bean: the walks drawn ride the frame to the designer's mark where they end, as played and as the save will play them", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { shape, page3 } = await walkedCircle(db);
        // The designer turns the circle where the walk ends: the walk rides a frame there (P8)
        await callAgent("edit_shape", {
            shape,
            when: { page: `pg_${page3}` },
            rotation_degrees: 90,
        });
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const field = await registerField(db, 17);
        const ctx = exactContext(field.pixelsPerStep);
        const resolver = useTimelineResolverStore.getState().resolver!;
        const [box] = await readPlacedShapesAt(db, 17, resolver);
        const ends = new Map(IDS.map((id) => [id, positionAt(id, 25)]));
        const near = (a: XY, b: XY, tol: number) =>
            expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(tol);
        const stored = turnWalks({
            box: box!,
            params: box!.params,
            spots: box!.recipe.members,
            count: 17,
            recipes: await readAllShapeRecipes(db),
        });
        expect(stored.out.map((w) => w.marcherId).sort()).toEqual(IDS);
        for (const walk of stored.out) {
            for (const beat of INSIDE)
                near(
                    walk.at((beat - 17) / 8),
                    positionAt(walk.marcherId, beat),
                    EXACT,
                );
            near(walk.to, ends.get(walk.marcherId)!, EXACT);
        }

        // Made half as big again, not let go: the walks go from the bigger circle and still land
        // on the designer's spots, as the save then plays them
        const frame = box!.kind.frameOf(box!.params, box!.spots);
        const bigger = box!.kind.withFrame(box!.params, box!.spots, {
            ...frame,
            halfWidth: frame.halfWidth * 1.5,
            halfDepth: frame.halfDepth * 1.5,
        });
        const targets = liveTargets(box!, bigger, ctx).members;
        const live = turnWalks({
            box: box!,
            params: bigger,
            spots: targets,
            count: 17,
            recipes: await readAllShapeRecipes(db),
        });
        expect(live.out.map((w) => w.marcherId).sort()).toEqual(IDS);
        for (const walk of live.out) {
            const from = targets.find((t) => t.marcherId === walk.marcherId)!;
            near(walk.from, from, 1e-9);
            near(walk.to, ends.get(walk.marcherId)!, 1e-6);
        }
        useTimelineSelectionStore.getState().selectRange(9, 17);
        await commitBox(box!, bigger, new QueryClient());
        await timelineResolverSettled();
        useTimelineSelectionStore.getState().reset();
        for (const walk of live.out)
            for (const beat of INSIDE)
                near(
                    walk.at((beat - 17) / 8),
                    positionAt(walk.marcherId, beat),
                    1e-6,
                );
    });

    it("walked round and cut at a count: either half is inside the walk, drawn whole from the first", async ({
        db,
        marchersAndPages: _,
    }) => {
        await walkedCircle(db);
        const lanes = await db.select().from(schema.timeline_lanes).all();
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
        invalidatePlacedBoxes();
        await placedBoxesRead();
        const recipes = await readAllShapeRecipes(db);
        for (const beat of [18, 20.5, 21.5, 24])
            expect(
                turningShapeAt({
                    beat,
                    recipes,
                    selected: ALL,
                    reads: storeReads(),
                })?.role,
            ).toBe("walk");
        await registerField(db, 17);
        const resolver = useTimelineResolverStore.getState().resolver!;
        const [box] = await readPlacedShapesAt(db, 17, resolver);
        const { out } = turnWalks({
            box: box!,
            params: box!.params,
            spots: box!.recipe.members,
            count: 17,
            recipes,
        });
        expect(out).toHaveLength(IDS.length);
        for (const walk of out)
            for (const beat of [18, 20.5, 21.5, 24]) {
                const got = walk.at((beat - 17) / 8);
                const want = positionAt(walk.marcherId, beat);
                expect(Math.hypot(got.x - want.x, got.y - want.y)).toBeLessThan(
                    1e-6,
                );
            }
    });
});

describe("a walk round a shape, read as played", () => {
    const span = (
        start: number,
        end: number,
        transitionId: number | null,
    ): SpanInfo =>
        ({
            marcherId: 1,
            start,
            end,
            kind: transitionId === null ? "hold" : "founding",
            assignmentId: transitionId,
            assignmentEnd: transitionId === null ? null : end,
            transitionId,
            slot: transitionId === null ? null : 0,
        }) as SpanInfo;
    // Walked over counts 17 to 25, cut at 21 into moves 1 and 2
    const spans = [
        span(-Infinity, 17, null),
        span(17, 21, 1),
        span(21, 25, 2),
        span(25, Infinity, null),
    ];
    const of = 8 * TICKS_PER_BEAT;
    const links = new Map<number, ShapeWalkLink>([
        [
            1,
            {
                v: 1,
                shapeKey: 5,
                role: "walk",
                spots: 3,
                part: { from: 0, to: of / 2, of },
            },
        ],
        [
            2,
            {
                v: 1,
                shapeKey: 5,
                role: "walk",
                spots: 3,
                part: { from: of / 2, to: of, of },
            },
        ],
    ]);
    const whole: RouteFrame = {
        at: [10, 20],
        to: [40, 5],
        turn: 2.5,
        scale: [1.5, 1.5],
    };
    const reads = (frames: ReadonlyMap<number, RouteFrame>): TurnReads => ({
        spans: () => spans,
        positionAt: () => ({ x: 0, y: 0 }),
        lane: () => "own",
        transition: () => undefined,
        walk: (t) => links.get(t) ?? null,
        frame: (t) => frames.get(t) ?? null,
    });

    plainIt(
        "carries the shape through each part's frame as the resolver walks it: the whole frame's push",
        () => {
            const [first, second] = splitFrame(whole, 0.5);
            const parts = reads(
                new Map([
                    [1, first],
                    [2, second],
                ]),
            );
            const motion = frameMotion(whole);
            for (const beat of [18, 20.5, 21.5, 23, 24.75]) {
                const walk = walkThrough(spans, 5, beat, parts)!;
                expect(walk.run).toEqual({ start: 17, end: 25 });
                expect(walk.p).toBeCloseTo((beat - 17) / 8, 12);
                for (const x of [
                    { x: 0, y: 0 },
                    { x: 33, y: -7 },
                ]) {
                    const got = walk.place(x);
                    const [wx, wy] = motion.push((beat - 17) / 8, [x.x, x.y]);
                    expect(Math.abs(got.x - wx)).toBeLessThan(1e-9);
                    expect(Math.abs(got.y - wy)).toBeLessThan(1e-9);
                }
            }
        },
    );

    plainIt(
        "stands still with no frame (D3), and is none for another shape or at the walk's ends",
        () => {
            const still = reads(new Map());
            const walk = walkThrough(spans, 5, 22, still)!;
            expect(walk.frame).toBeNull();
            expect(walk.place({ x: 3, y: 4 })).toEqual({ x: 3, y: 4 });
            expect(walkThrough(spans, 6, 22, still)).toBeNull();
            expect(walkThrough(spans, 5, 17, still)).toBeNull();
            expect(walkThrough(spans, 5, 25, still)).toBeNull();
        },
    );
});
