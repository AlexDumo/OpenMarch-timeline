import { expect } from "vitest";
import type { DbConnection } from "@/test/base";
import { boxTool } from "@/shapes/box/boxTool";
import { filesBox } from "@/shapes/box/boxGeometry";
import { circleTool } from "@/shapes/circle/circleTool";
import { outlineCircle } from "@/shapes/circle/circleGeometry";
import { arcTool } from "@/shapes/arc/arcTool";
import { withBend, withEnds, withStretch } from "@/shapes/arc/arcGeometry";
import { lineTool } from "@/shapes/line/lineTool";
import { SMOOTH, type LineParams } from "@/shapes/line/lineGeometry";
import { DEFAULT_PIVOT } from "@/shapes/frame/frame";
import { turnShape } from "@/shapes/frame/gestures";
import { withDrawnTurn } from "@/shapes/frame/drawnTurn";
import type { AnyToolKind, ToolEnv } from "@/shapes/tool/toolKind";
import type { ShapeContext, XY } from "@/shapes/types";
import {
    readShapeMarks,
    saveShapeRecipeInTransaction,
    type ShapeRecipeRecord,
} from "../shapeRecipes";
import { deleteMarchers } from "../marcher";
import { walksAreTrue } from "../shapeWalkUpkeep";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "../timelineMoves";
import { slideShapeRound, walkShapeRound } from "../timelineShapeWalk";
import { moves, resolverOf } from "./shapeWalkShow";

/**
 * A small show with one of everything the bean run built (bean council P10), on the
 * `marchersAndPages` fixture (its 54 first marchers; the rest are deleted), written through the
 * app's own writers. Each kind has its own members, placed at the end of the show's first move
 * (page 2) and moving over its second (page 2 to page 3):
 *
 * - **turningBox** (#355, P4): a filled 4 × 2 box turned a quarter on page 3. Its members ride a
 *   frame.
 * - **circleWalk** (#1208, P5): twelve on a circle, walked 3 spots round it. Static exact arcs.
 * - **curveSlide** (D7, P7): ten on a smooth closed line, slid 4 spots round it with the Follow
 *   tool's slide. Static exact path along the curve, in fitted arcs.
 * - **bean** (#1174, P8): twelve on a circle walked 3 round it while the circle turns a quarter
 *   (the designer's mark on page 3). The walk rides a frame.
 * - **stretchedBean** (P8): twelve on a closed round arc walked 3 round it while it stretches into
 *   an oval on page 3. The walk rides a frame with a stretch.
 */

export const BEAN_KINDS = [
    "turningBox",
    "circleWalk",
    "curveSlide",
    "bean",
    "stretchedBean",
] as const;
export type BeanKind = (typeof BEAN_KINDS)[number];

const env: ToolEnv = {
    stepPx: 10,
    snap: false,
    pull: false,
    constrain: false,
    gridSnap: (p) => p,
    hitRadius: 3,
};
const NO_CONTEXT: ShapeContext = { stepPx: 1, snapPoint: (p) => p };
const QUARTER = Math.PI / 2;

const recipeOf = (
    kind: AnyToolKind,
    params: unknown,
    n: number,
): ShapeRecipeRecord => ({
    kind: kind.shape.id,
    kindVersion: kind.shape.version,
    params: { ...(params as object), spots: n },
    orderMode: "keep",
    reverse: false,
});

/** The spots `kind` lays `params` out on for `n` members, in slot order */
const spotsOf = (kind: AnyToolKind, params: unknown, n: number): XY[] =>
    kind.shape
        .generate(params as never, n, NO_CONTEXT)
        .map((s) => ({ x: s.x, y: s.y }));

/**
 * A mark of a shape as the app writes an edit of it where it's placed: `members` moved onto the
 * spots of `params` (member `i` on slot `(i + slide) mod n`) and the recipe saved there in one
 * edit, as a new shape or over the shape's mark there (`shapeKey`). The shape's key.
 */
async function writeMark(
    db: DbConnection,
    target: TimelineEditTarget,
    beat: number,
    kind: AnyToolKind,
    params: unknown,
    members: readonly number[],
    { shapeKey, slide = 0 }: { shapeKey?: number; slide?: number } = {},
): Promise<number> {
    const n = members.length;
    const at = spotsOf(kind, params, n);
    const slotOf = (i: number) => (((i + slide) % n) + n) % n;
    const there =
        shapeKey === undefined
            ? undefined
            : (await readShapeMarks(db, [shapeKey])).find(
                  (m) => Math.abs(m.beat - beat) < 1e-9,
              );
    let key = shapeKey ?? -1;
    await moveMarchersInTarget({
        db,
        target,
        moves: members.map((marcherId, i) => ({
            marcherId,
            x: at[slotOf(i)]!.x,
            y: at[slotOf(i)]!.y,
        })),
        keepUnchanged: true,
        afterWrite: async (tx, at2) => {
            key = await saveShapeRecipeInTransaction({
                tx,
                beat: at2,
                recipe: recipeOf(kind, params, n),
                ...(shapeKey === undefined ? {} : { shapeKey }),
                ...(there ? { replaces: there.id } : {}),
                members: members.map((marcherId, i) => ({
                    marcherId,
                    slot: slotOf(i),
                    x: at[slotOf(i)]!.x,
                    y: at[slotOf(i)]!.y,
                })),
            });
        },
    });
    return key;
}

