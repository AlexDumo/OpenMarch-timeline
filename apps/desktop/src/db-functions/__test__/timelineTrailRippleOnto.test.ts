import { describe, expect, it as plainIt } from "vitest";
import { eq, getTableName } from "drizzle-orm";
import { createResolver, type Resolver, type XY } from "@openmarch/core";
import { refusalText } from "@/test/refusalText";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import { keepFixturesInPageMode } from "@/test/timelineMode";
import { convertPagesToTimeline } from "@/test/convertPages";
import { readTimelineTables } from "@/timeline/timelineRows";
import {
    circleSpots,
    outlineCircle,
    radiusOf,
    type CircleParams,
} from "@/shapes/circle/circleGeometry";
import { circleTool } from "@/shapes/circle/circleTool";
import { boxTool } from "@/shapes/box/boxTool";
import { filesBox } from "@/shapes/box/boxGeometry";
import { withMode } from "@/shapes/distribute/modes";
import type { ToolEnv } from "@/shapes/tool/toolKind";
import { arcTool } from "@/shapes/arc/arcTool";
import { withBend } from "@/shapes/arc/arcGeometry";
import { linePath, type LineParams } from "@/shapes/line/lineGeometry";
import type { ShapeContext } from "@/shapes/types";
import { performRedo, performUndo } from "../history";
import { TimelineWriteError } from "../timelineErrors";
import { moveMarchersInTarget } from "../timelineMoves";
import { editTrailPoints, removeTrail, reverseTrail } from "../timelineTrails";
import {
    readAllShapeRecipes,
    saveShapeRecipeInTransaction,
    type ShapeRecipeRecord,
} from "../shapeRecipes";
import { unlinkShapeWalks } from "../timelineShapeWalk";
import { rippleFormAt, rippleTrail } from "../timelineTrailRipple";
import {
    planRipple,
    rippleFormProblem,
    ripplePreview,
    type RippleForm,
} from "../timelineTrailRipplePlan";
import { ontoLinkOf, ontoTrailsAreTrue } from "../shapeOntoUpkeep";
import { hasShapeWalks, readWalkUpkeepBefore } from "../shapeWalkUpkeep";
import { reported } from "./shapeWalkShow";
import { writePlacementIn } from "@/shapes/tool/shapePlacement";
import {
    startTimelineResolver,
    stopTimelineResolver,
} from "@/timeline/timelineStore";

keepFixturesInPageMode("its tests convert the show themselves");

/**
 * **Onto a shape** (bean council P10, #1208 K15, K16, K18, K22), on the converted `marchersAndPages`
 * show as Ripple in's own tests (`timelineTrailRipple.test.ts`): page 2's box is `[9, 17)`, and
 * marchers 1 to 8 stand in a level line at its start flag, two steps apart. Marchers 1 to 4 are
 * placed on a shape on page 2 (a circle, or an arc), slot k to marcher k + 1, as a placed recipe;
 * then the line ripples onto it, M4 leading. The line walks the shape's own line onto it and is
 * linked to the shape's mark there, so editing the shape carries the trail with it.
 */

const WINDOW = { start: 9, end: 17 };
const IDS = [1, 2, 3, 4];
const ctx: ShapeContext = { stepPx: 1, snapPoint: (p) => p };

const TABLES = [
    schema.timelines,
    schema.timeline_transitions,
    schema.timeline_assignments,
    schema.timeline_slot_destinations,
    schema.timeline_routes,
    schema.timeline_route_sources,
    schema.timeline_shape_recipes,
    schema.timeline_shape_recipe_marchers,
];
const dataOf = async (db: DbConnection) => {
    const out: Record<string, unknown[]> = {};
    for (const table of TABLES)
        out[getTableName(table)] = await db.select().from(table).all();
    return out;
};
const resolverOf = async (db: DbConnection): Promise<Resolver> =>
    createResolver((await readTimelineTables(db)).snapshot);
const near = (a: readonly number[], b: readonly number[], eps = 1e-6) =>
    Math.abs(a[0]! - b[0]!) <= eps && Math.abs(a[1]! - b[1]!) <= eps;
const tuple = (p: { x: number; y: number }): XY => [p.x, p.y];

/** A shape to place the end spots on: its recipe and its spots in slot order */
type Placed = { recipe: ShapeRecipeRecord; at: XY[] };

/** A circle of four at `center`, `interval` apart, turned `rotation` */
const circleOf = (
    center: { x: number; y: number },
    interval: number,
    rotation = 0,
): Placed & { params: CircleParams } => {
    const params = outlineCircle(center, interval, rotation);
    return {
        params,
        recipe: {
            kind: "circle",
            kindVersion: circleTool.shape.version,
            params: { ...params, spots: 4 },
            orderMode: "keep",
            reverse: false,
        },
        at: circleSpots(params, 4).map(tuple),
    };
};

/** An arc of four from `a` to `b`, bent `bend` degrees */
const arcOf = (
    a: { x: number; y: number },
    b: { x: number; y: number },
    bend: number,
): Placed & { params: LineParams } => {
    const params = withBend(
        {
            points: [
                { ...a, tension: 0 },
                { ...b, tension: 0 },
            ],
            spacing: { mode: "fit" },
        },
        bend,
    );
    return {
        params,
        recipe: {
            kind: "arc",
            kindVersion: arcTool.shape.version,
            params: { ...params, spots: 4 },
            orderMode: "keep",
            reverse: false,
        },
        at: arcTool.shape.generate(params, 4, ctx).map(tuple),
    };
};

/** How the shape tools lay a box out */
const env: ToolEnv = {
    stepPx: 1,
    snap: false,
    pull: false,
    constrain: false,
    gridSnap: (p) => p,
    hitRadius: 3,
};

