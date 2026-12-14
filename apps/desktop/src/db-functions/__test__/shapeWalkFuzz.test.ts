import { expect } from "vitest";
import * as fc from "fast-check";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { DbConnection, describeDbTests, schema } from "@/test/base";
import {
    circleSpots,
    outlineCircle,
    type CircleParams,
} from "@/shapes/circle/circleGeometry";
import { boxTool } from "@/shapes/box/boxTool";
import { filesBox } from "@/shapes/box/boxGeometry";
import { withMode } from "@/shapes/distribute/modes";
import type { ToolEnv } from "@/shapes/tool/toolKind";
import { UNGROUPED_RECIPE } from "@/shapes/placed/ungroupShape";
import { deleteCounts, insertCounts } from "@/tempo/tempoWrites";
import { readShowTiming } from "@/timeline/showTiming";
import { readPageGrid } from "../timelinePageGrid";
import { performRedo, performUndo, transactionWithHistory } from "../history";
import { deleteMarchers } from "../marcher";
import { deletePagesWithMoves } from "../pageDelete";
import {
    deleteShapeRecipeInTransaction,
    saveShapeRecipeInTransaction,
} from "../shapeRecipes";
import {
    isWalkRouteSql,
    loopOf,
    markInForce,
    marksOf,
    ownMarkAt,
    ownsEndSpots,
    walksAreTrue,
    type WalkUpkeep,
} from "../shapeWalkUpkeep";
import { shapeTurnState, shapeTurnsOutOfTrue } from "../shapeTurnUpkeep";
import { ontoTrailsAreTrue } from "../shapeOntoUpkeep";
import { rippleTrail } from "../timelineTrailRipple";
import { followOrderAt } from "../timelineTrailDrag";
import { isUngrouped } from "@/shapes/placed/placedBox";
import { withDrawnTurn } from "@/shapes/frame/drawnTurn";
import { isRiderRouteSql, isTurnOnlyRouteSql } from "../timelineLanes";
import { readHeldMarks } from "../timelineHeldArrival";
import { loopSpot, loopSpots } from "@/shapes/geometry/loopWalk";
import {
    moveMarchersInTarget,
    type TimelineEditTarget,
} from "../timelineMoves";
import { resizeTimeline } from "../timelineResize";
import { drawRoute } from "../timelineRoutes";
import { splitTimelineAtBeat } from "../timelineSplitAtBeat";
import {
    shapeWalkStart,
    unlinkShapeWalks,
    walkShapeRound,
} from "../timelineShapeWalk";
import { holdOverWindow } from "../timelineHoldOverWindow";
import { followTrailInTransaction } from "../timelineTrails";
import {
    CENTER,
    dragAsCanvas,
    editCircle,
    links,
    moves,
    N,
    placeCircle,
    placeCircleAtHome,
    reported,
    resolverOf,
    spots,
    tables,
    walk,
} from "./shapeWalkShow";

/**
 * **Walks are true** (bean council D3, the staleness guard; P5, #1208), as a property: random
 * sequences of edits on a show whose circle is walked round, each through the app's real write
 * wrapper, mixed with undo and redo. After every step each walk's link still says the path
 * stored on its route (`walksAreTrue`): the upkeep worked it out again, or the link ended; and
 * the turns are true with them (`shapeTurnsOutOfTrue`, given the turns before an edit, so a turn
 * whose riders an edit dropped is caught), since the walks' upkeep writes what turns ride from.
 * Every member an edit added to the shape where a walk starts joins it or is reported with why
 * not (`expectJoinsAccounted`). The whole sequence then undoes back to the show it started from
 * and redoes back to where it ended.
 *
 * Three shows: the circle placed at the end of a move and walked over the next, the same with the
 * designer's mark of the circle where the walk lands (turned as drawn, so its end spots are its
 * own: P8), and the circle placed on page 1 (the starting spots) and walked over the first move.
 *
 * The edits are the ones a walk reads: a member dragged at the shape's mark, on page 1, or on a
 * page that only carries the shape (where the walk lands, or the page after; in Expert or Basic,
 * which ends a walker's walk); two members
 * trading starting spots; the mark's circle made wider or narrower (with and without its members
 * moving onto it); a member added to it or taken out where it's placed (P6); Unlink from shape on
 * one member's walk; the walk's move or the next made longer or shorter; counts added or taken out
 * around the walk; a path drawn over a member's walk; cuts in the walk (and in its parts); the
 * shape ungrouped on its page or on the page after; another shape taking some of its members; the
 * mark deleted; a page deleted; a member deleted; the circle turned where the next move ends (its
 * members ride the turn from where the walk lands); a member's Expert move inside the walk's page
 * (with or without a drawn path), which ends its walk (`ownMove`), or a follow-the-leader line
 * there with two others; some members held from the page's start to a count inside it; the
 * designer's own mark of the shape where a walk ends (P8, the bean), in Expert or Basic: the
 * circle turned (quarters, past a half turn too), moved or made bigger, so the walk rides a frame
 * to it, or another kind there, or that mark deleted; and the walk done again from the mark or
 * from the next page's carried shape, in Expert or Basic, over the move, over its whole page (a
 * move cut in two, a walk to a count inside it), to a count inside the page, over two pages, over
 * a window four counts on from the page's (Expert), or over exactly the first part of the walk's
 * move cut in two or three (Expert); and the circle's members rippled onto it over the move that
 * places it (Ripple in onto a shape, P10), whose trail must hold the circle's own line after every
 * step too (`ontoTrailsAreTrue`). After each walk, its paths play as written
 * (`expectWalkPlays`).
 *
 * Runs `SHAPE_WALK_FUZZ_RUNS` sequences (default 8, a few seconds) from the seed
 * `SHAPE_WALK_FUZZ_SEED` (default a fixed one; `random` for a new one each run). A failure prints
 * the seed and the sequence.
 */

const RUNS = Number(process.env.SHAPE_WALK_FUZZ_RUNS ?? 8);
const SEED =
    process.env.SHAPE_WALK_FUZZ_SEED === "random"
        ? undefined
        : Number(process.env.SHAPE_WALK_FUZZ_SEED ?? 20261213);

type Step =
    | { kind: "drag"; member: number; dx: number; dy: number }
    | { kind: "home"; member: number; other: number; swap: boolean }
    | {
          kind: "carriedDrag";
          member: number;
          next: boolean;
          dx: number;
          dy: number;
          basic: boolean;
      }
    | {
          kind: "canvasDrag";
          member: number;
          where: "mark" | "home" | "end" | "next";
          dx: number;
          dy: number;
          basic: boolean;
      }
    | { kind: "counts"; insert: boolean; at: number; keep: boolean }
    | { kind: "ungroup"; later: boolean }
    | { kind: "takeover"; count: number; later: boolean }
    | { kind: "deletePage"; order: number }
    | { kind: "deleteMarcher"; member: number }
    | { kind: "reshape"; interval: number; move: boolean }
    | { kind: "members"; more: boolean; interval: number }
    | { kind: "unlink"; link: number }
    | { kind: "retime"; by: number; next: boolean }
    | { kind: "draw"; member: number; next: boolean }
    | { kind: "cut"; at: number; next: boolean }
    | {
          /**
           * The walk's move cut at `at`, the walk's own mark of the shape saved at the cut (a member
           * dragged off its spot there, or the shape there saved as it is), then the circle where
           * the walk starts edited with its members on it: the mark at the cut follows the walk
           */
          kind: "cutOwnMark";
          at: number;
          drag: boolean;
          member: number;
          interval: number;
      }
    | { kind: "walkPart"; at: number; again: boolean; spots: number }
    | { kind: "deleteMark" }
    | { kind: "turn"; angle: number }
    | { kind: "inner"; member: number; next: boolean; draw: boolean }
    | { kind: "line"; member: number; next: boolean }
    | { kind: "hold"; count: number; at: number; next: boolean }
    | {
          kind: "endMark";
          /**
           * The designer's mark where the walk (or the next move) ends: the circle the walk starts
           * on turned, moved or made bigger there, a box there, or the mark there deleted
           */
          form: "turn" | "move" | "grow" | "box" | "delete";
          quarters: number;
          next: boolean;
          basic: boolean;
      }
    | {
          kind: "walk";
          spots: number;
          next: boolean;
          basic: boolean;
          /**
           * Over the move, over its whole page (a cut move too), to a count inside the page, over
           * the page and the next (Expert), or over the page's window four counts on (Expert)
           */
          span: "move" | "page" | "inside" | "two" | "offset";
          /** The count inside the page, from its start, for `inside` */
          at: number;
      }
    | {
          kind: "rippleOnto";
          /** Which end of the line leads: the end its order runs to, or the one it starts from */
          leaderLast: boolean;
          /** Entered at the circle's spot nearest the leader, or at this member's spot */
          enter: number | null;
      }
    | { kind: "undo" }
    | { kind: "redo" };