/** A closed round arc of twelve through two points 120 field units apart, centered on `center` */
const roundArc = (center: XY): LineParams =>
    withEnds(
        withBend(
            {
                points: [
                    { x: center.x - 60, y: center.y, tension: 0 },
                    { x: center.x + 60, y: center.y, tension: 0 },
                ],
                spacing: { mode: "fit" },
            },
            200,
        ),
        "circle",
    );

/** A smooth closed curve, a rounded kidney, through five points round `center` */
const closedCurve = (c: XY): LineParams => ({
    points: [
        { x: c.x - 100, y: c.y - 40, tension: SMOOTH },
        { x: c.x + 20, y: c.y - 80, tension: SMOOTH },
        { x: c.x + 110, y: c.y - 10, tension: SMOOTH },
        { x: c.x + 40, y: c.y + 80, tension: SMOOTH },
        { x: c.x - 80, y: c.y + 60, tension: SMOOTH },
    ],
    closed: true,
    spacing: { mode: "fit" },
});

/** Each kind's members, by marcher id */
export type BeanRunMembers = Record<BeanKind, readonly number[]>;

/** Each kind's start and end count: the show's second move */
export interface BeanRunShow {
    members: BeanRunMembers;
    shapeKeys: Record<BeanKind, number>;
    start: number;
    end: number;
}

/** How a kind is built: the shape placed, the walk round it, and the designer's mark where it ends */
interface KindPlan {
    readonly tool: AnyToolKind;
    readonly placed: unknown;
    /** Spots round, as a walk round the shape (`walkShapeRound`) or the Follow tool's slide */
    readonly walk?: { readonly spots: number; readonly as: "walk" | "slide" };
    /** The shape where the move ends, each member `walk.spots` on (0 with no walk) */
    readonly end?: unknown;
}

const box = filesBox(4, 45, 45, { x: 300, y: 350 }, 0);
const round = roundArc({ x: 1300, y: 350 });
const PLANS: Record<BeanKind, KindPlan> = {
    // Placed on page 2, turned a quarter about its center on page 3
    turningBox: {
        tool: boxTool,
        placed: box,
        end: withDrawnTurn(
            turnShape(boxTool, box, 8, QUARTER, DEFAULT_PIVOT, env),
            QUARTER,
        ),
    },
    // 3 spots round over page 3
    circleWalk: {
        tool: circleTool,
        placed: outlineCircle({ x: 550, y: 350 }, 60, 0),
        walk: { spots: 3, as: "walk" },
    },
    // Slid 4 spots round a smooth closed curve
    curveSlide: {
        tool: lineTool,
        placed: closedCurve({ x: 800, y: 350 }),
        walk: { spots: 4, as: "slide" },
    },
    // A circle walked 3 round while it turns a quarter (3 spots' angle)
    bean: {
        tool: circleTool,
        placed: outlineCircle({ x: 1050, y: 350 }, 60, 0),
        walk: { spots: 3, as: "walk" },
        end: withDrawnTurn(
            outlineCircle({ x: 1050, y: 350 }, 60, QUARTER),
            QUARTER,
        ),
    },
    // A closed round arc walked 3 round while it stretches into an oval
    stretchedBean: {
        tool: arcTool,
        placed: round,
        walk: { spots: 3, as: "walk" },
        end: withStretch(round, 1.6),
    },
};

const SIZES: Record<BeanKind, number> = {
    turningBox: 8,
    circleWalk: 12,
    curveSlide: 10,
    bean: 12,
    stretchedBean: 12,
};

/** Builds the show (see the file's comment) in `db`, the `marchersAndPages` fixture */
export async function buildBeanRunShow(db: DbConnection): Promise<BeanRunShow> {
    const { a, b } = await moves(db);
    const placeAt: TimelineEditTarget = {
        kind: "range",
        start: a.start_beat,
        end: a.end_beat,
    };
    const walkOver: TimelineEditTarget = {
        kind: "range",
        start: b.start_beat,
        end: b.end_beat,
    };
    const ids = (await resolverOf(db)).marcherIds();
    let next = 0;
    const members = Object.fromEntries(
        BEAN_KINDS.map((kind) => [
            kind,
            ids.slice(next, (next += SIZES[kind])),
        ]),
    ) as BeanRunMembers;
    expect(next).toBeLessThanOrEqual(ids.length);
    // Nobody else: a small show
    await deleteMarchers({ db, marcherIds: new Set(ids.slice(next)) });

    const shapeKeys = {} as Record<BeanKind, number>;
    for (const kind of BEAN_KINDS) {
        const plan = PLANS[kind];
        const shapeKey = await writeMark(
            db,
            placeAt,
            a.end_beat,
            plan.tool,
            plan.placed,
            members[kind],
        );
        shapeKeys[kind] = shapeKey;
        if (plan.walk) {
            const write =
                plan.walk.as === "walk" ? walkShapeRound : slideShapeRound;
            await write({
                db,
                target: walkOver,
                shapeKey,
                spots: plan.walk.spots,
            });
        }
        if (plan.end !== undefined)
            await writeMark(
                db,
                walkOver,
                b.end_beat,
                plan.tool,
                plan.end,
                members[kind],
                { shapeKey, slide: plan.walk?.spots ?? 0 },
            );
    }

    expect(await walksAreTrue(db)).toEqual([]);
    return { members, shapeKeys, start: b.start_beat, end: b.end_beat };
}