/** A box outline of four (its corners) at `center`, `across` by `deep` */
const boxOf = (
    center: { x: number; y: number },
    across: number,
    deep: number,
): Placed & { edge: XY[] } => {
    const params = withMode(
        boxTool,
        filesBox(2, across, deep, center, 0),
        4,
        "outline",
        env,
    );
    return {
        recipe: {
            kind: boxTool.shape.id,
            kindVersion: boxTool.shape.version,
            params: { ...(params as object), spots: 4 },
            orderMode: "keep",
            reverse: false,
        },
        at: boxTool.shape.generate(params, 4, ctx).map(tuple),
        edge: boxTool.shape.outline(params, 4, ctx)[0]!.slice(0, -1).map(tuple),
    };
};

/** The distance from `p` to the closed polygon `corners` */
function toPolygon(corners: readonly XY[], p: XY): number {
    let best = Infinity;
    corners.forEach((a, i) => {
        const b = corners[(i + 1) % corners.length]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        const t =
            l2 > 0
                ? Math.max(
                      0,
                      Math.min(
                          1,
                          ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2,
                      ),
                  )
                : 0;
        best = Math.min(
            best,
            Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]),
        );
    });
    return best;
}

/** Places `shape` where the move over the window ends: `members[k]` on slot k */
async function place(
    db: DbConnection,
    shape: Placed,
    members: readonly number[] = IDS,
    replaces?: number,
): Promise<number> {
    let shapeKey = -1;
    await moveMarchersInTarget({
        db,
        target: { kind: "range", ...WINDOW },
        moves: members.map((marcherId, k) => ({
            marcherId,
            x: shape.at[k]![0],
            y: shape.at[k]![1],
        })),
        keepUnchanged: true,
        afterWrite: async (tx, beat) => {
            shapeKey = await saveShapeRecipeInTransaction({
                tx,
                beat,
                recipe: shape.recipe,
                members: members.map((marcherId, slot) => ({
                    marcherId,
                    slot,
                    x: shape.at[slot]![0],
                    y: shape.at[slot]![1],
                })),
                ...(replaces === undefined ? {} : { replaces }),
            });
        },
    });
    return shapeKey;
}

/** The show converted; the line's starts and its step */
async function setUp(db: DbConnection) {
    await convertPagesToTimeline(db);
    const r = await resolverOf(db);
    const starts = new Map<number, XY>(
        [1, 2, 3, 4, 5, 6, 7, 8].map((m) => [m, r.positionAt(m, 9) as XY]),
    );
    const step = (starts.get(2)![0] - starts.get(1)![0]) / 2;
    const [x0, y0] = starts.get(1)!;
    return { starts, step, x0, y0 };
}

/** The shape's members where the window ends, in slot order */
async function membersBySlot(db: DbConnection, shapeKey: number) {
    const mark = (await readAllShapeRecipes(db)).find(
        (m) => m.shapeKey === shapeKey && Math.abs(m.beat - 17) < 1e-9,
    )!;
    return [...mark.members]
        .sort((a, b) => a.slot - b.slot)
        .map((m) => m.marcherId);
}

/** The plan the drawing shows for a ripple of the line, read before it's written */
async function planOf(
    db: DbConnection,
    starts: ReadonlyMap<number, XY>,
    at: readonly XY[],
    members: readonly number[] = IDS,
    enter?: number,
) {
    const form = (await rippleFormAt(
        db,
        IDS,
        17,
        new Map(members.map((m, k) => [m, at[k]!])),
    ))!;
    return {
        form,
        plan: planRipple(
            IDS.map((m) => starts.get(m)!),
            form,
            [],
            enter,
        ),
    };
}

const ontoLinks = async (db: DbConnection) =>
    (await db.select().from(schema.timeline_route_sources).all()).flatMap(
        (row) => {
            const link = ontoLinkOf(row.data);
            return link ? [{ routeId: row.route_id, link }] : [];
        },
    );

const transitionOf = async (db: DbConnection, id: number) =>
    (await db
        .select()
        .from(schema.timeline_transitions)
        .where(eq(schema.timeline_transitions.id, id))
        .get())!;

const geometryOf = async (db: DbConnection, routeId: number) =>
    JSON.parse(
        (await db
            .select()
            .from(schema.timeline_routes)
            .where(eq(schema.timeline_routes.id, routeId))
            .get())!.geometry,
    ) as {
        to: XY;
        points: { id: string; at: XY; bulge?: number }[];
    };

/**
 * Whether every member plays on the circle round `center` (radius `r`) once it has reached it:
 * from the count its way passes the entrance on, sampled every quarter count
 */
async function expectOnCircleOnceIn(
    db: DbConnection,
    center: { x: number; y: number },
    r: number,
) {
    const res = await resolverOf(db);
    const trail = (await db
        .select()
        .from(schema.timeline_transitions)
        .where(eq(schema.timeline_transitions.path_style, "follow_the_leader"))
        .get())!;
    const entry = res.ftlEntry(trail.id);
    const entrance = entry.endDist[0]!;
    let checked = 0;
    entry.members.forEach((m, q) => {
        const a = entry.startDist[q]!;
        const e = entry.endDist[q]!;
        for (let b = 9; b <= 17; b += 0.25) {
            const d = a + ((e - a) * (b - 9)) / 8;
            if (d < entrance + 1e-6) continue;
            const [x, y] = res.positionAt(m, b);
            expect(Math.hypot(x - center.x, y - center.y)).toBeCloseTo(r, 6);
            checked++;
        }
    });
    // Everyone but the tail walks some of the circle
    expect(checked).toBeGreaterThan(IDS.length);
}