const member = fc.integer({ min: 0, max: N - 1 });
const step: fc.Arbitrary<Step> = fc.oneof(
    {
        weight: 3,
        arbitrary: fc.record({
            kind: fc.constant("drag" as const),
            member,
            dx: fc.constantFrom(0, 0.004, 0.5, 4),
            dy: fc.constantFrom(0, 2, -6),
        }),
    },
    {
        weight: 3,
        arbitrary: fc.record({
            kind: fc.constant("reshape" as const),
            interval: fc.constantFrom(12, 16, 32, 48),
            move: fc.boolean(),
        }),
    },
    {
        weight: 2,
        arbitrary: fc.record({
            kind: fc.constant("retime" as const),
            by: fc.constantFrom(-3, -1, 1, 2),
            next: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("draw" as const),
            member,
            next: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("cut" as const),
            at: fc.integer({ min: 1, max: 3 }),
            next: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("walkPart" as const),
            at: fc.integer({ min: 1, max: 3 }),
            again: fc.boolean(),
            spots: fc.constantFrom(1, 5, -2),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("cutOwnMark" as const),
            at: fc.integer({ min: 1, max: 4 }),
            drag: fc.boolean(),
            member,
            interval: fc.constantFrom(16, 32),
        }),
    },
    { weight: 1, arbitrary: fc.constant({ kind: "deleteMark" as const }) },
    {
        weight: 4,
        arbitrary: fc.record({
            kind: fc.constant("endMark" as const),
            form: fc.constantFrom(
                "turn" as const,
                "turn" as const,
                "move" as const,
                "grow" as const,
                "box" as const,
                "delete" as const,
            ),
            quarters: fc.constantFrom(-1, 1, 2, 5),
            // Mostly the walk's own move: the move after it ends on the circle only after a
            // walk there
            next: fc.constantFrom(false, false, false, true),
            basic: fc.boolean(),
        }),
    },
    {
        weight: 2,
        arbitrary: fc.record({
            kind: fc.constant("turn" as const),
            angle: fc.constantFrom(Math.PI / 6, -Math.PI / 4),
        }),
    },
    {
        weight: 2,
        arbitrary: fc.record({
            kind: fc.constant("members" as const),
            more: fc.boolean(),
            interval: fc.constantFrom(16, 24, 40),
        }),
    },
    {
        weight: 2,
        arbitrary: fc.record({
            kind: fc.constant("canvasDrag" as const),
            member,
            where: fc.constantFrom(
                "mark" as const,
                "home" as const,
                "end" as const,
                "next" as const,
            ),
            dx: fc.constantFrom(0, 0.5, 3),
            dy: fc.constantFrom(0, -2),
            basic: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("unlink" as const),
            link: fc.integer({ min: 0, max: 2 * N }),
        }),
    },
    {
        weight: 2,
        arbitrary: fc.record({
            kind: fc.constant("home" as const),
            member,
            other: member,
            swap: fc.boolean(),
        }),
    },
    {
        weight: 2,
        arbitrary: fc.record({
            kind: fc.constant("carriedDrag" as const),
            member,
            next: fc.boolean(),
            dx: fc.constantFrom(0, 0.5, 4),
            dy: fc.constantFrom(0, -3),
            basic: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("counts" as const),
            insert: fc.boolean(),
            at: fc.integer({ min: -1, max: 3 }),
            keep: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("ungroup" as const),
            later: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("takeover" as const),
            count: fc.integer({ min: 1, max: 3 }),
            later: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("deletePage" as const),
            order: fc.integer({ min: 2, max: 4 }),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("deleteMarcher" as const),
            member,
        }),
    },
    {
        weight: 4,
        arbitrary: fc.record({
            kind: fc.constant("walk" as const),
            spots: fc.constantFrom(-5, -1, 2, 7, N, 2 * N + 1),
            next: fc.boolean(),
            basic: fc.boolean(),
            span: fc.constantFrom(
                "move" as const,
                "page" as const,
                "inside" as const,
                "two" as const,
                "offset" as const,
            ),
            at: fc.constantFrom(2, 3, 5),
        }),
    },
    {
        weight: 4,
        arbitrary: fc.record({
            kind: fc.constant("rippleOnto" as const),
            leaderLast: fc.boolean(),
            enter: fc.option(member, { nil: null }),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("inner" as const),
            member,
            next: fc.boolean(),
            draw: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("line" as const),
            member,
            next: fc.boolean(),
        }),
    },
    {
        weight: 1,
        arbitrary: fc.record({
            kind: fc.constant("hold" as const),
            count: fc.integer({ min: 1, max: 3 }),
            at: fc.constantFrom(2, 3, 5),
            next: fc.boolean(),
        }),
    },
    { weight: 2, arbitrary: fc.constant({ kind: "undo" as const }) },
    { weight: 1, arbitrary: fc.constant({ kind: "redo" as const }) },
);

const undoGroups = async (db: DbConnection): Promise<number> =>
    (
        await db
            .select({
                n: sql<number>`COUNT(DISTINCT ${schema.history_undo.history_group})`,
            })
            .from(schema.history_undo)
            .get()
    )?.n ?? 0;

/** The shape's mark now: the circle's own, or null when it's gone */
async function markOf(db: DbConnection, shapeKey: number) {
    const R = schema.timeline_shape_recipes;
    return (
        (await db
            .select({ id: R.id, beat: R.beat })
            .from(R)
            .where(and(eq(R.shape_key, shapeKey), eq(R.kind, "circle")))
            .orderBy(asc(R.beat))
            .get()) ?? null
    );
}

/**
 * Which show a run edits: the circle at a move's end walked over the next (`turned`: with the
 * designer's mark where the walk lands), or on page 1
 */
type Show = "page" | "turned" | "home";

/**
 * The show's moves as the steps read them: where the shape's mark is (`markTarget`, its count
 * `markBeat`), the walk's move and the one after it
 */
async function showMoves(db: DbConnection, show: Show) {
    const { a, b, c } = await moves(db);
    return show === "home"
        ? {
              markTarget: { kind: "home" } as TimelineEditTarget,
              markBeat: 0,
              walkMove: a,
              next: b,
          }
        : {
              markTarget: {
                  kind: "range",
                  start: a.start_beat,
                  end: a.end_beat,
              } as TimelineEditTarget,
              markBeat: a.end_beat,
              walkMove: b,
              next: c,
          };
}

const range = (move: {
    start_beat: number;
    end_beat: number;
}): TimelineEditTarget => ({
    kind: "range",
    start: move.start_beat,
    end: move.end_beat,
});

/** Basic's edit at a move's end, on its page (refused when the move isn't one page's) */
const pointAtEnd = (move: {
    start_beat: number;
    end_beat: number;
}): TimelineEditTarget => ({
    kind: "point",
    beat: move.end_beat,
    box: { start: move.start_beat, end: move.end_beat },
});

/** How the shape tools lay a box out, for a box where a walk ends */
const env: ToolEnv = {
    stepPx: 10,
    snap: false,
    pull: false,
    constrain: false,
    gridSnap: (p) => p,
    hitRadius: 3,
};

/**
 * The designer's own mark of the shape where move `move` ends (P8, the bean), as the app writes an
 * edit of the shape there: the circle the move starts on turned, moved or made bigger, or a box,
 * each member that stands on one of its spots there moved onto the same slot of the new form, and
 * the mark saved over any mark of the shape there; or that mark deleted
 */
async function markMoveEnd(
    db: DbConnection,
    s: Extract<Step, { kind: "endMark" }>,
    move: { start_beat: number; end_beat: number },
    shapeKey: number,
    members: readonly number[],
): Promise<string | null> {
    const beat = move.end_beat;
    const marks = (await marksOf(db, [shapeKey])).get(shapeKey) ?? [];
    const there = marks.find((m) => Math.abs(m.beat - beat) < 1e-9);
    if (s.form === "delete") {
        if (!there) return "no mark there";
        await transactionWithHistory(db, "deleteShape", (tx) =>
            deleteShapeRecipeInTransaction(tx, there.id),
        );
        return null;
    }
    const from = markInForce(marks, move.start_beat);
    const loop = from && from.kind === "circle" ? loopOf(from) : null;
    if (!loop) return "no circle where the move starts";
    const n = loopSpots(loop);
    const r = await resolverOf(db);
    const on = members.flatMap((marcherId) => {
        const [x, y] = r.positionAt(marcherId, beat);
        for (let slot = 0; slot < n; slot++) {
            const at = loopSpot(loop, slot)!;
            if (Math.hypot(at.x - x, at.y - y) <= 0.01)
                return [{ marcherId, slot }];
        }
        return [];
    });
    if (on.length === 0) return "no one on the circle there";
    const { spots: _n, ...circle } = from!.params as CircleParams & {
        spots: number;
    };
    void _n;
    let recipe: Parameters<typeof saveShapeRecipeInTransaction>[0]["recipe"];
    let at: readonly { x: number; y: number }[];
    if (s.form === "box") {
        const box = withMode(
            boxTool,
            filesBox(4, 30, 30, CENTER, 0),
            n,
            "outline",
            env,
        );
        recipe = {
            kind: boxTool.shape.id,
            kindVersion: boxTool.shape.version,
            params: { ...(box as object), spots: n },
            orderMode: "keep",
            reverse: false,
        };
        at = boxTool.shape.generate(box, n, {
            stepPx: 10,
            snapPoint: (p) => p,
        });
    } else {
        const turn = s.form === "turn" ? (s.quarters * Math.PI) / 2 : 0;
        const params = withDrawnTurn(
            {
                ...circle,
                rotation: circle.rotation + turn,
                ...(s.form === "move"
                    ? {
                          center: {
                              x: circle.center.x + 20,
                              y: circle.center.y - 10,
                          },
                      }
                    : {}),
                ...(s.form === "grow"
                    ? { interval: circle.interval * 1.5 }
                    : {}),
            },
            turn === 0 ? undefined : turn,
        );
        recipe = {
            kind: "circle",
            kindVersion: 2,
            params: { ...params, spots: n },
            orderMode: "keep",
            reverse: false,
        };
        at = circleSpots(params, n);
    }
    await moveMarchersInTarget({
        db,
        target: s.basic ? pointAtEnd(move) : range(move),
        moves: on.map(({ marcherId, slot }) => ({
            marcherId,
            x: at[slot]!.x,
            y: at[slot]!.y,
        })),
        keepUnchanged: true,
        afterWrite: async (tx, written) => {
            await saveShapeRecipeInTransaction({
                tx,
                beat: written,
                recipe,
                shapeKey,
                ...(there ? { replaces: there.id } : {}),
                members: on.map(({ marcherId, slot }) => ({
                    marcherId,
                    slot,
                    x: at[slot]!.x,
                    y: at[slot]!.y,
                })),
            });
        },
    });
    return null;
}

/** A line shape, for another shape taking some of the circle's members */
const LINE = {
    kind: "line",
    kindVersion: 1,
    params: {},
    orderMode: "keep",
    reverse: false,
} as const;

/**
 * Runs one step; a refused edit (it throws) writes nothing. Says what it did, for the failure
 * message.
 */
async function run(
    db: DbConnection,
    show: Show,
    s: Step,
    shapeKey: number,
    members: readonly number[],
    extra: number,
    floor: number,
): Promise<string> {
    const { markTarget, markBeat, walkMove, next } = await showMoves(db, show);
    const said = JSON.stringify(s);
    try {
        switch (s.kind) {
            case "drag": {
                const m = members[s.member]!;
                const [x, y] = (await resolverOf(db)).positionAt(m, markBeat);
                await moveMarchersInTarget({
                    db,
                    target: markTarget,
                    moves: [{ marcherId: m, x: x + s.dx, y: y + s.dy }],
                    keepUnchanged: true,
                });
                return said;
            }
            case "home": {
                // A plain page-1 edit: one member's starting spot nudged, or two trading theirs
                const r = await resolverOf(db);
                const m = members[s.member]!;
                const o = members[s.other]!;
                const [mx, my] = r.positionAt(m, 0);
                const [ox, oy] = r.positionAt(o, 0);
                await moveMarchersInTarget({
                    db,
                    target: { kind: "home" },
                    moves:
                        s.swap && m !== o
                            ? [
                                  { marcherId: m, x: ox, y: oy },
                                  { marcherId: o, x: mx, y: my },
                              ]
                            : [{ marcherId: m, x: mx + 2, y: my }],
                });
                return said;
            }
            case "canvasDrag": {
                // As the field drags: the drag's own shape bookkeeping (a member dragged off
                // leaves; at a count the shape is only carried to, a mark of it is saved there)
                const move = s.where === "next" ? next : walkMove;
                const [target, beat]: [TimelineEditTarget, number] =
                    s.where === "mark"
                        ? [markTarget, markBeat]
                        : s.where === "home"
                          ? [{ kind: "home" }, 0]
                          : [
                                s.basic ? pointAtEnd(move) : range(move),
                                move.end_beat,
                            ];
                const m = members[s.member]!;
                const [x, y] = (await resolverOf(db)).positionAt(m, beat);
                await dragAsCanvas(db, target, beat, [
                    { marcherId: m, x: x + s.dx, y: y + s.dy },
                ]);
                return said;
            }
            case "carriedDrag": {
                // Where the walk lands, or the page after: the shape is only carried there
                const move = s.next ? next : walkMove;
                const m = members[s.member]!;
                const [x, y] = (await resolverOf(db)).positionAt(
                    m,
                    move.end_beat,
                );
                await moveMarchersInTarget({
                    db,
                    target: s.basic ? pointAtEnd(move) : range(move),
                    moves: [{ marcherId: m, x: x + s.dx, y: y + s.dy }],
                    keepUnchanged: true,
                });
                return said;
            }
            case "reshape": {
                const mark = await markOf(db, shapeKey);
                if (!mark) return `${said} (no mark)`;
                const params = outlineCircle(CENTER, s.interval, 0);
                const at = circleSpots(params, N);
                const save = (
                    tx: Parameters<typeof deleteShapeRecipeInTransaction>[0],
                ) =>
                    saveShapeRecipeInTransaction({
                        tx,
                        beat: mark.beat,
                        recipe: {
                            kind: "circle",
                            kindVersion: 2,
                            params: { ...params, spots: N },
                            orderMode: "keep",
                            reverse: false,
                        },
                        members: members.map((marcherId, i) => ({
                            marcherId,
                            slot: i,
                            x: at[i]!.x,
                            y: at[i]!.y,
                        })),
                        replaces: shapeKey,
                    });
                if (s.move)
                    await moveMarchersInTarget({
                        db,
                        target: markTarget,
                        moves: members.map((marcherId, i) => ({
                            marcherId,
                            x: at[i]!.x,
                            y: at[i]!.y,
                        })),
                        keepUnchanged: true,
                        afterWrite: async (tx) => {
                            await save(tx);
                        },
                    });
                else
                    await transactionWithHistory(db, "editShape", (tx) =>
                        save(tx),
                    );
                return said;
            }
            case "members": {
                // The circle edited where it's placed with one more member, or one fewer
                if (!(await markOf(db, shapeKey))) return `${said} (no mark)`;
                await editCircle(
                    db,
                    shapeKey,
                    s.more ? [...members, extra] : members.slice(1),
                    outlineCircle(CENTER, s.interval, 0),
                    markTarget,
                );
                return said;
            }
            case "unlink": {
                const rows = await links(db);
                if (rows.length === 0) return `${said} (no links)`;
                const routeId = rows[s.link % rows.length]!.route_id;
                await unlinkShapeWalks({ db, routeIds: [routeId] });
                return said;
            }
            case "retime": {
                const move = s.next ? next : walkMove;
                await resizeTimeline({
                    db,
                    timelineId: move.id,
                    start: move.start_beat,
                    end: move.end_beat + s.by,
                });
                return said;
            }
            case "counts": {
                const at = Math.round(walkMove.start_beat) + s.at;
                const drill = s.keep ? "keep" : "adjust";
                if (s.insert)
                    await insertCounts({ at, count: 1, duration: 0.5, drill });
                else await deleteCounts({ from: at, to: at + 1, drill });
                return said;
            }
            case "draw":
                await drawRoute({
                    db,
                    timelineId: (s.next ? next : walkMove).id,
                    marcherId: members[s.member]!,
                    points: [{ at: [CENTER.x + 5, CENTER.y - 5] }],
                });
                return said;
            case "cut": {
                // the walk's move, or the next: its second part once the walk is cut
                const move = s.next ? next : walkMove;
                if (move.end_beat - move.start_beat <= s.at)
                    return `${said} (too short)`;
                await splitTimelineAtBeat({
                    db,
                    timelineId: move.id,
                    beat: move.start_beat + s.at,
                });
                return said;
            }
            case "cutOwnMark": {
                if (walkMove.end_beat - walkMove.start_beat <= s.at)
                    return `${said} (too short)`;
                const cut = walkMove.start_beat + s.at;
                await splitTimelineAtBeat({
                    db,
                    timelineId: walkMove.id,
                    beat: cut,
                });
                const part = { start_beat: walkMove.start_beat, end_beat: cut };
                if (s.drag) {
                    const m = members[s.member]!;
                    const [x, y] = (await resolverOf(db)).positionAt(m, cut);
                    await dragAsCanvas(db, range(part), cut, [
                        { marcherId: m, x: x + 3, y: y - 40 },
                    ]);
                } else {
                    // The shape in force at the cut saved there as it is, each member listed on
                    // the spot it stands on there
                    const marks =
                        (await marksOf(db, [shapeKey])).get(shapeKey) ?? [];
                    const from = markInForce(marks, cut);
                    const loop =
                        from && !isUngrouped(from) ? loopOf(from) : null;
                    if (!from || !loop) return `${said} (no loop at the cut)`;
                    const r = await resolverOf(db);
                    const on = members.flatMap((marcherId) => {
                        const [x, y] = r.positionAt(marcherId, cut);
                        for (let slot = 0; slot < loopSpots(loop); slot++) {
                            const p = loopSpot(loop, slot)!;
                            if (Math.hypot(p.x - x, p.y - y) <= 0.01)
                                return [{ marcherId, slot, x: p.x, y: p.y }];
                        }
                        return [];
                    });
                    if (on.length === 0)
                        return `${said} (no one on a spot there)`;
                    await transactionWithHistory(db, "editShape", (tx) =>
                        saveShapeRecipeInTransaction({
                            tx,
                            beat: cut,
                            recipe: {
                                kind: from.kind,
                                kindVersion: from.kindVersion,
                                params: withDrawnTurn(from.params, undefined),
                                orderMode: from.orderMode,
                                reverse: from.reverse,
                            },
                            shapeKey,
                            members: on,
                        }),
                    );
                }
                return `${said}: ${await run(
                    db,
                    show,
                    { kind: "reshape", interval: s.interval, move: true },
                    shapeKey,
                    members,
                    extra,
                    floor,
                )}`;
            }
            case "walkPart": {
                // The walk's move cut in two (or three), and walked again over exactly its first
                // part (Expert): the new walk replaces that part, and the parts after it walk
                // straight (P5's fix-forward)
                if (walkMove.end_beat - walkMove.start_beat <= s.at + 1)
                    return `${said} (too short)`;
                await splitTimelineAtBeat({
                    db,
                    timelineId: walkMove.id,
                    beat: walkMove.start_beat + s.at,
                });
                if (s.again) {
                    const rest = (await showMoves(db, show)).next;
                    await splitTimelineAtBeat({
                        db,
                        timelineId: rest.id,
                        beat: rest.start_beat + 1,
                    });
                }
                return `${said}: ${await run(
                    db,
                    show,
                    {
                        kind: "walk",
                        spots: s.spots,
                        next: false,
                        basic: false,
                        span: "move",
                        at: 2,
                    },
                    shapeKey,
                    members,
                    extra,
                    floor,
                )}`;
            }
            case "ungroup": {
                const mark = await markOf(db, shapeKey);
                if (!mark) return `${said} (no mark)`;
                const r = await resolverOf(db);
                if (!s.later) {
                    // On its own page: the mark becomes an ungrouped one, in place
                    await transactionWithHistory(db, "ungroupShape", (tx) =>
                        saveShapeRecipeInTransaction({
                            tx,
                            beat: mark.beat,
                            recipe: UNGROUPED_RECIPE,
                            members: members.map((marcherId, slot) => {
                                const [x, y] = r.positionAt(
                                    marcherId,
                                    mark.beat,
                                );
                                return { marcherId, slot, x, y };
                            }),
                            replaces: mark.id,
                        }),
                    );
                    return said;
                }
                // Where the walk lands: its members set there, with an ungrouped mark
                const at = members.map((marcherId, slot) => {
                    const [x, y] = r.positionAt(marcherId, walkMove.end_beat);
                    return { marcherId, slot, x, y };
                });
                await moveMarchersInTarget({
                    db,
                    target: range(walkMove),
                    moves: at,
                    keepUnchanged: true,
                    afterWrite: async (tx, beat) => {
                        await saveShapeRecipeInTransaction({
                            tx,
                            beat,
                            recipe: UNGROUPED_RECIPE,
                            members: at,
                        });
                    },
                });
                return said;
            }
            case "takeover": {
                // Another shape takes some members: on the mark's page, or where the walk lands
                const taken = members.slice(0, s.count);
                const at = taken.map((marcherId, slot) => ({
                    marcherId,
                    slot,
                    x: CENTER.x - 40 + 4 * slot,
                    y: CENTER.y - 40,
                }));
                await moveMarchersInTarget({
                    db,
                    target: s.later ? range(walkMove) : markTarget,
                    moves: at,
                    keepUnchanged: true,
                    afterWrite: async (tx, beat) => {
                        await saveShapeRecipeInTransaction({
                            tx,
                            beat,
                            recipe: LINE,
                            members: at,
                        });
                    },
                });
                return said;
            }
            case "deletePage": {
                const page = (await readShowTiming(db)).pages.find(
                    (p) => p.order === s.order,
                );
                if (!page) return `${said} (no page)`;
                await deletePagesWithMoves({ db, pageIds: new Set([page.id]) });
                return said;
            }
            case "deleteMarcher":
                await deleteMarchers({
                    db,
                    marcherIds: new Set([members[s.member]!]),
                });
                return said;
            case "endMark": {
                const skipped = await markMoveEnd(
                    db,
                    s,
                    s.next ? next : walkMove,
                    shapeKey,
                    members,
                );
                return skipped ? `${said} (${skipped})` : said;
            }
            case "turn": {
                // The circle turned where the next move ends, each member it has where the walk
                // lands listed on its slot there: they ride the turn from the walk's end (from the
                // walk's own end mark, once a member left it there)
                const shape =
                    (await marksOf(db, [shapeKey])).get(shapeKey) ?? [];
                const from = markInForce(shape, walkMove.end_beat);
                const loop = from && !isUngrouped(from) ? loopOf(from) : null;
                if (!from || !loop) return `${said} (no loop)`;
                const params = outlineCircle(CENTER, 24, s.angle);
                const at = circleSpots(params, loopSpots(loop));
                const listed = from.members.map(({ marcherId, slot }) => ({
                    marcherId,
                    slot,
                    x: at[slot]!.x,
                    y: at[slot]!.y,
                }));
                await moveMarchersInTarget({
                    db,
                    target: range(next),
                    moves: listed,
                    keepUnchanged: true,
                    afterWrite: async (tx, beat) => {
                        await saveShapeRecipeInTransaction({
                            tx,
                            beat,
                            shapeKey,
                            recipe: {
                                kind: "circle",
                                kindVersion: 2,
                                params: {
                                    ...params,
                                    spots: loopSpots(loop),
                                    drawnTurn: s.angle,
                                },
                                orderMode: "keep",
                                reverse: false,
                            },
                            members: listed,
                        });
                    },
                });
                return said;
            }
            case "deleteMark":
                if (!(await markOf(db, shapeKey))) return `${said} (no mark)`;
                await transactionWithHistory(db, "deleteShape", (tx) =>
                    deleteShapeRecipeInTransaction(tx, shapeKey),
                );
                return said;
            case "inner": {
                // A member's Expert move inside the page, two counts in, maybe with a drawn path
                const move = s.next ? next : walkMove;
                const m = members[s.member]!;
                const inner = {
                    start: move.start_beat + 2,
                    end: Math.min(move.start_beat + 6, move.end_beat),
                };
                if (!(inner.end > inner.start)) return `${said} (too short)`;
                await moveMarchersInTarget({
                    db,
                    target: { kind: "range", ...inner },
                    moves: [{ marcherId: m, x: CENTER.x + 3, y: CENTER.y + 7 }],
                });
                if (s.draw) {
                    const at = await moveOf(db, m, inner);
                    if (at === null) return `${said} (no move)`;
                    await drawRoute({
                        db,
                        timelineId: at,
                        marcherId: m,
                        points: [{ at: [CENTER.x - 6, CENTER.y + 9] }],
                    });
                }
                return said;
            }
            case "line": {
                // A follow-the-leader line inside the page: an outsider leads, the member second
                const move = s.next ? next : walkMove;
                const m = members[s.member]!;
                const outside = (await resolverOf(db))
                    .marcherIds()
                    .filter((id) => !members.includes(id));
                const [leader, third] = outside;
                if (leader === undefined || third === undefined)
                    return `${said} (no others)`;
                const inner = {
                    start: move.start_beat + 2,
                    end: Math.min(move.start_beat + 6, move.end_beat),
                };
                if (!(inner.end > inner.start)) return `${said} (too short)`;
                await moveMarchersInTarget({
                    db,
                    target: { kind: "range", ...inner },
                    moves: [
                        { marcherId: leader, x: CENTER.x + 40, y: CENTER.y },
                        { marcherId: m, x: CENTER.x + 36, y: CENTER.y },
                        { marcherId: third, x: CENTER.x + 32, y: CENTER.y },
                    ],
                });
                const at = await moveOf(db, m, inner);
                if (at === null) return `${said} (no move)`;
                await transactionWithHistory(db, "followTrail", (tx) =>
                    followTrailInTransaction({
                        tx,
                        timelineId: at,
                        marcherIds: [leader, m, third],
                        points: [],
                        line: [third, m, leader],
                    }),
                );
                return said;
            }
            case "hold": {
                // Some members held from the page's start to a count inside it
                const move = s.next ? next : walkMove;
                const end = Math.min(move.start_beat + s.at, move.end_beat);
                await holdOverWindow({
                    db,
                    window: { start: move.start_beat, end },
                    marcherIds: members.slice(N - s.count),
                });
                return said;
            }
            case "walk": {
                const move = s.next ? next : walkMove;
                // The page the move starts on, whole or to a count inside it
                const page = (await readPageGrid(db)).pages.find(
                    (p) =>
                        p.id !== 0 &&
                        p.start <= move.start_beat &&
                        move.start_beat < p.end,
                );
                const after = page
                    ? (await readPageGrid(db)).pages.find(
                          (p) => p.id !== 0 && sameCount(p.start, page.end),
                      )
                    : undefined;
                const window =
                    s.span === "move" || !page
                        ? {
                              start_beat: move.start_beat,
                              end_beat: move.end_beat,
                          }
                        : s.span === "two"
                          ? {
                                start_beat: page.start,
                                end_beat: after?.end ?? page.end,
                            }
                          : s.span === "offset"
                            ? {
                                  start_beat: page.start + 4,
                                  end_beat: page.end + 4,
                              }
                            : {
                                  start_beat: page.start,
                                  end_beat:
                                      s.span === "page"
                                          ? page.end
                                          : Math.min(
                                                page.start + s.at,
                                                page.end,
                                            ),
                              };
                const expert =
                    !s.basic || s.span === "two" || s.span === "offset";
                const target: TimelineEditTarget = expert
                    ? range(window)
                    : page && s.span !== "move"
                      ? {
                            kind: "point",
                            beat: window.end_beat,
                            box: { start: page.start, end: page.end },
                        }
                      : pointAtEnd(move);
                const onSpot = await standingOnSpots(
                    db,
                    shapeKey,
                    members,
                    window.start_beat,
                );
                const before = await beforeWalk(db);
                // Those the walk leaves out where it starts, as it reads them (none if refused)
                const leftOut = await shapeWalkStart({
                    db,
                    target,
                    shapeKey,
                }).then(
                    (w) =>
                        new Set([
                            ...w.offSpot,
                            ...w.shared,
                            ...w.taken,
                            ...w.inLine,
                        ]),
                    () => new Set<number>(),
                );
                const done = await walkShapeRound({
                    db,
                    target,
                    shapeKey,
                    spots: s.spots,
                });
                lastWalk = {
                    routes: new Set(done.walking.map((w) => w.routeId)),
                    onSpot,
                    before,
                    basic: target.kind === "point",
                    window: { start: window.start_beat, end: window.end_beat },
                    walkers: new Set([
                        ...done.walking.map((w) => w.marcherId),
                        ...done.straight.map((w) => w.marcherId),
                    ]),
                    set: new Set(
                        [
                            ...done.walking.map((w) => w.marcherId),
                            ...done.straight.map((w) => w.marcherId),
                        ].filter((m) => !leftOut.has(m)),
                    ),
                };
                return `${said} (${done.walking.length} walking)`;
            }
            case "rippleOnto": {
                // Ripple in onto the circle (P10): its members, in a line where the move that
                // places it starts, walk its own line onto it over that move, linked to its mark
                if (show === "home") return `${said} (no move ends on it)`;
                const { a } = await moves(db);
                const ids = [...members].sort((x, y) => x - y);
                const r = await resolverOf(db);
                const starts = ids.map((m): [number, number] => {
                    const [x, y] = r.positionAt(m, a.start_beat);
                    return [x, y];
                });
                const along = await followOrderAt(
                    db,
                    ids,
                    a.start_beat,
                    starts,
                    a.end_beat,
                );
                if (!along) return `${said} (not in a line)`;
                const leader =
                    ids[s.leaderLast ? along.order.at(-1)! : along.order[0]!]!;
                await rippleTrail({
                    db,
                    window: { start: a.start_beat, end: a.end_beat },
                    marcherIds: ids,
                    leaderId: leader,
                    points: [],
                    keepMove: a.id,
                    enter: s.enter === null ? null : members[s.enter]!,
                });
                return said;
            }
            case "undo":
                // never past the show the run started from
                if ((await undoGroups(db)) <= floor) return `${said} (none)`;
                await performUndo(db);
                return said;
            case "redo":
                await performRedo(db);
                return said;
        }
    } catch (error) {
        return `${said} (refused: ${(error as Error).message.slice(0, 80)})`;
    }
}