describeDbTests("Ripple in onto a shape (P10)", (it) => {
    it("K15, K22: onto a circle, entered at the nearest spot and dealt round it in trail order on its own arcs; linked; one undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { starts, step, x0, y0 } = await setUp(db);
        const center = { x: x0 + 20 * step, y: y0 - 12 * step };
        const circle = circleOf(center, 4 * step);
        const shapeKey = await place(db, circle);
        const { form, plan } = await planOf(db, starts, circle.at);
        expect(form.shape).toMatchObject({ shapeKey, closed: true, n: 4 });
        const before = await dataOf(db);

        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        expect(result.marcherIds).toEqual([1, 2, 3, 4]);
        // The tail takes the spot nearest the leader's start; the rest follow round in order
        const nearest = circle.at.reduce((best, p, k) =>
            Math.hypot(p[0] - starts.get(4)![0], p[1] - starts.get(4)![1]) <
            Math.hypot(
                best[0]! - starts.get(4)![0],
                best[1]! - starts.get(4)![1],
            )
                ? p
                : best,
        );
        const r = await resolverOf(db);
        expect(near(r.positionAt(1, 17), nearest, 1e-9)).toBe(true);
        const slotOf = (m: number) =>
            circle.at.findIndex((p) => near(r.positionAt(m, 17), p, 1e-9));
        const slots = IDS.map(slotOf);
        expect(new Set(slots).size).toBe(4);
        const way = (slots[1]! - slots[0]! + 4) % 4 === 1 ? 1 : -1;
        slots.forEach((s, q) =>
            expect(s).toBe((((slots[0]! + q * way) % 4) + 4) % 4),
        );

        // Its members end along the way, which is the circle's own line
        const t = await transitionOf(db, result.transitionId);
        expect(JSON.parse(t.path_params!)).toEqual({
            waypoints: [],
            ends: "along",
        });
        const geometry = await geometryOf(db, result.routeId);
        expect(geometry.points.some((p) => p.bulge !== undefined)).toBe(true);
        expect(near(geometry.to, r.positionAt(4, 17), 1e-9)).toBe(true);
        await expectOnCircleOnceIn(db, center, radiusOf(circle.params, 4));

        // What plays is the drawing's preview, at every quarter count
        for (let b = 9; b <= 17; b += 0.25) {
            const shown = ripplePreview(plan, (b - 9) / 8);
            IDS.forEach((m, q) =>
                expect(near(r.positionAt(m, b), shown[q]!, 1e-9)).toBe(true),
            );
        }

        // Linked to the circle's mark there
        const links = await ontoLinks(db);
        expect(links).toHaveLength(1);
        expect(links[0]).toMatchObject({
            routeId: result.routeId,
            link: {
                shapeKey,
                role: "onto",
                onto: { closed: true, n: 4, kind: "circle", drawn: 0 },
            },
        });
        expect(await ontoTrailsAreTrue(db)).toEqual([]);

        // The circle's mark lists whoever stands on each spot now
        expect(await membersBySlot(db, shapeKey)).toEqual(
            [0, 1, 2, 3].map((s) => IDS[slots.indexOf(s)]!),
        );

        // One undo step
        const after = await dataOf(db);
        await performUndo(db);
        expect(await dataOf(db)).toEqual(before);
        await performRedo(db);
        expect(await dataOf(db)).toEqual(after);
    });

    it("a loop is entered at the spot the drawing finishes on", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { starts, step, x0, y0 } = await setUp(db);
        const circle = circleOf(
            { x: x0 + 20 * step, y: y0 - 12 * step },
            4 * step,
        );
        await place(db, circle);
        // Every spot of a loop is an entrance: here M3's (slot 2), any of them
        for (const enter of [3, 2]) {
            const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [], enter }); // prettier-ignore
            expect(result.takes[0]).toBe(enter);
            const r = await resolverOf(db);
            expect(
                near(r.positionAt(1, 17), circle.at[IDS.indexOf(enter)]!, 1e-9),
            ).toBe(true);
            await performUndo(db);
        }
        // As the drawing shows it
        const { plan } = await planOf(db, starts, circle.at, IDS, 2);
        expect(plan.takes[0]).toBe(2);
    });

    it("K22: resizing, turning or moving the circle where the line ends carries the trail onto it, in the edit's undo step", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const center = { x: x0 + 20 * step, y: y0 - 12 * step };
        const shapeKey = await place(db, circleOf(center, 4 * step));
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        const members = await membersBySlot(db, shapeKey);
        const edits = [
            circleOf(center, 6 * step),
            circleOf(center, 4 * step, 0.6),
            circleOf({ x: center.x + 3 * step, y: center.y - 2 * step }, 4 * step), // prettier-ignore
        ];
        for (const edited of edits) {
            const before = await dataOf(db);
            await place(db, edited, members, shapeKey);
            // The trail's shape part is the edited circle's: everyone walks it onto their spot
            expect(await ontoTrailsAreTrue(db)).toEqual([]);
            expect(await ontoLinks(db)).toHaveLength(1);
            const r = await resolverOf(db);
            members.forEach((m, slot) =>
                expect(near(r.positionAt(m, 17), edited.at[slot]!, 1e-9)).toBe(
                    true,
                ),
            );
            expect(
                (await transitionOf(db, result.transitionId)).path_style,
            ).toBe("follow_the_leader");
            await expectOnCircleOnceIn(
                db,
                edited.params.center,
                radiusOf(edited.params, 4),
            );
            // One undo step takes the edit and the trail's rewrite back together
            await performUndo(db);
            expect(await dataOf(db)).toEqual(before);
        }
    });

    it("K22: onto a box outline, round its corners; made bigger, the trail goes round the bigger box", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const center = { x: x0 + 20 * step, y: y0 - 12 * step };
        const box = boxOf(center, 4 * step, 4 * step);
        const shapeKey = await place(db, box);
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        expect((await ontoLinks(db))[0]!.link.onto.closed).toBe(true);
        const onEdge = async (edge: readonly XY[]) => {
            const r = await resolverOf(db);
            const entry = r.ftlEntry(result.transitionId);
            let walked = 0;
            entry.members.forEach((m, q) => {
                const s = entry.startDist[q]!;
                const e = entry.endDist[q]!;
                for (let beat = 9; beat <= 17; beat += 0.25) {
                    const d = s + ((e - s) * (beat - 9)) / 8;
                    if (d < entry.endDist[0]! + 1e-6) continue;
                    expect(
                        toPolygon(edge, r.positionAt(m, beat) as XY),
                    ).toBeLessThan(1e-6);
                    walked++;
                }
            });
            expect(walked).toBeGreaterThan(IDS.length);
        };
        await onEdge(box.edge);
        const members = await membersBySlot(db, shapeKey);
        const bigger = boxOf(center, 6 * step, 5 * step);
        await place(db, bigger, members, shapeKey);
        expect(await ontoTrailsAreTrue(db)).toEqual([]);
        expect(await ontoLinks(db)).toHaveLength(1);
        const r = await resolverOf(db);
        members.forEach((m, slot) =>
            expect(near(r.positionAt(m, 17), bigger.at[slot]!, 1e-9)).toBe(
                true,
            ),
        );
        await onEdge(bigger.edge);
    });

    it("another form where the line ends (more spots): the trail goes, so its members walk straight; undone together", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const center = { x: x0 + 20 * step, y: y0 - 12 * step };
        const shapeKey = await place(db, circleOf(center, 4 * step));
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        const members = await membersBySlot(db, shapeKey);
        const before = await dataOf(db);
        // M5 joins the circle there: five spots
        const params = outlineCircle(center, 4 * step, 0);
        const five: Placed = {
            recipe: {
                kind: "circle",
                kindVersion: circleTool.shape.version,
                params: { ...params, spots: 5 },
                orderMode: "keep",
                reverse: false,
            },
            at: circleSpots(params, 5).map(tuple),
        };
        await place(db, five, [...members, 5], shapeKey);
        expect((await transitionOf(db, result.transitionId)).path_style).toBe(
            "direct",
        );
        expect(await ontoLinks(db)).toEqual([]);
        const r = await resolverOf(db);
        // Straight from the start to the end spot, on the edited circle
        members.forEach((m, slot) => {
            const from = r.positionAt(m, 9);
            const to = r.positionAt(m, 17);
            expect(near(to, five.at[slot]!, 1e-9)).toBe(true);
            const mid = r.positionAt(m, 13);
            expect(
                near(mid, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], 1e-6),
            ).toBe(true);
        });
        await performUndo(db);
        expect(await dataOf(db)).toEqual(before);
    });

    it("Unlink from shape: the trail plays on as it was, and no longer follows the circle", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const center = { x: x0 + 20 * step, y: y0 - 12 * step };
        const shapeKey = await place(db, circleOf(center, 4 * step));
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        const route = await geometryOf(db, result.routeId);
        const ended = await unlinkShapeWalks({
            db,
            routeIds: [result.routeId],
        });
        expect(ended.map((e) => e.reason)).toEqual(IDS.map(() => "unlinked"));
        expect(await ontoLinks(db)).toEqual([]);
        expect(await geometryOf(db, result.routeId)).toEqual(route);
        // Unlinked twice: nothing to do, no undo step
        expect(
            await unlinkShapeWalks({ db, routeIds: [result.routeId] }),
        ).toEqual([]);
        // The circle edited: the trail stays as drawn
        await place(
            db,
            circleOf(center, 6 * step),
            await membersBySlot(db, shapeKey),
            shapeKey,
        );
        expect((await geometryOf(db, result.routeId)).points).toEqual(
            route.points,
        );
    });

    it("hand edits: the connector's points edited keep the link; the circle's part drawn over ends it, the route kept", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { starts, step, x0, y0 } = await setUp(db);
        const center = { x: x0 + 20 * step, y: y0 - 12 * step };
        const shapeKey = await place(db, circleOf(center, 4 * step));
        const [x4, y4] = starts.get(4)!;
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [{ at: [x4 + 4 * step, y4 - 4 * step] }] }); // prettier-ignore
        expect((await ontoLinks(db))[0]!.link.onto.drawn).toBe(1);
        const points = (await geometryOf(db, result.routeId)).points;
        // A connector point moved, then one more drawn before it: still linked, counted again
        await editTrailPoints({
            db,
            routeId: result.routeId,
            points: [
                { id: points[0]!.id, at: [x4 + 5 * step, y4 - 3 * step] },
                ...points.slice(1),
            ],
        });
        expect((await ontoLinks(db))[0]!.link.onto.drawn).toBe(1);
        const moved = (await geometryOf(db, result.routeId)).points;
        await editTrailPoints({
            db,
            routeId: result.routeId,
            points: [{ at: [x4 + 2 * step, y4 - 1 * step] }, ...moved],
        });
        expect((await ontoLinks(db))[0]!.link.onto.drawn).toBe(2);
        expect(await ontoTrailsAreTrue(db)).toEqual([]);
        // A point of the circle's part dragged off it: drawn over, the route as drawn
        const drawn = (await geometryOf(db, result.routeId)).points;
        const off = drawn.map((p, i) =>
            i === drawn.length - 2
                ? { ...p, at: [p.at[0] + step, p.at[1]] as XY }
                : p,
        );
        await editTrailPoints({ db, routeId: result.routeId, points: off });
        expect(await ontoLinks(db)).toEqual([]);
        const kept = (await geometryOf(db, result.routeId)).points;
        expect(kept.map((p) => p.at)).toEqual(off.map((p) => p.at));
        // So editing the circle doesn't move it
        await place(
            db,
            circleOf(center, 6 * step),
            await membersBySlot(db, shapeKey),
            shapeKey,
        );
        expect((await geometryOf(db, result.routeId)).points).toEqual(kept);
    });

    it("K18: Remove trail keeps the dealt spots; Reverse is off for a line rippled onto a shape", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        await place(
            db,
            circleOf({ x: x0 + 20 * step, y: y0 - 12 * step }, 4 * step),
        );
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        let r = await resolverOf(db);
        const dealt = IDS.map((m) => r.positionAt(m, 17));
        const before = await dataOf(db);
        const error = await reverseTrail({ db, routeId: result.routeId }).catch(
            (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(TimelineWriteError);
        expect(refusalText(error)).toMatch(/rippled onto a shape/);
        expect(await dataOf(db)).toEqual(before);
        await removeTrail({ db, routeId: result.routeId });
        r = await resolverOf(db);
        IDS.forEach((m, q) =>
            expect(near(r.positionAt(m, 17), dealt[q]!, 1e-9)).toBe(true),
        );
        expect(await ontoLinks(db)).toEqual([]);
    });

    it("K16: onto an arc, entered at its near end and walked along the arc itself; reshaped, the trail follows", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const a = { x: x0 + 14 * step, y: y0 - 12 * step };
        const b = { x: x0 + 26 * step, y: y0 - 12 * step };
        const arc = arcOf(a, b, 120);
        const shapeKey = await place(db, arc);
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        expect(await ontoLinks(db)).toHaveLength(1);
        expect((await ontoLinks(db))[0]!.link.onto.closed).toBe(false);
        const r = await resolverOf(db);
        // The near end is slot 0's (the arc's first point, nearer the leader): the tail takes it
        expect(near(r.positionAt(1, 17), arc.at[0]!, 1e-9)).toBe(true);
        expect(near(r.positionAt(4, 17), arc.at[3]!, 1e-9)).toBe(true);
        // Each walks the arc itself once on it, not a chord between spots
        const path = linePath(arc.params);
        const offArc = (p: XY) => {
            const s = path.project({ x: p[0], y: p[1] });
            const q = path.at(s);
            return Math.hypot(q.x - p[0], q.y - p[1]);
        };
        const entry = r.ftlEntry(result.transitionId);
        let walked = 0;
        entry.members.forEach((m, q) => {
            const s = entry.startDist[q]!;
            const e = entry.endDist[q]!;
            for (let beat = 9; beat <= 17; beat += 0.25) {
                const d = s + ((e - s) * (beat - 9)) / 8;
                if (d < entry.endDist[0]! + 1e-6) continue;
                expect(offArc(r.positionAt(m, beat))).toBeLessThan(1e-3);
                walked++;
            }
        });
        expect(walked).toBeGreaterThan(IDS.length);
        // Bent further: the trail walks the new arc onto the new spots
        const members = await membersBySlot(db, shapeKey);
        const bent = arcOf(a, b, 200);
        await place(db, bent, members, shapeKey);
        expect(await ontoTrailsAreTrue(db)).toEqual([]);
        const r2 = await resolverOf(db);
        members.forEach((m, slot) =>
            expect(near(r2.positionAt(m, 17), bent.at[slot]!, 1e-9)).toBe(true),
        );
    });

    it("only a shape's own members on its spots ride its line: anyone else, or someone off a spot, is dealt spot to spot as before", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const a = { x: x0 + 14 * step, y: y0 - 12 * step };
        const b = { x: x0 + 26 * step, y: y0 - 12 * step };
        // Five on the arc, four ripple in
        const arc5: Placed = (() => {
            const p = withBend(
                {
                    points: [
                        { ...a, tension: 0 },
                        { ...b, tension: 0 },
                    ],
                    spacing: { mode: "fit" },
                },
                60,
            );
            return {
                recipe: {
                    kind: "arc",
                    kindVersion: arcTool.shape.version,
                    params: { ...p, spots: 5 },
                    orderMode: "keep",
                    reverse: false,
                },
                at: arcTool.shape.generate(p, 5, ctx).map(tuple),
            };
        })();
        await place(db, arc5, [...IDS, 5]);
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        expect(await ontoLinks(db)).toEqual([]);
        expect(
            JSON.parse(
                (await transitionOf(db, result.transitionId)).path_params!,
            ),
        ).toEqual({ waypoints: [] });
    });
});