const sameCount = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/** The move of `marcherId`'s row over exactly `span`, or null */
async function moveOf(
    db: DbConnection,
    marcherId: number,
    span: { start: number; end: number },
): Promise<number | null> {
    const A = schema.timeline_assignments;
    const T = schema.timeline_transitions;
    const row = await db
        .select({ timelineId: T.timeline_id })
        .from(A)
        .innerJoin(T, eq(T.id, A.transition_id))
        .where(
            and(
                eq(A.marcher_id, marcherId),
                sql`abs(${A.start_beat} - ${span.start}) < 1e-9`,
                sql`abs(${A.end_beat} - ${span.end}) < 1e-9`,
            ),
        )
        .get();
    return row?.timelineId ?? null;
}

/** The walk the last step wrote, if it was one, for its checks (`expectWalkPlays`) */
let lastWalk: {
    readonly routes: ReadonlySet<number>;
    readonly onSpot: ReadonlySet<number>;
    readonly before: BeforeWalk;
    readonly basic: boolean;
    readonly window: { readonly start: number; readonly end: number };
    /** Who it edited: those walking and those it walks straight */
    readonly walkers: ReadonlySet<number>;
    /**
     * Of those, who it set: not those it left out where it starts (`shapeWalkStart`: off their
     * spot, on a spot another walks from, taken, in a line past its end), who walk as they did,
     * holds and all (D6)
     */
    readonly set: ReadonlySet<number>;
} | null = null;

/** What a walk must leave as it was, read before it (`expectWalkPlays`) */
interface BeforeWalk {
    /** Each marcher's rows, slots left out (taking walkers out of a move closes up its slots) */
    readonly rows: ReadonlyMap<number, string>;
    /** Each follow-the-leader transition's rows, and who is in it */
    readonly lines: ReadonlyMap<number, { rows: string; marchers: number[] }>;
    /** The walk links another row plays over */
    readonly notPlaying: ReadonlySet<number>;
    /** The routes of drawn paths: lanes that aren't a walk's, a rider's or a turn's */
    readonly drawn: ReadonlySet<number>;
    /**
     * The rows with a walk on their own lane, and the rows whose own lane has an exact path no link
     * names, by marcher and counts (`spanKey`): a route's id can come back on another route once
     * it's gone, a row's counts can't
     */
    readonly walkRows: ReadonlySet<string>;
    readonly unlinkedExactRows: ReadonlySet<string>;
}

const spanKey = (row: { marcherId: number; start: number; end: number }) =>
    `${row.marcherId}:${row.start.toFixed(6)}:${row.end.toFixed(6)}`;

async function beforeWalk(db: DbConnection): Promise<BeforeWalk> {
    const A = schema.timeline_assignments;
    const T = schema.timeline_transitions;
    const L = schema.timeline_lanes;
    const all = await db
        .select({ row: A, style: T.path_style })
        .from(A)
        .innerJoin(T, eq(T.id, A.transition_id))
        .orderBy(asc(A.id))
        .all();
    const rows = new Map<number, string>();
    const byMarcher = new Map<number, unknown[]>();
    const lineRows = new Map<number, (typeof all)[number]["row"][]>();
    for (const { row, style } of all) {
        const { slot_index: _, ...kept } = row;
        byMarcher.set(row.marcher_id, [
            ...(byMarcher.get(row.marcher_id) ?? []),
            kept,
        ]);
        if (style === "follow_the_leader")
            lineRows.set(row.transition_id, [
                ...(lineRows.get(row.transition_id) ?? []),
                row,
            ]);
    }
    for (const [m, list] of byMarcher) rows.set(m, JSON.stringify(list));
    const lines = new Map(
        [...lineRows].map(([id, list]) => [
            id,
            {
                rows: JSON.stringify(list),
                marchers: list.map((r) => r.marcher_id),
            },
        ]),
    );
    const notPlaying = new Set(
        (await walksAreTrue(db, { playing: true }))
            .filter((u) => u.problem === "notPlaying")
            .map((u) => u.routeId),
    );
    const drawn = new Set(
        (
            await db
                .select({ routeId: L.route_id })
                .from(L)
                .where(
                    sql`NOT ${isRiderRouteSql(L.route_id)} AND NOT ${isTurnOnlyRouteSql(L.route_id)} AND NOT ${isWalkRouteSql(sql`${L.route_id}`)}`,
                )
                .all()
        ).map((r) => r.routeId),
    );
    const R = schema.timeline_routes;
    const ownLanes = await db
        .select({
            marcherId: A.marcher_id,
            start: A.start_beat,
            end: A.end_beat,
            walk: sql<number>`${isWalkRouteSql(sql`${L.route_id}`)}`,
            unlinkedExact: sql<number>`${R.exact_path} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM timeline_route_sources s WHERE s.route_id = ${L.route_id})`,
        })
        .from(L)
        .innerJoin(
            A,
            and(
                eq(A.transition_id, L.transition_id),
                eq(A.slot_index, L.slot_index),
            ),
        )
        .innerJoin(R, eq(R.id, L.route_id))
        .where(isNull(L.offset_x))
        .all();
    const walkRows = new Set(
        ownLanes.filter((l) => Boolean(l.walk)).map(spanKey),
    );
    const unlinkedExactRows = new Set(
        ownLanes.filter((l) => Boolean(l.unlinkedExact)).map(spanKey),
    );
    return { rows, lines, notPlaying, drawn, walkRows, unlinkedExactRows };
}