/** Whether each of `members` ends on `at`'s spot by slot, walking straight from where it starts */
async function expectStraightTo(
    db: DbConnection,
    members: readonly number[],
    at: readonly XY[],
) {
    const r = await resolverOf(db);
    members.forEach((m, slot) => {
        const from = r.positionAt(m, 9);
        const to = r.positionAt(m, 17);
        expect(near(to, at[slot]!, 1e-9)).toBe(true);
        expect(
            near(
                r.positionAt(m, 13),
                [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2],
                1e-6,
            ),
        ).toBe(true);
    });
}

describeDbTests("Ripple in onto a shape: the review's fixes (P10b)", (it) => {
    it("R1: two members swapped on the shape where the line ends: out of trail order, the trail goes and they walk straight; undone together", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const center = { x: x0 + 20 * step, y: y0 - 12 * step };
        const circle = circleOf(center, 4 * step);
        const shapeKey = await place(db, circle);
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        const members = await membersBySlot(db, shapeKey);
        const before = await dataOf(db);
        const swapped = [members[1]!, members[0]!, members[2]!, members[3]!];
        await place(db, circle, swapped, shapeKey);
        // Kept, it bunched two of them up 0.0002 steps apart at the trail's end
        expect((await transitionOf(db, result.transitionId)).path_style).toBe(
            "direct",
        );
        expect(await ontoLinks(db)).toEqual([]);
        await expectStraightTo(db, swapped, circle.at);
        await performUndo(db);
        expect(await dataOf(db)).toEqual(before);
        await performRedo(db);
        expect((await transitionOf(db, result.transitionId)).path_style).toBe(
            "direct",
        );
    });

    it("R1: Who goes where, By hand, writes the same re-deal: the trail goes", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const circle = circleOf(
            { x: x0 + 20 * step, y: y0 - 12 * step },
            4 * step,
        );
        const shapeKey = await place(db, circle);
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        const members = await membersBySlot(db, shapeKey);
        const stored = (await readAllShapeRecipes(db)).find(
            (r) => r.shapeKey === shapeKey && Math.abs(r.beat - 17) < 1e-9,
        )!;
        // As the shape's editor saves a pick by hand (`commitBox`): the members on their new
        // slots, the recipe By hand, through the placement write
        const swapped = [members[0]!, members[2]!, members[1]!, members[3]!];
        // The placement write reads the timeline as the editor has it loaded
        await startTimelineResolver(db);
        await writePlacementIn(
            {
                recipe: { ...circle.recipe, orderMode: "hand" },
                members: swapped.map((marcherId, slot) => ({
                    marcherId,
                    slot,
                    x: circle.at[slot]![0],
                    y: circle.at[slot]![1],
                })),
                replaces: { id: stored.id, beat: stored.beat, shapeKey },
            },
            {
                database: db,
                plan: {
                    ok: true,
                    target: { kind: "range", ...WINDOW },
                    beat: 17,
                },
                quiet: true,
            },
        );
        stopTimelineResolver();
        expect(await membersBySlot(db, shapeKey)).toEqual(swapped);
        expect((await transitionOf(db, result.transitionId)).path_style).toBe(
            "direct",
        );
        expect(await ontoLinks(db)).toEqual([]);
    });

    it("R1: two members trading end spots by a plain move is read as it plays: the trail goes", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const circle = circleOf(
            { x: x0 + 20 * step, y: y0 - 12 * step },
            4 * step,
        );
        const shapeKey = await place(db, circle);
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        const [a, b] = await membersBySlot(db, shapeKey);
        await moveMarchersInTarget({
            db,
            target: { kind: "range", ...WINDOW },
            moves: [
                { marcherId: a!, x: circle.at[1]![0], y: circle.at[1]![1] },
                { marcherId: b!, x: circle.at[0]![0], y: circle.at[0]![1] },
            ],
            keepUnchanged: true,
        });
        expect((await transitionOf(db, result.transitionId)).path_style).toBe(
            "direct",
        );
        expect(await ontoLinks(db)).toEqual([]);
    });

    it("R1: a member dragged off the shape leaves the trail: the rest, still in trail order, stay linked", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const circle = circleOf(
            { x: x0 + 20 * step, y: y0 - 12 * step },
            4 * step,
        );
        const shapeKey = await place(db, circle);
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        const route = await geometryOf(db, result.routeId);
        const [, second] = await membersBySlot(db, shapeKey);
        const [x, y] = (await resolverOf(db)).positionAt(second!, 17);
        await moveMarchersInTarget({
            db,
            target: { kind: "range", ...WINDOW },
            moves: [{ marcherId: second!, x: x + 3 * step, y: y + 5 * step }],
            keepUnchanged: true,
        });
        expect((await transitionOf(db, result.transitionId)).path_style).toBe(
            "follow_the_leader",
        );
        expect(await trailLineOf(db, result.transitionId)).toEqual(
            IDS.filter((m) => m !== second),
        );
        expect(await ontoLinks(db)).toHaveLength(1);
        expect(await geometryOf(db, result.routeId)).toEqual(route);
        expect(await ontoTrailsAreTrue(db)).toEqual([]);
        await expectWalksStraight(db, second!);
    });

    it("R2: the end mark made the form the start mark is: the trail goes, and the turn's riders are laid in that edit, as with no trail", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const c9 = circleOf(
            { x: x0 + 3 * step, y: y0 - 6 * step },
            4 * step,
            0,
        );
        const b17 = boxOf(
            { x: x0 + 17 * step, y: y0 - 18 * step },
            4 * step,
            4 * step,
        );
        const c17 = circleOf(
            { x: x0 + 17 * step, y: y0 - 18 * step },
            4 * step,
            1.0,
        );
        let shapeKey = -1;
        const membersAt = (shape: Placed, members: readonly number[]) =>
            members.map((marcherId, slot) => ({
                marcherId,
                slot,
                x: shape.at[slot]![0],
                y: shape.at[slot]![1],
            }));
        await moveMarchersInTarget({
            db,
            target: { kind: "range", start: 1, end: 9 },
            moves: IDS.map((marcherId, k) => ({ marcherId, x: c9.at[k]![0], y: c9.at[k]![1] })), // prettier-ignore
            keepUnchanged: true,
            afterWrite: async (tx, beat) => {
                shapeKey = await saveShapeRecipeInTransaction({
                    tx,
                    beat,
                    recipe: c9.recipe,
                    members: membersAt(c9, IDS),
                });
            },
        });
        const saveAt17 = (shape: Placed, members: readonly number[]) =>
            moveMarchersInTarget({
                db,
                target: { kind: "range", ...WINDOW },
                moves: members.map((marcherId, k) => ({ marcherId, x: shape.at[k]![0], y: shape.at[k]![1] })), // prettier-ignore
                keepUnchanged: true,
                afterWrite: async (tx, beat) => {
                    await saveShapeRecipeInTransaction({
                        tx,
                        beat,
                        recipe: shape.recipe,
                        members: membersAt(shape, members),
                        shapeKey,
                    });
                },
            });
        // The same shape is a box outline where the move ends; the line ripples onto it
        await saveAt17(b17, IDS);
        await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [], enter: 1 }); // prettier-ignore
        const members = await membersBySlot(db, shapeKey);
        expect(members).toEqual(IDS);
        // The box becomes the circle it is where the move starts: another form for the trail (it
        // goes), and a turning pair of marks for the shape (#355), whichever upkeep runs first
        await saveAt17(c17, members);
        const roles = (
            await db.select().from(schema.timeline_route_sources).all()
        ).map((row) => (JSON.parse(row.data!) as { role: string }).role);
        expect(roles).toEqual(["blend", "blend", "blend", "blend"]);
    });

    it("its link is its own (role onto): nothing that reads walks round a shape sees it", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        await place(
            db,
            circleOf({ x: x0 + 20 * step, y: y0 - 12 * step }, 4 * step),
        );
        await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        expect(await ontoLinks(db)).toHaveLength(1);
        expect(await hasShapeWalks(db)).toBe(false);
        expect(await readWalkUpkeepBefore(db)).toBeNull();
    });

    it("unlinked, Reverse is still off with a reason that fits a rippled line", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        await place(
            db,
            circleOf({ x: x0 + 20 * step, y: y0 - 12 * step }, 4 * step),
        );
        const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
        await unlinkShapeWalks({ db, routeIds: [result.routeId] });
        const error = await reverseTrail({ db, routeId: result.routeId }).catch(
            (e: unknown) => e,
        );
        expect(refusalText(error)).toMatch(/rippled onto a shape/);
    });

    it("a loop of spots that isn't one placed shape is refused with what to do instead", async ({
        db,
        marchersAndPages: _,
    }) => {
        const { step, x0, y0 } = await setUp(db);
        const circle = circleOf(
            { x: x0 + 20 * step, y: y0 - 12 * step },
            4 * step,
        );
        // The circle's spots, but plain: no shape placed
        await moveMarchersInTarget({
            db,
            target: { kind: "range", ...WINDOW },
            moves: IDS.map((marcherId, k) => ({ marcherId, x: circle.at[k]![0], y: circle.at[k]![1] })), // prettier-ignore
            keepUnchanged: true,
        });
        const error = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }).catch((e: unknown) => e); // prettier-ignore
        expect(refusalText(error)).toMatch(/as one shape/);
    });
});