/** Which of `members` stand exactly on a spot of the shape's loop at `beat` */
async function standingOnSpots(
    db: DbConnection,
    shapeKey: number,
    members: readonly number[],
    beat: number,
): Promise<Set<number>> {
    const out = new Set<number>();
    const mark = markInForce(
        (await marksOf(db, [shapeKey])).get(shapeKey) ?? [],
        beat,
    );
    const loop = mark ? loopOf(mark) : null;
    if (!loop) return out;
    const r = await resolverOf(db);
    // A member deleted along the way stands nowhere
    const here = new Set(r.marcherIds());
    for (const m of members) {
        if (!here.has(m)) continue;
        const [x, y] = r.positionAt(m, beat);
        for (let k = 0; k < loopSpots(loop); k++) {
            const at = loopSpot(loop, k)!;
            if (Math.hypot(at.x - x, at.y - y) <= 1e-6) out.add(m);
        }
    }
    return out;
}

/**
 * The walk the last step wrote plays as written: each path ends on its walker's end spot, starts
 * where its walker stood when it stood on one of the shape's spots (one off every spot walks from
 * its listed spot, and playback bends the start onto it: the link's next step, P6), and is what
 * plays over its move (no other row of its walker's plays over it). And it took only what it
 * replaces (the window clear, P5's fix-forward): nobody else's rows changed but for their slots;
 * a follow-the-leader line with others in it is as it was; no walk that played before is left
 * under another row; a Basic walk took no drawn path; no walk lost its link but kept its path (a
 * stale arc: a later part whose part before the window took); and no member it set is held
 * inside the window (one it left out where it starts walks as it did, its holds too).
 */
async function expectWalkPlays(db: DbConnection, what: string) {
    const walked = lastWalk;
    lastWalk = null;
    if (!walked) return;
    const after = await beforeWalk(db);
    const others = [...walked.before.rows.keys()].filter(
        (m) => !walked.walkers.has(m),
    );
    expect(
        others.filter((m) => after.rows.get(m) !== walked.before.rows.get(m)),
        `${what}: the walk changed others' rows`,
    ).toEqual([]);
    expect(
        [...walked.before.lines]
            .filter(([, line]) =>
                line.marchers.some((m) => !walked.walkers.has(m)),
            )
            .filter(([id, line]) => after.lines.get(id)?.rows !== line.rows)
            .map(([id]) => id),
        `${what}: the walk broke a follow-the-leader line with others in it`,
    ).toEqual([]);
    expect(
        [...after.notPlaying].filter((id) => !walked.before.notPlaying.has(id)),
        `${what}: a walk left under another row`,
    ).toEqual([]);
    if (walked.basic)
        expect(
            [...walked.before.drawn].filter((id) => !after.drawn.has(id)),
            `${what}: a Basic walk took a drawn path`,
        ).toEqual([]);
    expect(
        [...walked.before.walkRows].filter((row) =>
            after.unlinkedExactRows.has(row),
        ),
        `${what}: a walk lost its link but kept its path (a stale arc)`,
    ).toEqual([]);
    const { start, end } = walked.window;
    expect(
        (await readHeldMarks(db, [...walked.set])).filter(
            (h) => h.start < end - 1e-9 && h.end > start + 1e-9,
        ),
        `${what}: a walker held inside the window`,
    ).toEqual([]);
    if (walked.routes.size === 0) return;
    const off = (await walksAreTrue(db, { playing: true })).filter(
        (u) =>
            walked.routes.has(u.routeId) &&
            (u.problem === "offEnd" ||
                u.problem === "notPlaying" ||
                (u.problem === "offStart" &&
                    u.marcherId !== null &&
                    walked.onSpot.has(u.marcherId))),
    );
    expect(off, `${what}: a walk that doesn't play as written`).toEqual([]);
}

/**
 * The whole walks round the shape (not a part of one cut in two), by the count they start at:
 * where they end, and who walks them
 */
async function wholeWalks(db: DbConnection, shapeKey: number) {
    const S = schema.timeline_route_sources;
    const L = schema.timeline_lanes;
    const T = schema.timeline_transitions;
    const A = schema.timeline_assignments;
    const rows = await db
        .select({ start: T.start_beat, end: T.end_beat, marcher: A.marcher_id })
        .from(S)
        .innerJoin(L, and(eq(L.route_id, S.route_id), isNull(L.offset_x)))
        .innerJoin(T, eq(T.id, L.transition_id))
        .innerJoin(
            A,
            and(
                eq(A.transition_id, T.id),
                eq(A.slot_index, L.slot_index),
                eq(A.start_beat, T.start_beat),
            ),
        )
        .where(
            and(
                eq(S.kind, "recipe"),
                sql`json_extract(${S.data}, '$.role') = 'walk'`,
                sql`json_extract(${S.data}, '$.shapeKey') = ${shapeKey}`,
                sql`json_extract(${S.data}, '$.part') IS NULL`,
            ),
        )
        .all();
    const out = new Map<number, { end: number; walkers: Set<number> }>();
    for (const { start, end, marcher } of rows) {
        const walk = out.get(start) ?? { end, walkers: new Set<number>() };
        walk.walkers.add(marcher);
        out.set(start, walk);
    }
    return out;
}

/** What the join check reads before an edit: the shape's marks and its whole walks */
async function joinBase(db: DbConnection, shapeKey: number) {
    return {
        marks: (await marksOf(db, [shapeKey])).get(shapeKey) ?? [],
        walks: await wholeWalks(db, shapeKey),
    };
}

/**
 * **Who joined, and why the others didn't** (D6): after an edit, each member it added to the shape
 * where a whole walk starts (listed in the mark in force there now, not before), for a walk there
 * before and after the edit, is in the report's `joined` or `straight`, never neither; each the
 * report names was added so; a member that joined walks it now; and one doesn't join exactly when
 * the designer's mark where the walk ends owns its end spots (`endMarkSet`)
 */
async function expectJoinsAccounted(
    db: DbConnection,
    shapeKey: number,
    base: Awaited<ReturnType<typeof joinBase>>,
    did: WalkUpkeep,
    what: string,
) {
    const now = await joinBase(db, shapeKey);
    const added = new Map<number, number[]>();
    const designer = new Map<number, boolean>();
    for (const [start, walk] of base.walks) {
        if (!now.walks.has(start)) continue;
        const mark = markInForce(now.marks, start);
        if (!mark || isUngrouped(mark)) continue;
        const old = markInForce(base.marks, start);
        const had = new Set(old?.members.map((m) => m.marcherId) ?? []);
        added.set(
            start,
            mark.members
                .map((m) => m.marcherId)
                .filter((id) => !had.has(id) && !walk.walkers.has(id)),
        );
        const end = ownMarkAt(now.marks, walk.end);
        designer.set(start, !!end && ownsEndSpots(end, [mark, old]));
    }
    // What the report says of each member, once per walk it was added where: a member added where
    // two walks start (chained from one mark) can join one and not the other
    const said = new Map<number, string[]>();
    for (const [id, why] of [
        ...did.joined.map((j) => [j.marcherId, "joined"] as const),
        ...did.straight.map((s) => [s.marcherId, s.reason] as const),
    ])
        said.set(id, [...(said.get(id) ?? []), why]);
    const anyAdded = new Set([...added.values()].flat());
    for (const [start, ids] of added)
        for (const id of ids) {
            // Each walk takes one of the member's outcomes: `endMarkSet` where the designer's mark
            // where it ends owns its end spots; otherwise `joined` where it walks it now, or why not
            const left = said.get(id) ?? [];
            const walks = now.walks.get(start)?.walkers.has(id) ?? false;
            const joined = walks ? left.indexOf("joined") : -1;
            const at = designer.get(start)
                ? left.indexOf("endMarkSet")
                : joined >= 0
                  ? joined
                  : left.findIndex(
                        (why) => why !== "endMarkSet" && why !== "joined",
                    );
            expect(
                at,
                `${what}: ${id} added at ${start} (${designer.get(start) ? "the designer's end mark" : "no end mark of the designer's"}${walks ? ", walks it" : ""}): ${left.join(", ") || "not reported"}`,
            ).toBeGreaterThanOrEqual(0);
            left.splice(at, 1);
        }
    // Everyone the report names was added where a walk starts
    const marks = [...base.walks.keys(), ...now.walks.keys()].map((start) => ({
        now: markInForce(now.marks, start),
        old: markInForce(base.marks, start),
    }));
    for (const id of said.keys())
        if (!anyAdded.has(id))
            expect(
                marks.some(
                    ({ now: m, old }) =>
                        m?.members.some((x) => x.marcherId === id) &&
                        !old?.members.some((x) => x.marcherId === id),
                ),
                `${what}: ${id} reported (${said.get(id)}) but not added where a walk starts`,
            ).toBe(true);
}

/**
 * The designer's mark of the circle where the walk over `move` lands: its loop as it stands there,
 * turned as drawn, each member listed on the spot it stands on, so it owns their end spots (P8)
 */
async function markWhereWalkLands(
    db: DbConnection,
    shapeKey: number,
    move: { end_beat: number },
) {
    const end = move.end_beat;
    const from = markInForce(
        (await marksOf(db, [shapeKey])).get(shapeKey) ?? [],
        end,
    )!;
    const loop = loopOf(from)!;
    const r = await resolverOf(db);
    const listed = from.members.flatMap(({ marcherId }) => {
        const [x, y] = r.positionAt(marcherId, end);
        for (let slot = 0; slot < loopSpots(loop); slot++) {
            const at = loopSpot(loop, slot)!;
            if (Math.hypot(at.x - x, at.y - y) <= 0.01)
                return [{ marcherId, slot, x, y }];
        }
        return [];
    });
    await transactionWithHistory(db, "markWhereWalkLands", (tx) =>
        saveShapeRecipeInTransaction({
            tx,
            beat: end,
            shapeKey,
            recipe: {
                kind: from.kind,
                kindVersion: from.kindVersion,
                params: withDrawnTurn(from.params, Math.PI / 6),
                orderMode: "keep",
                reverse: false,
            },
            members: listed,
        }),
    );
}

/** The show `show` set up: the circle placed and walked 3 spots round */
async function setUp(db: DbConnection, show: Show) {
    if (show !== "home") {
        const placed = await placeCircle(db);
        const walked = await walk(db, placed.shapeKey, 3);
        if (show === "turned")
            await markWhereWalkLands(db, placed.shapeKey, (await moves(db)).b);
        return { ...placed, walking: walked.walking.length };
    }
    const placed = await placeCircleAtHome(db);
    const { a } = await moves(db);
    const walked = await walkShapeRound({
        db,
        target: range(a),
        shapeKey: placed.shapeKey,
        spots: 3,
    });
    return { ...placed, walking: walked.walking.length };
}

/** What every sequence starts from: the show set up, before its first step */
interface Start {
    readonly shapeKey: number;
    readonly members: readonly number[];
    readonly extra: number;
    readonly tables: Awaited<ReturnType<typeof tables>>;
    readonly groups: number;
}

async function startOf(db: DbConnection, show: Show): Promise<Start> {
    const { shapeKey, members, walking } = await setUp(db, show);
    const extra = (await resolverOf(db)).marcherIds()[N]!;
    expect(walking).toBe(N);
    expect(spots).toHaveLength(N);
    expect(await walksAreTrue(db)).toEqual([]);
    return {
        shapeKey,
        members,
        extra,
        tables: await tables(db),
        groups: await undoGroups(db),
    };
}

/**
 * Runs `steps` from the show `start` set up, checking after each that every walk is true, that a
 * walk plays as written, that the turns are true (given the turns before the edit) and that every
 * member the edit added where a walk starts is accounted for; then undoes them all (the show as it was) and redoes them all (as they
 * left it). Ends back at the show it started from, for the next sequence.
 */
async function checkSteps(
    db: DbConnection,
    show: Show,
    start: Start,
    steps: readonly Step[],
): Promise<void> {
    const done: string[] = [];
    // A sequence that failed before its walk's checks ran leaves its walk behind: never this one's
    lastWalk = null;
    try {
        for (const s of steps) {
            // Undo and redo restore a state already checked, where a turn may rightly not have
            // started (D5), and run no upkeep
            const edit = s.kind !== "undo" && s.kind !== "redo";
            const turnsBefore = edit ? await shapeTurnState(db) : undefined;
            const base = edit ? await joinBase(db, start.shapeKey) : null;
            let said = "";
            const did = await reported(async () => {
                said = await run(
                    db,
                    show,
                    s,
                    start.shapeKey,
                    start.members,
                    start.extra,
                    start.groups,
                );
            });
            done.push(said);
            // Turns and walks are true together: the walks' upkeep runs after the turns', and the
            // turns are laid again from what it writes. Every turn as stored is what a pass would
            // lay, and after an edit every pair that was turning still turns for each member that
            // rode it (a walk's end spots aren't the member's own stops)
            expect(
                await shapeTurnsOutOfTrue(db, turnsBefore),
                `turns after ${done.join(", ")}`,
            ).toEqual({ lay: 0, end: 0 });
            if (base)
                await expectJoinsAccounted(
                    db,
                    start.shapeKey,
                    base,
                    did,
                    `after ${done.join(", ")}`,
                );
            expect(await walksAreTrue(db), `after ${done.join(", ")}`).toEqual(
                [],
            );
            // A line rippled onto the circle holds its own line (P10)
            expect(
                await ontoTrailsAreTrue(db),
                `after ${done.join(", ")}`,
            ).toEqual([]);
            await expectWalkPlays(db, `after ${done.join(", ")}`);
            expect(
                await framedNotPlaying(db),
                `after ${done.join(", ")}: a walk riding a frame that doesn't play as stored`,
            ).toEqual([]);
        }
        const end = await tables(db);
        let undone = 0;
        for (
            ;
            (await undoGroups(db)) > start.groups &&
            undone < 3 * steps.length + 2;
            undone++
        )
            await performUndo(db);
        expect(await tables(db), `undo all of ${done.join(", ")}`).toEqual(
            start.tables,
        );
        for (let i = 0; i < undone; i++) await performRedo(db);
        expect(await tables(db), `redo all of ${done.join(", ")}`).toEqual(end);
        expect(
            await walksAreTrue(db),
            `redo all of ${done.join(", ")}`,
        ).toEqual([]);
        expect(
            await ontoTrailsAreTrue(db),
            `redo all of ${done.join(", ")}`,
        ).toEqual([]);
    } finally {
        // back to the show this sequence started from, for the next one
        for (
            let i = 0;
            i < 3 * steps.length + 2 && (await undoGroups(db)) > start.groups;
            i++
        )
            await performUndo(db).catch(() => undefined);
    }
}

/**
 * The walks riding a frame (P8, the bean) whose paths, carried by their frames, aren't what plays
 * over their moves (`walksAreTrue` with `playing`)
 */
async function framedNotPlaying(db: DbConnection) {
    const R = schema.timeline_routes;
    const framed = new Set(
        (
            await db
                .select({ id: R.id })
                .from(R)
                .where(sql`json_extract(${R.geometry}, '$.frame') IS NOT NULL`)
                .all()
        ).map((r) => r.id),
    );
    return (await walksAreTrue(db, { playing: true })).filter(
        (u) => framed.has(u.routeId) && u.problem === "notPlaying",
    );
}

const showName = (show: Show) =>
    show === "home"
        ? "circle on page 1"
        : show === "turned"
          ? "circle at a move's end, the designer's mark where the walk lands"
          : "circle at a move's end";

/** A sequence found failing in both shows with the circle at a move's end, replayed in each */
const inBothShows = (seed: number, what: string, steps: readonly Step[]) =>
    (["page", "home"] as const).map((show) => ({ seed, what, show, steps }));

/**
 * Sequences the fuzz found on random seeds, replayed on every run as written (a seed finds a
 * different sequence once the steps change). Each is named by the seed that found it.
 */