/** Who walks the trail of move `transitionId` now, by id */
async function trailLineOf(
    db: DbConnection,
    transitionId: number,
): Promise<number[]> {
    const A = schema.timeline_assignments;
    const rows = await db
        .selectDistinct({ id: A.marcher_id })
        .from(A)
        .where(eq(A.transition_id, transitionId))
        .orderBy(A.marcher_id)
        .all();
    return rows.map((r) => r.id);
}

/** Whether marcher `m` walks straight from where it starts to where it ends over the window */
async function expectWalksStraight(db: DbConnection, m: number) {
    const r = await resolverOf(db);
    const from = r.positionAt(m, 9);
    const to = r.positionAt(m, 17);
    for (let b = 9; b <= 17; b += 0.25) {
        const p = (b - 9) / 8;
        expect(
            near(
                r.positionAt(m, b),
                [
                    from[0] + (to[0] - from[0]) * p,
                    from[1] + (to[1] - from[1]) * p,
                ],
                1e-6,
            ),
        ).toBe(true);
    }
}

/** Marcher `m`'s own move over the window: its transition there */
async function ownTransitionOf(db: DbConnection, m: number) {
    const A = schema.timeline_assignments;
    const rows = await db
        .select({ transitionId: A.transition_id })
        .from(A)
        .where(eq(A.marcher_id, m))
        .all();
    const all = await Promise.all(
        rows.map((row) => transitionOf(db, row.transitionId)),
    );
    return all.find((t) => t.start_beat === 9 && t.end_beat === 17)!;
}