const FOUND: readonly {
    readonly seed: number;
    readonly what: string;
    readonly show: Show;
    readonly steps: readonly Step[];
}[] = [
    {
        seed: -355262840,
        what: "a walk cut in two, then the circle turned where it ends with each member on the spot it started from: the walk can't take them there, so every part of it ends (endOffWalk)",
        show: "page",
        steps: [
            { kind: "redo" },
            {
                kind: "walk",
                spots: -1,
                next: false,
                basic: false,
                span: "move",
                at: 3,
            },
            {
                kind: "canvasDrag",
                member: 7,
                where: "mark",
                dx: 0,
                dy: 0,
                basic: false,
            },
            {
                kind: "canvasDrag",
                member: 5,
                where: "home",
                dx: 0,
                dy: -2,
                basic: true,
            },
            { kind: "cut", at: 1, next: false },
            { kind: "turn", angle: -Math.PI / 4 },
        ],
    },
    {
        seed: -1567185676,
        what: "a member unlinked, a marcher deleted, the circle turned where the next move ends, then the walk's move cut in two: the turn after the walk is laid as the pass lays it",
        show: "home",
        steps: [
            { kind: "unlink", link: 5 },
            { kind: "hold", count: 2, at: 5, next: false },
            { kind: "deleteMarcher", member: 10 },
            { kind: "turn", angle: -Math.PI / 4 },
            { kind: "cut", at: 2, next: false },
        ],
    },
    {
        seed: 466745114,
        what: "a member's plain move from the window's start, over two pages, left over the walk",
        show: "page",
        steps: [
            { kind: "members", more: true, interval: 40 },
            {
                kind: "walk",
                spots: 12,
                next: false,
                basic: true,
                span: "two",
                at: 5,
            },
            { kind: "draw", member: 4, next: true },
            {
                kind: "walk",
                spots: 12,
                next: false,
                basic: false,
                span: "inside",
                at: 5,
            },
            { kind: "reshape", interval: 48, move: false },
            { kind: "home", member: 2, other: 10, swap: true },
            { kind: "reshape", interval: 32, move: true },
            {
                kind: "walk",
                spots: 7,
                next: false,
                basic: false,
                span: "move",
                at: 2,
            },
        ],
    },
    {
        seed: -1240227656,
        what: "a walk over two pages, then over the move, beside a follow-the-leader line",
        show: "home",
        steps: [
            { kind: "reshape", interval: 48, move: true },
            { kind: "line", member: 1, next: false },
            {
                kind: "walk",
                spots: -5,
                next: true,
                basic: true,
                span: "inside",
                at: 2,
            },
            {
                kind: "walk",
                spots: 25,
                next: false,
                basic: false,
                span: "two",
                at: 3,
            },
            {
                kind: "walk",
                spots: 25,
                next: false,
                basic: false,
                span: "move",
                at: 2,
            },
        ],
    },
    {
        seed: 3,
        what: "a walk over two pages leaves a member off its spot as it was, its hold inside the window too",
        show: "home",
        steps: [
            { kind: "home", member: 11, other: 5, swap: false },
            { kind: "hold", count: 1, at: 2, next: true },
            {
                kind: "walk",
                spots: 25,
                next: false,
                basic: true,
                span: "two",
                at: 2,
            },
            { kind: "drag", member: 9, dx: 0.5, dy: 2 },
            { kind: "members", more: false, interval: 24 },
            { kind: "line", member: 6, next: false },
            { kind: "walkPart", at: 3, again: false, spots: 5 },
        ],
    },
    {
        seed: -106190714,
        what: "the designer's mark turned where the walk ends, a Basic drag where the next move ends, then two members trading starting spots (found on the bean's steps)",
        show: "home",
        steps: [
            {
                kind: "endMark",
                form: "turn",
                quarters: -1,
                next: false,
                basic: false,
            },
            {
                kind: "carriedDrag",
                member: 0,
                next: true,
                dx: 4,
                dy: 0,
                basic: true,
            },
            { kind: "home", member: 5, other: 2, swap: true },
        ],
    },
    ...inBothShows(
        1082492382,
        "a walk to a count inside the page, then the circle turned where the next move ends (found on the bean's steps; the onto step after these left out)",
        [
            { kind: "counts", insert: true, at: -1, keep: true },
            {
                kind: "walk",
                spots: -5,
                next: false,
                basic: true,
                span: "inside",
                at: 2,
            },
            { kind: "turn", angle: Math.PI / 6 },
            { kind: "ungroup", later: false },
            { kind: "draw", member: 9, next: false },
            { kind: "reshape", interval: 12, move: false },
            { kind: "members", more: true, interval: 40 },
        ],
    ),
    ...inBothShows(
        2114758982,
        "the next page walked, this one walked to a count inside it, then the circle turned where the next move ends (found on the bean's steps)",
        [
            { kind: "drag", member: 8, dx: 0.5, dy: 0 },
            { kind: "redo" },
            { kind: "drag", member: 7, dx: 0, dy: 2 },
            {
                kind: "walk",
                spots: 25,
                next: true,
                basic: false,
                span: "page",
                at: 5,
            },
            { kind: "drag", member: 1, dx: 4, dy: -6 },
            {
                kind: "walk",
                spots: 25,
                next: false,
                basic: false,
                span: "inside",
                at: 5,
            },
            { kind: "turn", angle: Math.PI / 6 },
        ],
    ),
    ...inBothShows(
        825439303,
        "the walk cut, then an Expert move inside its first part: the member leaves both parts (`ownMove`), never a second part off where it stands (`offStart` before)",
        [
            { kind: "cut", at: 3, next: false },
            { kind: "inner", member: 0, next: false, draw: false },
            { kind: "drag", member: 11, dx: 0.5, dy: 2 },
        ],
    ),
    ...inBothShows(
        -2014436906,
        "an Expert move inside the next page's walk, drags where it ends, a cut, holds and a line, then the next page walked in Basic (`offStart` before `ownMove`)",
        [
            { kind: "inner", member: 6, next: true, draw: false },
            {
                kind: "canvasDrag",
                member: 3,
                where: "end",
                dx: 0,
                dy: -2,
                basic: false,
            },
            { kind: "redo" },
            { kind: "cut", at: 3, next: false },
            { kind: "hold", count: 2, at: 5, next: true },
            { kind: "line", member: 8, next: false },
            {
                kind: "canvasDrag",
                member: 3,
                where: "end",
                dx: 0,
                dy: 0,
                basic: false,
            },
            {
                kind: "walk",
                spots: -5,
                next: true,
                basic: true,
                span: "page",
                at: 3,
            },
        ],
    ),
    {
        seed: -1168484939,
        what: "a walk to a count inside the page, cut, then the circle turned at the cut with each member on its own slot: the shape changes inside the walk, so both parts end (`markInside`; `notAsWhole` and `offStart` before)",
        show: "home",
        steps: [
            {
                kind: "walk",
                spots: 25,
                next: false,
                basic: true,
                span: "inside",
                at: 3,
            },
            { kind: "deletePage", order: 2 },
            { kind: "members", more: false, interval: 40 },
            { kind: "cut", at: 2, next: true },
            { kind: "cut", at: 2, next: false },
            { kind: "turn", angle: Math.PI / 6 },
        ],
    },
    {
        seed: -1602101831,
        what: "chained walks from one mark, the second a bean, then the start shape dealt again: a member added there joins the first walk and not the bean (`endMarkSet`), each walk accounted for on its own",
        show: "home",
        steps: [
            { kind: "drag", member: 6, dx: 0.004, dy: 2 },
            {
                kind: "canvasDrag",
                member: 9,
                where: "mark",
                dx: 0.5,
                dy: 0,
                basic: false,
            },
            {
                kind: "canvasDrag",
                member: 0,
                where: "next",
                dx: 0.5,
                dy: 0,
                basic: false,
            },
            {
                kind: "walk",
                spots: 7,
                next: true,
                basic: false,
                span: "page",
                at: 2,
            },
            {
                kind: "endMark",
                form: "move",
                quarters: 1,
                next: true,
                basic: true,
            },
            { kind: "reshape", interval: 32, move: true },
        ],
    },
    ...[true, false].flatMap((basic) =>
        inBothShows(
            20261213,
            `the circle turned where the next move ends, the next move walked to a count inside its page, then this one${basic ? " in Basic" : ""}: the turn's riders stay true (#1796)`,
            [
                { kind: "turn", angle: Math.PI / 6 },
                {
                    kind: "walk",
                    spots: -1,
                    next: true,
                    basic: false,
                    span: "inside",
                    at: 3,
                },
                {
                    kind: "walk",
                    spots: 2,
                    next: false,
                    basic,
                    span: "inside",
                    at: 5,
                },
            ],
        ),
    ),
    {
        seed: 1766636961,
        what: "a Basic walk to a count inside the page, the page's move split inside the walk and the circle saved as it is there: the mark is inside the walk where it isn't cut, and follows it as the circle where it starts is reshaped (#1786 re-check)",
        show: "turned",
        steps: [
            { kind: "retime", by: -1, next: false },
            {
                kind: "walk",
                spots: 2,
                next: false,
                basic: true,
                span: "inside",
                at: 2,
            },
            { kind: "home", member: 4, other: 4, swap: true },
            {
                kind: "cutOwnMark",
                at: 1,
                drag: false,
                member: 2,
                interval: 32,
            },
        ],
    },
    // Found in review, not by a seed: the walk's own mark at a cut went stale when the circle
    // where the walk starts was edited, so the next edit ended every part (`markInside`)
    ...inBothShows(
        0,
        "the walk cut halfway, a member dragged off its spot at the cut, then the circle where the walk starts made smaller and saved again: the mark at the cut follows the walk",
        [
            {
                kind: "walk",
                spots: 4,
                next: false,
                basic: false,
                span: "move",
                at: 2,
            },
            {
                kind: "cutOwnMark",
                at: 4,
                drag: true,
                member: 6,
                interval: 16,
            },
            { kind: "reshape", interval: 16, move: true },
        ],
    ),
    ...inBothShows(
        0,
        "the walk cut halfway, the circle saved as it is at the cut, then the circle where the walk starts made bigger and saved again: the mark at the cut follows the walk",
        [
            {
                kind: "walk",
                spots: 4,
                next: false,
                basic: false,
                span: "move",
                at: 2,
            },
            {
                kind: "cutOwnMark",
                at: 4,
                drag: false,
                member: 0,
                interval: 32,
            },
            { kind: "reshape", interval: 32, move: true },
        ],
    ),
];

describeDbTests("Walks are true (property)", (it) => {
    for (const show of ["page", "turned", "home"] as const)
        it(
            `after every edit, undo and redo, each walk's link says the path on its route (${showName(show)})`,
            { timeout: Math.max(60_000, RUNS * 30_000) },
            async ({ db, marchersAndPages: _ }) => {
                const start = await startOf(db, show);
                await fc.assert(
                    fc.asyncProperty(
                        fc.array(step, { minLength: 1, maxLength: 8 }),
                        async (steps) => {
                            await checkSteps(db, show, start, steps);
                        },
                    ),
                    { numRuns: RUNS, seed: SEED, endOnFailure: true },
                );
            },
        );
    for (const found of FOUND)
        it(`seed ${found.seed} (${showName(found.show)}): ${found.what}`, async ({
            db,
            marchersAndPages: _,
        }) => {
            const start = await startOf(db, found.show);
            await checkSteps(db, found.show, start, found.steps);
        });
});