/** Where `ids` play at every quarter count of the window */
async function playOf(db: DbConnection, ids: readonly number[]) {
    const r = await resolverOf(db);
    const out: XY[] = [];
    for (let b = 9; b <= 17; b += 0.25)
        for (const m of ids) out.push(r.positionAt(m, b) as XY);
    return out;
}

/** The end spot of `m` moved `far` steps toward `degrees`, as an Expert move over the window */
async function dragEndOff(
    db: DbConnection,
    moves: readonly { m: number; degrees: number; far: number }[],
    step: number,
): Promise<Map<number, XY>> {
    const r = await resolverOf(db);
    const to = new Map<number, XY>();
    for (const { m, degrees, far } of moves) {
        const [x, y] = r.positionAt(m, 17);
        const a = (degrees * Math.PI) / 180;
        to.set(m, [x + Math.cos(a) * far * step, y + Math.sin(a) * far * step]);
    }
    await moveMarchersInTarget({
        db,
        target: { kind: "range", ...WINDOW },
        moves: [...to].map(([marcherId, [x, y]]) => ({ marcherId, x, y })),
        keepUnchanged: true,
    });
    return to;
}

describeDbTests(
    "Ripple in onto a shape: a member dragged off (N12, N14)",
    (it) => {
        /** The two shapes of the re-check: the circle (N12) and a placed arc (N14) */
        const shapes = (step: number, x0: number, y0: number) => ({
            circle: circleOf(
                { x: x0 + 20 * step, y: y0 - 12 * step },
                4 * step,
            ),
            arc: arcOf(
                { x: x0 + 14 * step, y: y0 - 12 * step },
                { x: x0 + 26 * step, y: y0 - 12 * step },
                120,
            ),
        });

        for (const [kind, degrees, far] of [
            ["circle", 0, 3],
            ["arc", 0, 6],
        ] as const)
            it(`${kind === "circle" ? "N12" : "N14"}: M1's end spot moved ${far} steps off the ${kind} leaves the trail and walks straight to it; the rest keep following, true; one undo step`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { step, x0, y0 } = await setUp(db);
                const shape = shapes(step, x0, y0)[kind];
                const shapeKey = await place(db, shape);
                const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
                const route = await geometryOf(db, result.routeId);
                const trail = await transitionOf(db, result.transitionId);
                const rest = [2, 3, 4];
                const played = await playOf(db, rest);
                const before = await dataOf(db);

                let to = new Map<number, XY>();
                const report = await reported(async () => {
                    to = await dragEndOff(db, [{ m: 1, degrees, far }], step);
                });

                // The link ends for M1 only
                expect(report.ended).toEqual([
                    { shapeKey, marcherId: 1, reason: "offSpot" },
                ]);
                // M1 walks straight to its spot, in a move of its own over the same counts: no
                // trail, nothing following the shape
                const r = await resolverOf(db);
                expect(near(r.positionAt(1, 17), to.get(1)!, 1e-9)).toBe(true);
                await expectWalksStraight(db, 1);
                const own = await ownTransitionOf(db, 1);
                expect(own).toMatchObject({
                    path_style: "direct",
                    route_id: null,
                    timeline_id: trail.timeline_id,
                });
                // The rest keep following: the trail, its link and its route as they were, true,
                // and they play as they did
                expect(
                    (await transitionOf(db, result.transitionId)).path_style,
                ).toBe("follow_the_leader");
                expect(await trailLineOf(db, result.transitionId)).toEqual(
                    rest,
                );
                expect(await ontoLinks(db)).toHaveLength(1);
                expect(await geometryOf(db, result.routeId)).toEqual(route);
                expect(await ontoTrailsAreTrue(db)).toEqual([]);
                const now = await playOf(db, rest);
                now.forEach((p, i) =>
                    expect(near(p, played[i]!, 1e-6)).toBe(true),
                );

                // One undo step, table-exact both ways
                const after = await dataOf(db);
                await performUndo(db);
                expect(await dataOf(db)).toEqual(before);
                await performRedo(db);
                expect(await dataOf(db)).toEqual(after);
            });

        for (const kind of ["circle", "arc"] as const)
            it(`every member dragged off the ${kind}, eight ways, 3 and 6 steps: only it leaves, the rest stay linked and true; undone exactly`, async ({
                db,
                marchersAndPages: _,
            }) => {
                const { step, x0, y0 } = await setUp(db);
                const shapeKey = await place(db, shapes(step, x0, y0)[kind]);
                const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
                const base = await dataOf(db);
                let drags = 0;
                for (const m of IDS)
                    for (let k = 0; k < 8; k++)
                        for (const far of [3, 6]) {
                            const report = await reported(() =>
                                dragEndOff(
                                    db,
                                    [{ m, degrees: k * 45, far }],
                                    step,
                                ),
                            );
                            expect(report.ended).toEqual([
                                { shapeKey, marcherId: m, reason: "offSpot" },
                            ]);
                            expect(
                                await trailLineOf(db, result.transitionId),
                            ).toEqual(IDS.filter((x) => x !== m));
                            expect(await ontoLinks(db)).toHaveLength(1);
                            expect(await ontoTrailsAreTrue(db)).toEqual([]);
                            await expectWalksStraight(db, m);
                            await performUndo(db);
                            expect(await dataOf(db)).toEqual(base);
                            drags++;
                        }
                expect(drags).toBe(64);
            });

        it("two dragged off in one edit both leave; everyone dragged off, the trail goes and they all walk straight", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { step, x0, y0 } = await setUp(db);
            const shapeKey = await place(db, shapes(step, x0, y0).circle);
            const result = await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
            const base = await dataOf(db);

            const two = await reported(() =>
                dragEndOff(
                    db,
                    [
                        { m: 1, degrees: 90, far: 3 },
                        { m: 3, degrees: 0, far: 3 },
                    ],
                    step,
                ),
            );
            expect(two.ended).toEqual([
                { shapeKey, marcherId: 1, reason: "offSpot" },
                { shapeKey, marcherId: 3, reason: "offSpot" },
            ]);
            expect(await trailLineOf(db, result.transitionId)).toEqual([2, 4]);
            expect(await ontoLinks(db)).toHaveLength(1);
            expect(await ontoTrailsAreTrue(db)).toEqual([]);
            await performUndo(db);
            expect(await dataOf(db)).toEqual(base);

            const all = await reported(() =>
                dragEndOff(
                    db,
                    IDS.map((m) => ({ m, degrees: 90, far: 3 })),
                    step,
                ),
            );
            expect(all.ended).toEqual(
                IDS.map((m) => ({ shapeKey, marcherId: m, reason: "offSpot" })),
            );
            expect(
                (await transitionOf(db, result.transitionId)).path_style,
            ).toBe("direct");
            expect(await ontoLinks(db)).toEqual([]);
            for (const m of IDS) await expectWalksStraight(db, m);
            const after = await dataOf(db);
            await performUndo(db);
            expect(await dataOf(db)).toEqual(base);
            await performRedo(db);
            expect(await dataOf(db)).toEqual(after);
        });

        it("Basic: an end spot on the shape still can't be moved there; nothing changes", async ({
            db,
            marchersAndPages: _,
        }) => {
            const { step, x0, y0 } = await setUp(db);
            await place(db, shapes(step, x0, y0).circle);
            await rippleTrail({ db, window: WINDOW, marcherIds: IDS, leaderId: 4, points: [] }); // prettier-ignore
            const base = await dataOf(db);
            const [x, y] = (await resolverOf(db)).positionAt(1, 17);
            const error = await moveMarchersInTarget({
                db,
                target: { kind: "point", beat: 17, box: { start: 9, end: 17 } },
                moves: [{ marcherId: 1, x: x + 3 * step, y }],
                keepUnchanged: true,
            }).catch((e: unknown) => e);
            expect(refusalText(error)).toBeTruthy();
            expect(await dataOf(db)).toEqual(base);
            expect(await ontoTrailsAreTrue(db)).toEqual([]);
        });
    },
);

describe("Ripple in onto a shape: the plan (P10b)", () => {
    const params = outlineCircle({ x: 0, y: 0 }, 2, 0);
    const line = circleTool.loop!(params, 6)!;
    const spot = (slot: number): XY => {
        const p = slot === 0 ? line.start : line.legs.find((l) => l.slot === slot)!.at; // prettier-ignore
        return [p.x, p.y];
    };

    plainIt(
        "two members on a loop with empty spots go round the way the drawing heads, the short way",
        () => {
            // On slots 0 and 4 of six; the line arrives at slot 0 heading on toward slot 5
            const form: RippleForm = {
                ids: [10, 20],
                spots: [spot(0), spot(4)],
                shape: { shapeKey: 1, kind: "circle", n: 6, closed: true, line, slots: [0, 4] }, // prettier-ignore
            };
            const [p0, p5] = [spot(0), spot(5)];
            const d = [p5[0] - p0[0], p5[1] - p0[1]];
            const at: XY = [p0[0] - 3 * d[0], p0[1] - 3 * d[1]];
            const tail: XY = [at[0] - 2 * d[0], at[1] - 2 * d[1]];
            const plan = planRipple([tail, at], form, [], 10)!;
            expect(plan.onto).toMatchObject({ from: 0, to: 4, way: -1 });
            expect(plan.takes).toEqual([10, 20]);
        },
    );

    plainIt("a placed shape's spots stacked on one place are no form", () => {
        const here: XY = [5, 5];
        expect(
            rippleFormProblem([here, here, here], [[0, 0], [2, 0], [4, 0]], { placed: true }), // prettier-ignore
        ).not.toBeNull();
    });
});
