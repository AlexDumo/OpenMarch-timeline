/**
 * **A walk round a shape** (bean council D1, D3 and D6; #1208), the data. A placed shape whose
 * outline is a loop (a circle, a box in Outline, a closed line, arc or curve: the kind's `loop`)
 * can be walked round: on a page that carries it, every member goes the same number of spots
 * round the loop, laps included, and lands on the spot that many on. There is no end mark (D2):
 * the page it lands on carries the shape, its members on other spots.
 *
 * Each member's walk is stored as rows the resolver already plays, so playback never reads the
 * shape (ADR 0012 §8):
 *
 * - its end spot, written as any position is;
 * - an exact path (ADR 0018) on its own lane's route: the loop's corners and true arcs from its
 *   spot as the shape stands where the walk starts, at an even pace (`shapes/geometry/loopWalk.ts`);
 * - a link from that route to the shape, a `timeline_route_sources` row of kind `recipe` with
 *   `data = {v: 1, shapeKey, role: "walk", spots}`. The turning shapes' links share the kind with
 *   their own role (#355).
 *
 * **Walks stay true** (D3, the staleness guard). A link says what the path must be, worked out
 * again from the rows alone (`deriveWalk`): the shape's mark in force where the member's move
 * starts, the spot it starts on there (its listed slot at the mark's own count; where it stands on
 * a count the shape only carries, as a carried shape reads permuted members), `spots`, and the
 * move's length. `keepLinkedWalksTrueInTransaction` runs after every edit (never in undo or redo
 * replay) and writes the path again for each link whose shape's marks the edit changed or whose
 * member's rows, lane, route or move it changed; the history fuzzer checks that every link's
 * stored path is what it says (`walksAreTrue`).
 *
 * **A cut** (Split at a count inside a walk) keeps the walk: each half is linked as the stretch of
 * the whole walk it plays (`part`, in the whole walk's ticks), worked out as that stretch of the
 * walk from the first part's start (`cutWalkLinkInTransaction`, `walkStartOfSite`). A half made
 * longer or shorter later plays its stretch over its new length.
 *
 * **The link** (D6, P6). The walk's end spots are the link's too: each is the spot `spots` on round
 * the loop. An edit of the shape where the walk starts (bigger, turned, moved, another kind with a
 * loop, members added or taken out, so the spots are dealt again) works every member's walk out
 * again from the edited shape and moves its end spot with it, in the edit's undo step. A walk
 * starting where an earlier walk ends follows from there, in count order. A member added to the
 * shape where the walk starts **joins** it: it gets the move, end spot, path and link the others
 * have (`joinWalkInTransaction`). There's no line-up in a walk, so nobody keeps an old order. One
 * that can't join walks straight, and the report says why (`straight`).
 * Dealt again to more or fewer spots, a walk goes the same share of the way round, scaled each time
 * from how it was slid (`spots0`, `n0`), so taking a member out and back doesn't drift it.
 *
 * A link whose walk can't be worked out any more ends (D4): nothing is shown, and the upkeep's
 * report (`ended`, handed to `onShapeWalkReport` listeners once the edit commits, as the turning
 * shapes' is) says whose and why. How it ends depends on why:
 *
 * - **The member leaves** (D6) when it's taken out of the shape, another shape takes it (before
 *   the walk, or at a count inside its move: `taken`), it's dragged off its spot where the walk
 *   starts or off its end spot, it stands on a spot another member walks from (`sharedSpot`: on a
 *   count the shape is only carried to, one walker to a spot), a move of its own is set inside
 *   the walk (`ownMove`: a member with its own stop walks straight), the designer places or turns
 *   the shape at a count inside the walk, cut there or not (`markInside`: a walk goes round the
 *   shape as it stands, so all of it ends), the walk carried by its frame lands it on another spot
 *   than the one the designer set for it where the walk ends (`endOffWalk`), or the designer's mark
 *   where the walk ends is another form (`anotherForm`, P8): its link and its path go, so it walks
 *   straight; the others stay linked. A Basic edit that deletes its row does the same while the
 *   edit runs (`dropWalkLanesInTransaction`), so that end isn't in the report; a Basic edit that
 *   only moves its end spot is judged here, as Expert's is.
 * - Otherwise the link row goes and the route stays as it is, so playback doesn't change: the
 *   shape's mark gone or ungrouped, a kind with no loop, a path drawn or written over the walk,
 *   the part before it unlinked, Unlink (`unlinkShapeWalksInTransaction`).
 *
 * An edit never changes anything at or before its own start (#1460): a member held after the walk
 * keeps the end spot, which a later page's edit can't reach back to. Where the designer placed or
 * turned a mark of the shape at the walk's end (`ownsEndSpots`), the end spots are that mark's:
 * the link leaves them where they are, and a member dragged off its spot in that mark, or that it
 * doesn't list, leaves (`offSpot`), as does one the walk doesn't take onto its spot there: carried
 * by its frame, the walk lands it on another slot of the mark than the one it lists it on
 * (`endOffWalk`, `landsOnItsSlot`: members swapped there, say; where the marks have different
 * counts and no order round the loop is kept by more than half of the members, all of them). It
 * walks straight to its spot. A member added where the walk starts doesn't join (`endMarkSet`).
 * The walk's own mark there (written as members left or joined) follows the walk instead, listing
 * only who stands on its spots, one to a spot (`followEndMarksInTransaction`), and walking again
 * there writes over it (`changesInsideWalk`). So does any mark of its own strictly inside it,
 * where it's cut or not (`followInsideMarksInTransaction`: written as a member was dragged off its
 * spot there), so an edit of the shape where it starts never leaves that mark looking like the
 * designer's. A mark inside the walk that is the loop it goes round, before or after the edit,
 * with no turn as drawn, is the walk's own; any other is the designer's (`markInside`). One the
 * designer placed that is that loop can't be told from the walk's own by its geometry, and is
 * taken as the walk's own: it follows the walk, so an edit of the shape where the walk starts
 * moves it too.
 *
 * **The bean** (P8, #1174). Where the designer's mark where the walk ends differs from the shape
 * where it starts, the walk rides the frame from the one to the other (`walkFrameBetween`):
 * turned, moved, made bigger or smaller, or stretched (an Arc closed to a circle, stretched into an
 * oval). The route keeps the static walk round the start shape and gets `frame` beside it; the
 * resolver plays `push(p, walk(A, pull(B), p))`, so each member keeps its place in the form on the
 * way and lands on its end spot exactly. The path's end is the end spot pulled into the start
 * pose, so it plays as stored. Make shape match previous page on that mark puts the members back
 * on the static walk's end spots (`plainWalkEndsAt`), and the frame goes with the mark. Another
 * form there (another kind or layout, a flip) ends the walk (`anotherForm`): its members walk
 * straight. A walk cut in two rides the frame in parts: each part its share (`framePart`), the
 * part after the cut walking its stretch carried into the pose there (`carryPath`). A mark the
 * designer places at a count inside the walk, at the cut or not, is a change inside the walk, not
 * the end of a part: the walk ends (`markInside`).
 */
import {
    and,
    eq,
    inArray,
    isNull,
    lte,
    notInArray,
    sql,
    type SQL,
} from "drizzle-orm";
import {
    checkExactPath,
    createResolver,
    exactEnd,
    exactPathOnSpots,
    exactPointAt,
    frameMotion,
    retimeExactPath,
    splitExactPath,
    TICKS_PER_BEAT,
    validateRouteFrame,
    type ExactPath,
    type Resolver,
    type RouteFrame,
    type RouteGeometry,
} from "@openmarch/core";
import * as schema from "@om-electron/database/migrations/schema";
import { readTimelineTables } from "@/timeline/timelineRows";
import { isUngrouped, placedOf } from "@/shapes/placed/placedBox";
import { drawnTurnOf, withDrawnTurn } from "@/shapes/frame/drawnTurn";
import { framePart } from "@/shapes/placed/turnPairs";
import { carryPath, walkFrameBetween } from "@/shapes/placed/walkFrame";
import type { KindLoop } from "@/shapes/geometry/loop";
import {
    isWalkCount,
    loopSpot,
    loopSpots,
    loopWalkPath,
    scaledSpots,
    walkEndSlot,
} from "@/shapes/geometry/loopWalk";
import type { DbConnection, DbTransaction } from "./types";
import {
    ORDER_MARK_KINDS,
    readShapeMarks,
    sameBeat,
    saveShapeRecipeInTransaction,
    type ShapeRecipeMember,
    type StoredShapeRecipe,
} from "./shapeRecipes";
import { TimelineWriteError } from "./timelineErrors";
import { writeExactPathInTransaction } from "./timelineRouteGeometry";
import {
    deleteRouteSourcesInTransaction,
    slotKey,
    sweepOrphanRoutesInTransaction,
} from "./timelineLanes";
import { updateTimelineSlotDestinationInTransaction } from "./timelineTransitionsInTransaction";
import { shapeMarksEditedIn } from "./shapeMarksEdited";
import type { ShapeWalkWritten } from "./timelineShapeWalk";

/** The `role` of a walk's link */
export const SHAPE_WALK_ROLE = "walk";

/** A walk's link (`timeline_route_sources.data` of kind `recipe`) */
export interface ShapeWalkLink {
    readonly v: 1;
    /** The shape walked round: its marks' `shape_key` */
    readonly shapeKey: number;
    readonly role: typeof SHAPE_WALK_ROLE;
    /**
     * Spots round its loop, signed: positive in slot order, negative against it; a lap is the
     * loop's spot count (`MAX_WALK_LAPS` at most)
     */
    readonly spots: number;
    /**
     * The loop's spot count `spots` was counted on. When the shape where the walk starts gets more
     * or fewer spots, the walk keeps its slide as a fraction of the loop (`scaledSpots`), so one
     * lap stays one lap. Absent (a link written before it was kept): as many as the loop has.
     */
    readonly n?: number;
    /**
     * The walk as it was slid (written, typed or dragged): its spots and the spot count they were
     * counted on. Every change of the loop's spot count scales from these (`slidAs`), never from
     * the spots last worked out, so a walk doesn't drift as members leave and come back (6 of 12,
     * one out, back in, is 6 of 12 again). Absent: `spots` and `n` themselves; both or neither.
     */
    readonly spots0?: number;
    readonly n0?: number;
    /**
     * A walk cut in two (Split at a count inside it) is one walk in parts, each linked: the
     * stretch of the whole walk this route plays, in the whole walk's ticks. Absent: the whole walk.
     */
    readonly part?: WalkPart;
}

/** The stretch `[from, to]` of a walk `of` ticks long that one of its parts plays (whole ticks) */
export interface WalkPart {
    readonly from: number;
    readonly to: number;
    readonly of: number;
}

/** A link's data read as a walk's, or null when it's another link (a turning shape's) or unreadable */
export function walkLinkOf(data: string | null): ShapeWalkLink | null {
    if (data === null) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(data);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const { v, shapeKey, role, spots, n, spots0, n0, part } = parsed as Record<
        string,
        unknown
    >;
    if (v !== 1 || role !== SHAPE_WALK_ROLE) return null;
    if (!Number.isInteger(shapeKey) || !Number.isInteger(spots)) return null;
    if (spots === 0) return null;
    const link: ShapeWalkLink = {
        v: 1,
        shapeKey: shapeKey as number,
        role: SHAPE_WALK_ROLE,
        spots: spots as number,
        ...(Number.isInteger(n) && (n as number) > 0 ? { n: n as number } : {}),
        ...(Number.isInteger(spots0) &&
        spots0 !== 0 &&
        Number.isInteger(n0) &&
        (n0 as number) > 0
            ? { spots0: spots0 as number, n0: n0 as number }
            : {}),
    };
    if (part === undefined) return link;
    const { from, to, of } = (part ?? {}) as Record<string, unknown>;
    if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        !Number.isInteger(of) ||
        !((from as number) >= 0) ||
        !((to as number) > (from as number)) ||
        !((of as number) >= (to as number))
    )
        return null;
    return {
        ...link,
        part: { from: from as number, to: to as number, of: of as number },
    };
}

/** A walk link's data as stored */
export const linkData = ({
    shapeKey,
    spots,
    n,
    spots0,
    n0,
    part,
}: Pick<
    ShapeWalkLink,
    "shapeKey" | "spots" | "n" | "spots0" | "n0" | "part"
>): string =>
    JSON.stringify({
        v: 1,
        shapeKey,
        role: SHAPE_WALK_ROLE,
        spots,
        ...(n === undefined ? {} : { n }),
        ...(spots0 === undefined || n0 === undefined ? {} : { spots0, n0 }),
        ...(part ? { part } : {}),
    } satisfies ShapeWalkLink);

/** A walk as it was slid: its spots, counted on a loop of `n` */
export interface SlidAs {
    readonly spots: number;
    readonly n: number;
}

/**
 * How link `link`'s walk was slid (`ShapeWalkLink.spots0`), or null for a link that doesn't say
 * the count it was counted on (it walks its spots as they are)
 */
export function slidAs(
    link: Pick<ShapeWalkLink, "spots" | "n" | "spots0" | "n0">,
): SlidAs | null {
    if (link.spots0 !== undefined && link.n0 !== undefined)
        return { spots: link.spots0, n: link.n0 };
    return link.n === undefined ? null : { spots: link.spots, n: link.n };
}

/**
 * The counting fields of a walk link saying `spots` of `n`, slid as `slid`: `spots0` and `n0` kept
 * only where they differ from `spots` and `n`
 */
export const countedAs = (
    spots: number,
    n: number,
    slid: SlidAs | null,
): Pick<ShapeWalkLink, "spots" | "n" | "spots0" | "n0"> =>
    !slid || (slid.spots === spots && slid.n === n)
        ? { spots, n }
        : { spots, n, spots0: slid.spots, n0: slid.n };

/**
 * How close a marcher must stand to a spot to be on it, in field units: a placed shape's rule
 * (`placedBox.ts`), so a walk starts from the spot the field shows the member on
 */
export const ON_SPOT = 0.01;

/** Whether a marcher at `at` stands on `spot` (`ON_SPOT`); never on a spot that isn't there */
export const onSpot = (
    at: readonly [number, number],
    spot: { readonly x: number; readonly y: number } | null,
): boolean =>
    spot !== null &&
    Math.abs(spot.x - at[0]) <= ON_SPOT &&
    Math.abs(spot.y - at[1]) <= ON_SPOT;

/** Whether two points are one spot (`ON_SPOT`) */
const samePlace = (
    a: readonly [number, number],
    b: readonly [number, number],
): boolean => onSpot(a, { x: b[0], y: b[1] });

/** Why a link's walk can't be worked out: the link ends (D4) */
export type WalkEndReason =
    /** Its route has no lane, a group path's lane or no exact path (a path was drawn over it) */
    | "notOwnPath"
    /** No one starts its move, or it follows the leader */
    | "noWalker"
    /** The shape has no mark at or before the move's start */
    | "noShape"
    /** The mark in force there ungroups its members */
    | "ungrouped"
    /** The member isn't in the shape there, or another shape has taken it since */
    | "notMember"
    /**
     * Another shape lists the member inside the walk's move (after it starts, up to its end): it's
     * that shape's there, so it doesn't walk round this one
     */
    | "taken"
    /** The shape there has no loop (a filled form, an open line) or no such walk */
    | "noLoop"
    /** A later part of a walk cut in two whose part before isn't linked any more */
    | "partBeforeGone"
    /**
     * The member doesn't stand on its spot where the walk starts, or its end spot was moved off
     * where the walk ends (or, where the designer's mark there owns the end spots, off its spot
     * in that mark): dragged off at either end. A member of a line rippled onto a shape whose end
     * spot is moved off the shape leaves its trail for the same reason (`shapeOntoUpkeep.ts`)
     */
    | "offSpot"
    /**
     * Another member stands on the spot it stands on where the walk starts (on a count the shape
     * is only carried to, as a walk before can leave them), and the spot is theirs: one walker to a
     * spot (`startSlot`)
     */
    | "sharedSpot"
    /**
     * A move of the member's own plays over part of the walk: a row of its on a higher layer runs
     * inside the walk's move (an Expert move set there), so it has its own stop there
     */
    | "ownMove"
    /**
     * The designer placed or turned the shape at a count inside the walk, cut there or not (a
     * mark that `ownsEndSpots`: turned as drawn, or another loop): the shape changes on the way,
     * and a walk goes round the shape as it stands (the walk writer refuses one over such a mark),
     * so every part of the walk ends. As with a move of its own set inside the walk (`ownMove`),
     * the member walks straight: to where that mark puts it, and on to its end spot
     */
    | "markInside"
    /**
     * The designer's mark where the walk ends owns the member's end spot there, and the walk can't
     * land on it even carried by its frame (P8): it lands the member on another slot of that mark
     * than the one the mark lists it on (`landsOnItsSlot`: the frame takes each slot onto the same
     * slot where the marks have as many spots; else the members keep their order round the loop),
     * or its path can't be put on the spot. A turn, a move, a resize or a stretch there alone
     * doesn't end it: the walk rides the frame onto its spot (the bean), however far the frame
     * misses it. It leaves the walk and walks straight to its spot there
     */
    | "endOffWalk"
    /** Unlinked by hand (Unlink from shape): its path stays as it plays */
    | "unlinked"
    /**
     * The shape's own mark where the walk ends, placed by the designer, is another form (another
     * kind or layout, flipped, no loop): the walk can't be carried onto it, so the member walks
     * straight (P8)
     */
    | "anotherForm";

/**
 * Why a member **leaves** its walk (D6): taken out of the shape, taken by another shape, dragged
 * off at either end, standing on a spot that's another member's, a move of its own set inside the
 * walk (a member with its own stop walks straight), the shape placed or turned at a count inside
 * the walk, an end spot the designer set that the walk can't land on even carried by its frame,
 * or the shape is another form where the walk ends (P8). Its link and its path go, so it walks
 * straight; any other end keeps the route as it plays (D4).
 */
export const LEAVES: ReadonlySet<WalkEndReason> = new Set<WalkEndReason>([
    "notMember",
    "taken",
    "offSpot",
    "sharedSpot",
    "ownMove",
    "markInside",
    "endOffWalk",
    "anotherForm",
]);

/**
 * Why a member added to the shape where a walk starts doesn't join it (`WalkUpkeep.straight`): it
 * walks straight, as it did. Any reason a walk can't be worked out for it (off its spot, taken by
 * another shape, a move of its own there), one the walk writer gives (`ShapeWalkWritten`), or
 * `endMarkSet`: the designer placed or turned the shape where the walk ends, and that mark owns the
 * end spots (`ownsEndSpots`; P8 builds on it), so nobody new walks onto them.
 */
export type NotJoinedReason =
    | ShapeWalkWritten["straight"][number]["reason"]
    | "endMarkSet";

/**
 * A walk link that ended (nothing is shown, D4): the turning shapes' `EndedTurnLink` shape, so P8
 * and the UI read one stream
 */
export interface EndedWalkLink {
    readonly shapeKey: number;
    /** Who walked it (starts its move), or null when nobody does */
    readonly marcherId: number | null;
    readonly reason: WalkEndReason;
}

/** One walk link as it stands in the rows */
export interface WalkSite {
    readonly linkId: number;
    readonly routeId: number;
    readonly link: ShapeWalkLink;
    /** The own lane walking the route with an exact path, null when there's none */
    readonly lane: {
        readonly transitionId: number;
        readonly slot: number;
        readonly start: number;
        readonly end: number;
        readonly ftl: boolean;
    } | null;
    /** Who starts the move on that lane, null when no one does */
    readonly marcherId: number | null;
}

/** The marks of each shape, latest last, read once */
export type MarksByShape = ReadonlyMap<number, readonly StoredShapeRecipe[]>;

/** Where a marcher stands at a beat: the resolver's, built once and only when needed */
export type PositionAt = (marcherId: number, beat: number) => [number, number];

/** What `deriveWalk` works out: the path the link says, or why there is none */
export type Derived =
    | {
          readonly path: ExactPath;
          readonly endSlot: number;
          readonly endAt: [number, number];
          /**
           * Spots round, kept as the link's fraction of the loop (`scaledSpots`) where its spot
           * count changed, and the loop's spot count: what the link must say
           */
          readonly spots: number;
          readonly n: number;
          /**
           * Where the move's end spot for its slot is stored now (`deriveSites`), which the walk
           * must land on; null when it isn't read, or the shape's own mark at the walk's end
           * owns it (P8)
           */
          readonly endSpot?: [number, number] | null;
          /**
           * The frame the walk rides (P8, `deriveSites`): from the shape where the walk starts to
           * the designer's own mark of it where the walk ends, this route's share of it for a part
           * of a walk cut in two. Absent or null for none: the walk is static.
           */
          readonly frame?: RouteFrame | null;
          /**
           * For a part of a walk cut in two: the whole walk it's cut from, put on its spots, in the
           * pose where the whole walk starts (`path`), the frame the whole walk rides, and the
           * share of it the part plays (`from` to `to`, fractions of the whole). The walk check
           * plays the part against it (`playsAsWhole`).
           */
          readonly whole?: WholeWalk;
      }
    | { readonly ended: WalkEndReason };

/** The whole walk a part of a walk cut in two is cut from (`Derived.whole`) */
export interface WholeWalk {
    readonly path: ExactPath;
    readonly frame: RouteFrame | null;
    readonly from: number;
    readonly to: number;
}

/** The mark of a shape in force at `beat`: its latest at or before it */
export const markInForce = (
    marks: readonly StoredShapeRecipe[],
    beat: number,
): StoredShapeRecipe | undefined =>
    [...marks].reverse().find((m) => m.beat <= beat + 1e-9);

/** A mark as its loop is read: its kind, numbers and members (a stored mark, or one being edited) */
type LoopMark = Pick<
    StoredShapeRecipe,
    "id" | "kind" | "kindVersion" | "params"
> & { readonly members: readonly unknown[] };

/** The kind's loop for `mark`, or null when it has none (or isn't a kind this app reads) */
export function loopOf(mark: LoopMark): KindLoop | null {
    const box = placedOf(mark);
    return box?.kind.loop?.(box.params, box.spots) ?? null;
}

/**
 * The loop `mark`'s own numbers lay out: the spots it stores, however many members it lists (a
 * mark can list two on one spot), or as many as it lists where it stores none
 */
function laidOutLoopOf(mark: LoopMark): KindLoop | null {
    const own = placedOf({ ...mark, members: [] });
    if (!own || own.spots === 0) return loopOf(mark);
    return own.kind.loop?.(own.params, own.spots) ?? null;
}

/**
 * Whether marks `a` and `b` are one loop: the same kind, every spot their numbers lay out in the
 * same place (`laidOutLoopOf`), however many members each lists
 */
export function sameLoop(a: LoopMark, b: LoopMark): boolean {
    if (a.kind !== b.kind) return false;
    const la = laidOutLoopOf(a);
    const lb = laidOutLoopOf(b);
    if (!la || !lb || loopSpots(la) !== loopSpots(lb)) return false;
    for (let slot = 0; slot < loopSpots(la); slot++) {
        const p = loopSpot(la, slot);
        if (!p || !onSpot([p.x, p.y], loopSpot(lb, slot))) return false;
    }
    return true;
}

/** The shape's own mark at count `beat` (not an ungroup mark), if it has one there */
export const ownMarkAt = (
    marks: readonly StoredShapeRecipe[],
    beat: number,
): StoredShapeRecipe | undefined =>
    marks.find((m) => !isUngrouped(m) && sameBeat(m.beat, beat));

/**
 * Whether the shape's own mark at a walk's end, `end`, owns the walk's end spots there (P8): a
 * mark the designer placed, turned (a turn as drawn) or another loop than the one the walk goes
 * round where it starts (`starts`: the mark in force there now and before the edit, so an edit
 * that deals the start shape again, a member added there, doesn't make the walk's own mark look
 * like the designer's). It owns the end spots of the members it lists. One it doesn't list keeps
 * the end spot the walk gave it but leaves the walk (`offSpot`): it walks straight there. A mark of
 * that loop with no turn is the walk's own, written as members joined or left the shape there (a
 * member dragged off its end spot, `boxMembership.ts`): the walk keeps its end spots, and the mark
 * follows the walk (`followEndMarksInTransaction`).
 */
export function ownsEndSpots(
    end: LoopMark,
    starts: readonly (LoopMark | undefined)[],
): boolean {
    if (drawnTurnOf(end.params) !== undefined) return true;
    return !starts.some((s) => s && !isUngrouped(s) && sameLoop(end, s));
}

/**
 * Where the shape whose marks are `marks` changes inside a walk's window `(start, end]`, so it
 * isn't walked round there (a walk goes round a shape as it stands): `end` when its only change is
 * a mark the designer placed at the window's end (the bean, P8: Make shape match previous page
 * there takes it away), `inside` for any other mark of it in the window, or null for none. The
 * walk's own mark at the window's end (`ownsEndSpots`, written as a member was dragged off its end
 * spot) isn't a change: walking again writes over it. The walk writer's refusal and the slide's
 * (K29).
 */
export function walkChangeAt(
    marks: readonly StoredShapeRecipe[],
    start: number,
    end: number,
): "inside" | "end" | null {
    const from = markInForce(marks, start);
    const changes = marks.filter(
        (m) =>
            m.beat > start + 1e-9 &&
            m.beat <= end + 1e-9 &&
            !(from && sameBeat(m.beat, end) && !ownsEndSpots(m, [from])),
    );
    if (changes.length === 0) return null;
    return from && changes.every((m) => sameBeat(m.beat, end))
        ? "end"
        : "inside";
}

/** Whether the shape whose marks are `marks` changes inside a walk's window (`walkChangeAt`) */
export const changesInsideWalk = (
    marks: readonly StoredShapeRecipe[],
    start: number,
    end: number,
): boolean => walkChangeAt(marks, start, end) !== null;

/**
 * The slot member `marcherId` starts a walk from at `start`, in `mark` with loop `loop`: the spot it
 * stands on there. At the mark's own count that's its listed slot; on a count the shape only
 * carries, any spot (a carried shape's members may stand on each other's spots after a walk), one
 * walker to a spot (`spotHolders`). `undefined` when it isn't listed; `offSpot` when it doesn't
 * stand on its spot there (dragged off it, a window starting mid-move), and `sharedSpot` when the
 * spot it stands on is another member's, so it doesn't walk round (D6).
 */
export function startSlot(
    mark: StoredShapeRecipe,
    loop: KindLoop,
    marcherId: number,
    start: number,
    positionAt: PositionAt,
): number | "offSpot" | "sharedSpot" | undefined {
    const listed = mark.members.find((m) => m.marcherId === marcherId);
    if (!listed) return undefined;
    const at = positionAt(marcherId, start);
    if (sameBeat(mark.beat, start))
        return onSpot(at, loopSpot(loop, listed.slot))
            ? listed.slot
            : "offSpot";
    const slot = spotUnder(loop, at);
    if (slot === null) return "offSpot";
    return spotHolders(mark, loop, start, positionAt).get(slot) === marcherId
        ? slot
        : "sharedSpot";
}

/** The spot of `loop` that `at` stands on, or null when it's on none */
function spotUnder(loop: KindLoop, at: readonly [number, number]) {
    const n = loopSpots(loop);
    for (let slot = 0; slot < n; slot++)
        if (onSpot(at, loopSpot(loop, slot))) return slot;
    return null;
}

/** `spotHolders`, kept for one read of a mark (its object) and one `positionAt` */
const holdersRead = new WeakMap<
    StoredShapeRecipe,
    WeakMap<PositionAt, Map<number, Map<number, number>>>
>();

/**
 * Who walks from each spot of `mark`'s loop `loop` on a count `start` it's only carried to, by slot:
 * where two of its members stand on one spot (a walk before can leave them so), the one the mark
 * lists on that slot, else the first it lists. Read once per mark and `positionAt`: each member's
 * start asks it.
 */
function spotHolders(
    mark: StoredShapeRecipe,
    loop: KindLoop,
    start: number,
    positionAt: PositionAt,
): ReadonlyMap<number, number> {
    let byReader = holdersRead.get(mark);
    if (!byReader) holdersRead.set(mark, (byReader = new WeakMap()));
    let byStart = byReader.get(positionAt);
    if (!byStart) byReader.set(positionAt, (byStart = new Map()));
    const read = byStart.get(start);
    if (read) return read;
    const on = mark.members.map((m) => ({
        listed: m,
        slot: spotUnder(loop, positionAt(m.marcherId, start)),
    }));
    const holders = new Map<number, number>();
    for (const { listed, slot } of on)
        if (slot !== null && slot === listed.slot)
            holders.set(slot, listed.marcherId);
    for (const { listed, slot } of on)
        if (slot !== null && !holders.has(slot))
            holders.set(slot, listed.marcherId);
    byStart.set(start, holders);
    return holders;
}

/**
 * The walk a link says (see the module comment), from the rows alone. `claimed(m, after, upTo)`
 * says whether another shape lists marcher `m` at a count in `(after, upTo]`: since the shape's
 * mark (it isn't this shape's member any more), or inside the move (`taken`). `bend` puts the
 * whole walk's ends where its walker stands and lands (`deriveSites`) before a part of a walk cut
 * in two is taken from it; it's told the slot of the loop the whole walk lands on.
 */
export function deriveWalk(
    site: Pick<WalkSite, "link" | "lane" | "marcherId">,
    marks: MarksByShape,
    claimed: (marcherId: number, after: number, upTo: number) => boolean,
    positionAt: PositionAt,
    walkStart: number | null = site.lane?.start ?? null,
    bend: (whole: ExactPath, endSlot: number) => ExactPath = (whole) => whole,
): Derived {
    const { link, lane, marcherId } = site;
    if (!lane) return { ended: "notOwnPath" };
    if (marcherId === null || lane.ftl) return { ended: "noWalker" };
    if (walkStart === null) return { ended: "partBeforeGone" };
    const mark = markInForce(marks.get(link.shapeKey) ?? [], walkStart);
    if (!mark) return { ended: "noShape" };
    if (isUngrouped(mark)) return { ended: "ungrouped" };
    if (!mark.members.some((m) => m.marcherId === marcherId))
        return { ended: "notMember" };
    if (
        !sameBeat(mark.beat, lane.start) &&
        claimed(marcherId, mark.beat, lane.start)
    )
        return { ended: "notMember" };
    if (claimed(marcherId, lane.start, lane.end)) return { ended: "taken" };
    const loop = loopOf(mark);
    if (!loop) return { ended: "noLoop" };
    // A loop with more or fewer spots keeps the walk's slide as a fraction of it, scaled from how
    // it was slid (`slidAs`)
    const n = loopSpots(loop);
    const slid = slidAs(link);
    const spots = slid ? scaledSpots(slid.spots, slid.n, n) : link.spots;
    if (!isWalkCount(n, spots)) return { ended: "noLoop" };
    const slot = startSlot(mark, loop, marcherId, walkStart, positionAt);
    if (slot === undefined) return { ended: "notMember" };
    // It walks from the spot it stands on: off it there, or on another member's, it leaves (D6)
    if (typeof slot === "string") return { ended: slot };
    const ticks = Math.round((lane.end - lane.start) * TICKS_PER_BEAT);
    // The whole walk, its ends put on its walker's spots (`bend`), and then this part of it, so
    // the parts of a walk cut in two play as the whole
    const endSlot = walkEndSlot(n, slot, spots);
    const round = loopWalkPath(loop, slot, spots, link.part?.of ?? ticks);
    const whole = round && bend(round, endSlot);
    const path = whole && (link.part ? partOf(whole, link.part, ticks) : whole);
    if (!path) return { ended: "noLoop" };
    const end = loopSpot(loop, endSlot)!;
    return { path, endSlot, endAt: [end.x, end.y], spots, n };
}

/**
 * The stretch `part` of the whole walk `whole` (`part.of` ticks long), played over `ticks`: cut
 * where the split cut it (`splitExactPath`, so arcs stay arcs), its keys stretched to its own move
 */
function partOf(
    whole: ExactPath,
    part: WalkPart,
    ticks: number,
): ExactPath | null {
    const last = whole.keys[whole.keys.length - 1]!.tick;
    if (part.of !== last || part.to > last) return null;
    let path: ExactPath | null = whole;
    if (part.to < last) path = splitExactPath(path, part.to).before;
    if (path && part.from > 0) path = splitExactPath(path, part.from).after;
    if (!path || !(ticks >= 1)) return null;
    return path.keys[path.keys.length - 1]!.tick === ticks
        ? path
        : retimeExactPath(path, ticks);
}

/**
 * Where the walk `site` is a part of starts: its own move's start, or for a later part of a walk
 * cut in two the start of its first part, found back through the parts before it (each linked on
 * the move ending where the next starts, the same walk and the stretch just before). Null when a
 * part before isn't linked any more.
 */
export function walkStartOfSite<
    S extends Pick<WalkSite, "link" | "lane" | "marcherId">,
>(site: S, everyone: readonly S[]): number | null {
    let at = site;
    for (let i = 0; i <= everyone.length; i++) {
        if (!at.lane) return null;
        const part = at.link.part;
        if (!part || part.from === 0) return at.lane.start;
        const before = partBefore(at, everyone);
        if (!before) return null;
        at = before;
    }
    return null;
}

/**
 * The part of a walk cut in two just before `site` (see `walkStartOfSite`), or undefined for a
 * whole walk, a first part, or one whose part before isn't linked any more
 */
function partBefore<S extends Pick<WalkSite, "link" | "lane" | "marcherId">>(
    site: S,
    everyone: readonly S[],
): S | undefined {
    const part = site.link.part;
    const lane = site.lane;
    if (!part || part.from === 0 || !lane) return undefined;
    return everyone.find(
        (o) =>
            o !== site &&
            o.lane !== null &&
            o.marcherId === site.marcherId &&
            o.link.shapeKey === site.link.shapeKey &&
            o.link.spots === site.link.spots &&
            o.link.part?.of === part.of &&
            o.link.part.to === part.from &&
            sameBeat(o.lane.end, lane.start),
    );
}

/** Whether `a` and `b` may be parts of one walk cut in two: the same member, walk and length */
const sameCutWalk = (
    a: Pick<WalkSite, "link" | "marcherId">,
    b: Pick<WalkSite, "link" | "marcherId">,
): boolean =>
    a.link.part !== undefined &&
    b.link.part !== undefined &&
    a.marcherId === b.marcherId &&
    a.link.shapeKey === b.link.shapeKey &&
    a.link.spots === b.link.spots &&
    a.link.part.of === b.link.part.of;

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** Where-clause for the walks' links */
const isWalkLink = () =>
    and(
        eq(schema.timeline_route_sources.kind, "recipe"),
        sql`json_extract(${schema.timeline_route_sources.data}, '$.role') = ${SHAPE_WALK_ROLE}`,
    );

/**
 * SQL: whether route `routeId` (a column) is a walk's, linked to its shape. Basic doesn't count its
 * lane as a drawn path (`basicRows.ts`): a Basic edit that deletes its row ends the walk
 * (`dropWalkLanesInTransaction`), as a turning shape's rider lane is the shape's (#355).
 */
export const isWalkRouteSql = (routeId: SQL): SQL =>
    sql`EXISTS (SELECT 1 FROM timeline_route_sources ws WHERE ws.route_id = ${routeId} AND ws.kind = 'recipe' AND json_extract(ws.data, '$.role') = ${SHAPE_WALK_ROLE})`;

/**
 * SQL: whether route `routeId` is a whole walk round a shape that goes whole times round it
 * (#1208), so it ends where it starts: set back there, it stays a walk (P8)
 */
export const isLapRouteSql = (routeId: SQL): SQL =>
    sql`EXISTS (SELECT 1 FROM timeline_route_sources ws WHERE ws.route_id = ${routeId} AND ws.kind = 'recipe' AND json_extract(ws.data, '$.role') = ${SHAPE_WALK_ROLE} AND json_extract(ws.data, '$.part') IS NULL AND json_extract(ws.data, '$.n') > 0 AND json_extract(ws.data, '$.spots') % json_extract(ws.data, '$.n') = 0)`;

/**
 * SQL: whether route `routeId` is a later part of a walk round a shape cut in two (#1208): it
 * starts where the part before leaves it, which an edit of the walk's end can move (Make shape
 * match previous page taking a bean's frame away), so an end spot set back where it starts now is
 * set, and the walk stays (`timelinePointMoves.ts`)
 */
export const isLaterWalkPartRouteSql = (routeId: SQL): SQL =>
    sql`EXISTS (SELECT 1 FROM timeline_route_sources ws WHERE ws.route_id = ${routeId} AND ws.kind = 'recipe' AND json_extract(ws.data, '$.role') = ${SHAPE_WALK_ROLE} AND json_extract(ws.data, '$.part.from') > 0)`;

/**
 * Which of `marcherIds` walk whole times round a shape (`isLapRouteSql`) over a move inside
 * `range` that ends at its end: set back where the range starts, such a walk stays a walk (P8),
 * rather than being taken out of the page as a move that goes nowhere
 * (`moveMarchersInRangeInTransaction`)
 */
export async function lapsEndingAt(
    db: DbConnection | DbTransaction,
    range: { readonly start: number; readonly end: number },
    marcherIds: readonly number[],
): Promise<Set<number>> {
    if (marcherIds.length === 0) return new Set();
    // Raw rows: objects or arrays, as the driver returns them
    const rows = await db.all<{ marcherId: number } | [number]>(sql`
        SELECT DISTINCT a.marcher_id AS marcherId FROM timeline_assignments a
          JOIN timeline_lanes l
            ON l.transition_id = a.transition_id AND l.slot_index = a.slot_index
         WHERE a.marcher_id IN (${sql.join(
             marcherIds.map((id) => sql`${id}`),
             sql`, `,
         )})
           AND abs(a.end_beat - ${range.end}) < 1e-9
           AND a.start_beat >= ${range.start} - 1e-9
           AND ${isLapRouteSql(sql`l.route_id`)}`);
    return new Set(rows.map((r) => (Array.isArray(r) ? r[0] : r.marcherId)));
}

/**
 * **A Basic edit of a walker's row ends its walk** (#1208): the own lanes of `slots` that walk
 * round a shape go, with their routes and links, so the rows walk straight to wherever the edit
 * puts them. Walking round the shape again lays a new walk after it. Other lanes are left alone.
 * Basic calls it for rows it deletes; an end spot it only moves is the upkeep's to judge (P8).
 */
export async function dropWalkLanesInTransaction(
    tx: DbTransaction,
    slots: readonly { transitionId: number; slotIndex: number }[],
): Promise<void> {
    if (slots.length === 0) return;
    const L = schema.timeline_lanes;
    const transitionIds = [...new Set(slots.map((s) => s.transitionId))];
    const wanted = new Set(
        slots.map((s) => `${s.transitionId}:${s.slotIndex}`),
    );
    const lanes = (
        await tx
            .select({
                id: L.id,
                routeId: L.route_id,
                transitionId: L.transition_id,
                slot: L.slot_index,
            })
            .from(L)
            .where(
                and(
                    inArray(L.transition_id, transitionIds),
                    isNull(L.offset_x),
                    isWalkRouteSql(sql`${L.route_id}`),
                ),
            )
            .all()
    ).filter((l) => wanted.has(`${l.transitionId}:${l.slot}`));
    if (lanes.length === 0) return;
    const S = schema.timeline_route_sources;
    await tx.delete(S).where(
        and(
            inArray(
                S.route_id,
                lanes.map((l) => l.routeId),
            ),
            isWalkLink(),
        ),
    );
    await tx.delete(L).where(
        inArray(
            L.id,
            lanes.map((l) => l.id),
        ),
    );
    await sweepOrphanRoutesInTransaction(tx);
}

/**
 * The moves' slots (`slotKey`) whose own lanes walk round a shape: their end spots are the walk's,
 * written by the walk writer or the upkeep as the walk goes, never a stop the member set by hand
 * (the turn planner's `wrote`)
 */
export async function walkSlotsOf(
    db: DbConnection | DbTransaction,
): Promise<Set<string>> {
    const L = schema.timeline_lanes;
    const rows = await db
        .select({ transitionId: L.transition_id, slot: L.slot_index })
        .from(L)
        .where(and(isNull(L.offset_x), isWalkRouteSql(sql`${L.route_id}`)))
        .all();
    return new Set(rows.map((r) => slotKey(r.transitionId, r.slot)));
}

/** Whether the show has any walk round a shape: one cheap read, so an edit of a show without is free */
export async function hasShapeWalks(
    db: DbConnection | DbTransaction,
): Promise<boolean> {
    const row = await db
        .select({ id: schema.timeline_route_sources.id })
        .from(schema.timeline_route_sources)
        .where(isWalkLink())
        .limit(1)
        .get();
    return row !== undefined;
}

/**
 * Every walk's link by the route it's on, for the field to tell a walk round a shape where it
 * draws one (bean council P9): the links alone, no lanes
 */
export async function readWalkLinks(
    db: DbConnection | DbTransaction,
): Promise<Map<number, ShapeWalkLink>> {
    const S = schema.timeline_route_sources;
    const rows = await db
        .select({ routeId: S.route_id, data: S.data })
        .from(S)
        .where(isWalkLink())
        .orderBy(S.id)
        .all();
    const out = new Map<number, ShapeWalkLink>();
    for (const row of rows) {
        const link = walkLinkOf(row.data);
        if (link && !out.has(row.routeId)) out.set(row.routeId, link);
    }
    return out;
}

/** Who starts each slot of `transitionIds`: the rows starting with their move */
async function foundersOf(
    db: DbConnection | DbTransaction,
    transitionIds: readonly number[],
) {
    const A = schema.timeline_assignments;
    const T = schema.timeline_transitions;
    const ids = [...new Set(transitionIds)];
    if (ids.length === 0) return [];
    return await db
        .select({
            transitionId: A.transition_id,
            slot: A.slot_index,
            marcherId: A.marcher_id,
            start: A.start_beat,
        })
        .from(A)
        .innerJoin(T, eq(T.id, A.transition_id))
        .where(
            and(inArray(A.transition_id, ids), eq(A.start_beat, T.start_beat)),
        )
        .orderBy(A.id)
        .all();
}

/** Every walk link, with its route, lane and who walks it (`WalkSite`) */
async function readWalkSites(
    db: DbConnection | DbTransaction,
): Promise<WalkSite[]> {
    const S = schema.timeline_route_sources;
    const R = schema.timeline_routes;
    const L = schema.timeline_lanes;
    const T = schema.timeline_transitions;
    const rows = await db
        .select({
            linkId: S.id,
            routeId: S.route_id,
            data: S.data,
            // Only whether it has one: the paths are read for the walks an edit affects
            hasExact: sql<number>`${R.exact_path} IS NOT NULL`,
            laneOffset: L.offset_x,
            transitionId: L.transition_id,
            slot: L.slot_index,
            start: T.start_beat,
            end: T.end_beat,
            style: T.path_style,
        })
        .from(S)
        .innerJoin(R, eq(R.id, S.route_id))
        .leftJoin(L, eq(L.route_id, S.route_id))
        .leftJoin(T, eq(T.id, L.transition_id))
        .where(isWalkLink())
        .orderBy(S.id)
        .all();
    const founders = await foundersOf(
        db,
        rows.flatMap((r) => (r.transitionId === null ? [] : [r.transitionId])),
    );
    const sites: WalkSite[] = [];
    const seen = new Set<number>();
    for (const row of rows) {
        // A route walks one own lane (I-LN4); a second row would be a second lane on it
        if (seen.has(row.linkId)) continue;
        seen.add(row.linkId);
        const link = walkLinkOf(row.data);
        if (!link) continue;
        const own =
            row.transitionId !== null &&
            row.laneOffset === null &&
            row.slot !== null &&
            row.start !== null &&
            row.end !== null;
        const lane = own
            ? {
                  transitionId: row.transitionId!,
                  slot: row.slot!,
                  start: row.start!,
                  end: row.end!,
                  ftl: row.style === "follow_the_leader",
              }
            : null;
        const founder = lane
            ? founders.find(
                  (f) =>
                      f.transitionId === lane.transitionId &&
                      f.slot === lane.slot,
              )
            : undefined;
        sites.push({
            linkId: row.linkId,
            routeId: row.routeId,
            link,
            lane: row.hasExact ? lane : null,
            marcherId: founder?.marcherId ?? null,
        });
    }
    return sites;
}

/** The marks of `shapeKeys`, each shape's in count order */
export async function marksOf(
    db: DbConnection | DbTransaction,
    shapeKeys: Iterable<number>,
): Promise<Map<number, StoredShapeRecipe[]>> {
    const out = new Map<number, StoredShapeRecipe[]>();
    for (const mark of await readShapeMarks(db, [...new Set(shapeKeys)])) {
        const list = out.get(mark.shapeKey) ?? [];
        list.push(mark);
        out.set(mark.shapeKey, list);
    }
    for (const list of out.values())
        list.sort((a, b) => a.beat - b.beat || a.id - b.id);
    return out;
}

/**
 * Whether a shape other than `shapeKey` (an ungroup mark too) lists `marcherId` at a count in
 * `(after, upTo]`: a later shape takes its members (ADR 0006 §9.1)
 */
export function claimedBy(
    db: DbConnection | DbTransaction,
): (
    shapeKey: number,
) => (marcherId: number, after: number, upTo: number) => Promise<boolean> {
    return (shapeKey) => async (marcherId, after, upTo) => {
        const r = schema.timeline_shape_recipes;
        const m = schema.timeline_shape_recipe_marchers;
        const row = await db
            .select({ id: r.id })
            .from(r)
            .innerJoin(m, eq(m.recipe_id, r.id))
            .where(
                and(
                    eq(m.marcher_id, marcherId),
                    sql`${r.beat} > ${after + 1e-9}`,
                    lte(r.beat, upTo + 1e-9),
                    sql`${r.shape_key} <> ${shapeKey}`,
                    notInArray(r.kind, [...ORDER_MARK_KINDS]),
                ),
            )
            .limit(1)
            .get();
        return row !== undefined;
    };
}

/** The stored end spot of each of `sites`' slots, by `slotKey` */
async function endSpotsOf(
    db: DbConnection | DbTransaction,
    sites: readonly Pick<WalkSite, "lane">[],
): Promise<Map<string, [number, number]>> {
    const ids = [
        ...new Set(sites.flatMap((s) => (s.lane ? [s.lane.transitionId] : []))),
    ];
    const out = new Map<string, [number, number]>();
    if (ids.length === 0) return out;
    const D = schema.timeline_slot_destinations;
    for (const row of await db
        .select()
        .from(D)
        .where(inArray(D.transition_id, ids))
        .all())
        out.set(slotKey(row.transition_id, row.slot_index), [row.x, row.y]);
    return out;
}

/**
 * `path` with its first point on `from` where that's a hair off it (within `ON_SPOT`: a member
 * standing on its spot, not quite on the dot) and its last on `to` (null: where it is), so the walk
 * plays exactly as stored; `path` itself when they're there already, or when moving them would
 * break a rule of exact paths. A `from` further off is left: that member isn't on its spot (or, for
 * a later part of a cut walk, the part before hasn't been worked out yet)
 */
function onTheirSpots(
    path: ExactPath,
    from: readonly [number, number],
    to: readonly [number, number] | null,
): ExactPath {
    const start = samePlace(from, path.from) ? from : path.from;
    const bent = exactPathOnSpots(
        path,
        [start[0], start[1]],
        to ? [to[0], to[1]] : exactEnd(path),
    );
    return bent === path || checkExactPath(bent).length > 0 ? path : bent;
}

/**
 * The walkers of `sites` (each starting at `starts`) another shape took (`claimedBy`): between
 * their shape's mark and their move's start, or inside their move, as `marcher:after:upTo` keys
 */
async function takenAhead(
    db: DbConnection | DbTransaction,
    sites: readonly Pick<WalkSite, "link" | "lane" | "marcherId">[],
    starts: readonly (number | null)[],
    marks: MarksByShape,
): Promise<Set<string>> {
    const taken = new Set<string>();
    const ask = claimedBy(db);
    const note = async (
        shapeKey: number,
        marcherId: number,
        after: number,
        upTo: number,
    ) => {
        if (await ask(shapeKey)(marcherId, after, upTo))
            taken.add(`${marcherId}:${after}:${upTo}`);
    };
    for (const [i, site] of sites.entries()) {
        const start = starts[i];
        const { lane, marcherId } = site;
        if (!lane || marcherId === null || start == null) continue;
        const key = site.link.shapeKey;
        await note(key, marcherId, lane.start, lane.end);
        const mark = markInForce(marks.get(key) ?? [], start);
        if (mark && !sameBeat(mark.beat, lane.start))
            await note(key, marcherId, mark.beat, lane.start);
    }
    return taken;
}

/**
 * The last part of the whole walk `site` is a part of: `site` itself for a whole walk, or for an
 * earlier part of a walk cut in two its last part, found on through the parts after it (each
 * linked on the move starting where the one before ends). `broken` where a part after isn't linked
 * any more: `last` is then the last part found. Null for a site with no lane.
 */
function lastPartOf<S extends Pick<WalkSite, "link" | "lane" | "marcherId">>(
    site: S,
    everyone: readonly S[],
): { readonly last: S; readonly broken: boolean } | null {
    let at = site;
    for (let i = 0; i <= everyone.length; i++) {
        const lane = at.lane;
        if (!lane) return null;
        const part = at.link.part;
        if (!part || part.to === part.of) return { last: at, broken: false };
        const next = everyone.find(
            (o) =>
                o !== at &&
                o.lane !== null &&
                o.marcherId === at.marcherId &&
                o.link.shapeKey === at.link.shapeKey &&
                o.link.spots === at.link.spots &&
                o.link.part?.of === part.of &&
                o.link.part.from === part.to &&
                sameBeat(o.lane.start, lane.end),
        );
        if (!next) return { last: at, broken: true };
        at = next;
    }
    return null;
}

/**
 * Where the whole walk `site` is a part of ends (`lastPartOf`): its last part's move's end. Where a
 * part after isn't linked any more, the count the rest of the walk would end at, played at the
 * pace of the last part found.
 */
export function walkEndOfSite<
    S extends Pick<WalkSite, "link" | "lane" | "marcherId">,
>(site: S, everyone: readonly S[]): number | null {
    const found = lastPartOf(site, everyone);
    if (!found) return null;
    const lane = found.last.lane!;
    const part = found.last.link.part;
    if (!found.broken || !part) return lane.end;
    const ticks = Math.round((lane.end - lane.start) * TICKS_PER_BEAT);
    const rest = Math.round(
        ((part.of - part.to) * ticks) / (part.to - part.from),
    );
    return lane.end + rest / TICKS_PER_BEAT;
}

/** What a walk rides to the shape where it ends (`walkFrameOf`) */
type WalkFrameOf =
    | { readonly frame: RouteFrame | null }
    | { readonly ended: WalkEndReason };

/**
 * Asks once per pair of marks (P8): `ownsEndSpots` and `walkFrameBetween` read every spot of both
 * marks' loops, and every walker of a shape asks the same
 */
interface MarkPairs {
    readonly owns: Map<string, boolean>;
    readonly frames: Map<string, WalkFrameOf>;
    /** `landingSlotsOf`, by the two marks' `pairKey` and the walk's start */
    readonly slots: Map<string, WalkSlots>;
}

const newMarkPairs = (): MarkPairs => ({
    owns: new Map(),
    frames: new Map(),
    slots: new Map(),
});

/**
 * Which slot of the designer's mark where a walk ends the walk lands each of its members on (P8,
 * `landingSlotsOf`): `paired` where that mark and the mark in force where the walk starts have as
 * many spots, so the frame takes each spot of the one onto the same slot of the other (fitted to
 * them, `walkFrameBetween`) and the walk lands a member on the slot it reaches round the loop;
 * otherwise the members the walk doesn't land on the spots the mark lists them on (`off`).
 */
type WalkSlots = "paired" | { readonly off: ReadonlySet<number> };

/**
 * Which slots the walk round `from` (the mark in force where it starts, at count `start`) lands its
 * members on in the designer's mark `end` where it ends (`WalkSlots`). Where the two have different
 * counts (a member added or taken out at one of them) the frame is read from the marks' own frames
 * and their spots don't pair up, so the members both list are paired instead: ranked round the loop
 * by the spot each stands on where the walk starts, and round `end` by the slot it lists them on.
 * The walk keeps them in order round the loop, so the rotation between the two rankings more than
 * half of them share is the walk's, and a member off it (members swapped there) is off the walk.
 * With no rotation shared by more than half of them (a listing mirrored, or a member moved half
 * way round), the walk can't be told from the listing: all of them are off it, and walk straight
 * to their spots rather than cross the form. Worked out once per pair of marks and start
 * (`reads.pairs`).
 */
function landingSlotsOf(
    reads: Pick<WalkReads, "pairs" | "positionAt">,
    end: StoredShapeRecipe,
    from: StoredShapeRecipe,
    start: number,
): WalkSlots {
    const key = `${pairKey([end, from])}@${start}`;
    const known = reads.pairs.slots.get(key);
    if (known) return known;
    const fromLoop = loopOf(from);
    const endLoop = loopOf(end);
    let out: WalkSlots = { off: new Set() };
    if (fromLoop && endLoop && loopSpots(fromLoop) === loopSpots(endLoop))
        out = "paired";
    else if (fromLoop && endLoop) {
        const both = end.members.flatMap((m) => {
            const slot = startSlot(
                from,
                fromLoop,
                m.marcherId,
                start,
                reads.positionAt,
            );
            return typeof slot === "number"
                ? [{ marcherId: m.marcherId, from: slot, to: m.slot }]
                : [];
        });
        out = { off: outOfTurn(both) };
    }
    reads.pairs.slots.set(key, out);
    return out;
}

/**
 * Of `members` (each on slot `from` of one loop and `to` of another), the ones off the rotation
 * more than half of them share between their order round the one and round the other
 * (`landingSlotsOf`); all of them where no rotation is
 */
function outOfTurn(
    members: readonly { marcherId: number; from: number; to: number }[],
): ReadonlySet<number> {
    const k = members.length;
    const bySource = [...members].sort((a, b) => a.from - b.from);
    const targetRank = new Map(
        [...members]
            .sort((a, b) => a.to - b.to)
            .map((m, i) => [m.marcherId, i]),
    );
    const shifts = bySource.map(
        (m, i) => (((targetRank.get(m.marcherId)! - i) % k) + k) % k,
    );
    const count = new Map<number, number>();
    for (const shift of shifts) count.set(shift, (count.get(shift) ?? 0) + 1);
    const [best, shared] = [...count.entries()].reduce(
        (a, b) => (b[1] > a[1] ? b : a),
        [0, 0],
    );
    if (shared * 2 <= k) return new Set(members.map((m) => m.marcherId));
    return new Set(
        bySource.filter((_, i) => shifts[i] !== best).map((m) => m.marcherId),
    );
}

/**
 * Whether the walk round `from` lands `marcherId` on the spot the designer's mark `end` where it
 * ends lists it on (P8): on the same slot as the one it reaches round the loop, `endSlot`, where
 * the marks have as many spots, else in turn with the others (`landingSlotsOf`). A member `end`
 * doesn't list isn't asked here: it leaves (`offSpot`, `placeWalk`).
 */
function landsOnItsSlot(
    reads: Pick<WalkReads, "pairs" | "positionAt">,
    end: StoredShapeRecipe,
    from: StoredShapeRecipe | undefined,
    start: number,
    marcherId: number,
    endSlot: number,
): boolean {
    const listed = end.members.find((m) => m.marcherId === marcherId);
    if (!listed || !from) return true;
    const slots = landingSlotsOf(reads, end, from, start);
    return slots === "paired"
        ? listed.slot === endSlot
        : !slots.off.has(marcherId);
}

/** The ids of `marks` as one key (none for a missing one) */
const pairKey = (marks: readonly (StoredShapeRecipe | undefined)[]): string =>
    marks.map((m) => m?.id ?? "").join(":");

/** `ownsEndSpots(end, starting)`, asked once per marks (`pairs`) */
function ownsEndSpotsOnce(
    pairs: MarkPairs,
    end: StoredShapeRecipe,
    starting: readonly (StoredShapeRecipe | undefined)[],
): boolean {
    const key = pairKey([end, ...starting]);
    let owns = pairs.owns.get(key);
    if (owns === undefined) {
        owns = ownsEndSpots(end, starting);
        pairs.owns.set(key, owns);
    }
    return owns;
}

/**
 * The frame a whole walk rides (P8, `walkFrameBetween`): from the shape where it starts
 * (`starting[0]`, the mark in force there) to the designer's own mark of it, `end`, where the
 * whole walk ends (`ownsEndSpots`, read against `starting`, the marks in force there now and
 * before the edit). Null for none: no such mark, or no change of pose. `anotherForm` when that
 * mark is another form, or a frame no route can hold. Worked out once per marks (`pairs`).
 */
function walkFrameOf(
    pairs: MarkPairs,
    end: StoredShapeRecipe | undefined,
    starting: readonly (StoredShapeRecipe | undefined)[],
): WalkFrameOf {
    const from = starting[0];
    if (!from || !end || isUngrouped(from)) return { frame: null };
    const key = pairKey([end, ...starting]);
    const known = pairs.frames.get(key);
    if (known) return known;
    let out: WalkFrameOf = { frame: null };
    if (ownsEndSpotsOnce(pairs, end, starting)) {
        const carried = walkFrameBetween(from, end);
        out =
            "anotherForm" in carried ||
            (carried.frame && !validateRouteFrame(carried.frame).ok)
                ? { ended: "anotherForm" }
                : { frame: carried.frame };
    }
    pairs.frames.set(key, out);
    return out;
}

/**
 * A walk's path `path` (the whole walk's stretch this route plays, in the pose where the whole
 * walk starts) with the frame this route rides: the whole frame for a whole walk; for a part of a
 * walk cut in two, its share of the frame (`framePart`) and its stretch carried into the pose
 * where the part starts (`carryPath`), so the parts replay the whole.
 */
function carriedPart(
    path: ExactPath,
    site: Pick<WalkSite, "link">,
    frame: RouteFrame | null,
): { frame: RouteFrame | null; path: ExactPath } {
    const part = site.link.part;
    if (!frame || !part) return { frame, path };
    const u0 = part.from / part.of;
    const u1 = part.to / part.of;
    return {
        frame: framePart(frame, u0, u1),
        path: carryPath(path, frame, u0),
    };
}

/** Where a walk worked out as `d` lands on the field: its path's end, carried by its frame */
export function landsAt(
    d: Pick<Extract<Derived, { path: ExactPath }>, "path" | "frame">,
): [number, number] {
    const end = exactEnd(d.path);
    const [x, y] = d.frame ? frameMotion(d.frame).push(1, end) : end;
    return [x, y];
}

/**
 * Whether a move of `marcherId`'s own plays over part of the walk on `lane` (`ownMove`): a row
 * of its, in another move, on a higher layer than its row in the walk's move, runs inside the
 * walk's move (an Expert move set there; the highest layer plays, R-2). A row on a lower layer is
 * under the walk, and one only touching the walk's start or end doesn't overlap it. A joiner with
 * no row in the walk's move yet has nothing to compare, so it isn't checked.
 */
async function playedOver(
    db: DbConnection | DbTransaction,
    marcherId: number,
    lane: NonNullable<WalkSite["lane"]>,
): Promise<boolean> {
    const row = await db.get<{ found: number } | undefined>(sql`
        SELECT 1 AS found FROM timeline_assignments over_row
          JOIN timeline_assignments own ON own.marcher_id = over_row.marcher_id
         WHERE over_row.marcher_id = ${marcherId}
           AND own.transition_id = ${lane.transitionId}
           AND over_row.transition_id <> ${lane.transitionId}
           AND over_row.layer > own.layer
           AND over_row.start_beat < ${lane.end} - 1e-9
           AND over_row.end_beat > ${lane.start} + 1e-9
         LIMIT 1`);
    return row !== undefined;
}

/** Which of `sites` (by index) a move of their member's own plays over (`playedOver`) */
async function playedOverAhead(
    db: DbConnection | DbTransaction,
    sites: readonly Pick<WalkSite, "lane" | "marcherId">[],
): Promise<Set<number>> {
    const over = new Set<number>();
    for (const [i, { lane, marcherId }] of sites.entries())
        if (
            lane &&
            marcherId !== null &&
            (await playedOver(db, marcherId, lane))
        )
            over.add(i);
    return over;
}

/**
 * Where a walk (or a part of one) whose move's end spot is `stored` lands, given that the walk
 * itself lands at `lands`: on its end spot where that's on the walk's end too, or where the
 * designer's mark there owns the end spots (`owned`, P8: the whole walk is put onto them by its frame). Null
 * to leave the walk's end where it is.
 */
const landingOf = (
    stored: [number, number] | null,
    owned: boolean,
    lands: readonly [number, number],
): [number, number] | null =>
    stored && (owned || samePlace(stored, lands)) ? stored : null;

/** What working out the walks of `deriveSites` reads, once for them all */
interface WalkReads {
    readonly marks: MarksByShape;
    /** The shapes' marks before the edit, if any (`ownsEndSpots`) */
    readonly before: MarksByShape | null;
    readonly everyone: readonly Pick<WalkSite, "link" | "lane" | "marcherId">[];
    /** The moves' end spots, by `slotKey` */
    readonly ends: ReadonlyMap<string, [number, number]>;
    readonly pairs: MarkPairs;
    readonly positionAt: PositionAt;
    readonly claimed: (
        marcherId: number,
        after: number,
        upTo: number,
    ) => boolean;
}

/**
 * Works out the walk `site` (`deriveWalk`), starting at `start` (its first part's start), whose
 * whole walk's last part is `last` (`lastPartOf`); `over`: a move of its member's own plays over
 * it (`ownMove`)
 */
function deriveSite(
    reads: WalkReads,
    site: Pick<WalkSite, "link" | "lane" | "marcherId">,
    start: number | null,
    last: {
        readonly last: Pick<WalkSite, "lane">;
        readonly broken: boolean;
    } | null,
    over: boolean,
): Derived {
    const shape = reads.marks.get(site.link.shapeKey) ?? [];
    const was = reads.before?.get(site.link.shapeKey);
    const starting =
        start === null
            ? []
            : [
                  markInForce(shape, start),
                  was ? markInForce(was, start) : undefined,
              ];
    // A mark the designer placed at a walk's end owns the end spots there (P8); the walk's own
    // mark there doesn't
    const ownedAt = (beat: number) => {
        const mark = ownMarkAt(shape, beat);
        return mark !== undefined &&
            ownsEndSpotsOnce(reads.pairs, mark, starting)
            ? mark
            : undefined;
    };
    // The bean (P8): where the designer's own mark of the shape at the whole walk's end differs
    // from the shape where it starts, the walk rides the frame from the one to the other; another
    // form there can't be carried, so the member walks straight
    const wholeEnd = walkEndOfSite(site, reads.everyone);
    const carried = walkFrameOf(
        reads.pairs,
        wholeEnd === null ? undefined : ownMarkAt(shape, wholeEnd),
        starting,
    );
    const frame = "ended" in carried ? null : carried.frame;
    // A walk goes round the shape as it stands (the walk writer refuses one over a change,
    // `walkChangeAt`): a mark the designer placed or turned at a count inside it, cut there or not,
    // changes the shape on the way, so the whole walk ends (`markInside`). The walk's own marks
    // there follow it (`followInsideMarksInTransaction`)
    const markInside =
        start !== null &&
        wholeEnd !== null &&
        shape.some(
            (m) =>
                !isUngrouped(m) &&
                m.beat > start + 1e-9 &&
                m.beat < wholeEnd - 1e-9 &&
                !sameBeat(m.beat, start) &&
                !sameBeat(m.beat, wholeEnd) &&
                ownsEndSpotsOnce(reads.pairs, m, starting),
        );
    // The whole walk starts where its member stands and lands on its last part's end spot
    // (`landingOf`), carried by its frame, before any part is cut from it. Where the designer's mark
    // there owns that spot, the walk must take the member onto it: the walk lands it on the slot
    // that mark lists it on (`landsOnItsSlot`; a fitted frame, an oval's, misses its spots a little
    // and the last leg is bent onto them). One that lands it on another slot (members swapped
    // there), or can't be put on the spot (`onTheirSpots` keeps it as it was), can't reach it:
    // every part of it ends (`endOffWalk`), and its member walks straight
    let bent: ExactPath | null = null;
    let offWalk = false;
    const bend = (round: ExactPath, endSlot: number): ExactPath => {
        if ("ended" in carried || !last || last.broken) return round;
        const lane = last.last.lane!;
        const endMark = ownedAt(lane.end);
        const stored =
            reads.ends.get(slotKey(lane.transitionId, lane.slot)) ?? null;
        const landing = landingIn(frame, stored, endMark !== undefined, round);
        bent = onTheirSpots(
            round,
            reads.positionAt(site.marcherId!, start!),
            landing,
        );
        if (endMark === undefined || landing === null || !stored) return bent;
        offWalk =
            offItsSpot(exactEnd(bent), landing) ||
            !landsOnItsSlot(
                reads,
                endMark,
                starting[0],
                start!,
                site.marcherId!,
                endSlot,
            );
        return bent;
    };
    const d = deriveWalk(
        site,
        reads.marks,
        reads.claimed,
        reads.positionAt,
        start,
        bend,
    );
    if ("ended" in d || !site.lane) return d;
    // A member with its own stop inside the walk walks straight (D6)
    if (over) return { ended: "ownMove" };
    // So do the members of a walk whose shape changes on the way
    if (markInside) return { ended: "markInside" };
    if ("ended" in carried) return carried;
    const part = site.link.part;
    const whole: WholeWalk | undefined =
        part && bent
            ? {
                  path: bent,
                  frame,
                  from: part.from / part.of,
                  to: part.to / part.of,
              }
            : undefined;
    return placeWalk(
        reads,
        site,
        d,
        frame,
        ownedAt(site.lane.end),
        whole,
        offWalk,
    );
}

/**
 * Where the walk on `path` (in the pose where it starts) lands, pulled into that pose: its end spot
 * `stored` where it lands there (`landingOf`), carried by `frame`; null to leave its end
 */
function landingIn(
    frame: RouteFrame | null,
    stored: [number, number] | null,
    owned: boolean,
    path: ExactPath,
): [number, number] | null {
    const motion = frame ? frameMotion(frame) : null;
    const landing = landingOf(
        stored,
        owned,
        motion ? motion.push(1, exactEnd(path)) : exactEnd(path),
    );
    if (!landing || !motion) return landing;
    const [x, y] = motion.pull(landing);
    return [x, y];
}

/**
 * The walk `site` worked out as `d` (its stretch of the whole walk `frame` rides), put on its
 * member's spots: its share of the frame, starting where its member stands and landing on its end
 * spot, or leaving the walk (`offSpot`) where the designer's mark at its end, `end`, owns the end
 * spots and its member was dragged off its spot there. `whole`: the whole walk a part of a walk cut
 * in two is cut from. `offWalk`: the whole walk can't be put on an end spot the designer set
 * (`deriveSite`), so it ends (`endOffWalk`).
 */
function placeWalk(
    reads: WalkReads,
    site: Pick<WalkSite, "link" | "lane" | "marcherId">,
    d: Extract<Derived, { path: ExactPath }>,
    frame: RouteFrame | null,
    end: StoredShapeRecipe | undefined,
    whole: WholeWalk | undefined,
    offWalk: boolean,
): Derived {
    const lane = site.lane!;
    const owned = end !== undefined;
    const carried = carriedPart(d.path, site, frame);
    const stored =
        reads.ends.get(slotKey(lane.transitionId, lane.slot)) ?? null;
    // Where the designer's mark owns the end spots, the member's is its spot in that mark: dragged
    // off it (or out of the shape there, as the canvas drags it), it leaves (D6)
    const frozen = end?.members.find((m) => m.marcherId === site.marcherId);
    if (owned && stored && !(frozen && samePlace(stored, [frozen.x, frozen.y])))
        return { ended: "offSpot" };
    if (offWalk) return { ended: "endOffWalk" };
    // The path starts where the member stands (on its spot, within `ON_SPOT`), and lands on its end
    // spot (`landingOf`). Either way it plays as stored, never bent (EP-F): in a frame, its end is
    // the end spot pulled into the pose the walk is worked out in. A part of a walk cut in two is
    // already there, cut from the whole walk put on its spots (`deriveSite`), so the parts play as
    // the whole: this only puts it on them exactly
    const path = onTheirSpots(
        carried.path,
        reads.positionAt(site.marcherId!, lane.start),
        landingIn(carried.frame, stored, owned, carried.path),
    );
    return {
        ...d,
        path,
        frame: carried.frame,
        endSpot: owned ? null : stored,
        ...(whole ? { whole } : {}),
    };
}

/**
 * Works out the walks of `sites` (`deriveWalk`), reading what they need once: their shapes' marks,
 * who another shape took, where the members stand where their walks start (one resolver for them
 * all), and each walk's stored end spot (`Derived.endSpot`). A walk a move of its member's own
 * plays over ends (`ownMove`, `playedOver`). `before`: the shapes' marks before the edit, so the
 * walk's own end mark isn't taken for the designer's while the start shape is dealt again
 * (`ownsEndSpots`).
 */
export async function deriveSites(
    db: DbConnection | DbTransaction,
    sites: readonly Pick<WalkSite, "link" | "lane" | "marcherId">[],
    everyone: readonly Pick<WalkSite, "link" | "lane" | "marcherId">[] = sites,
    before: MarksByShape | null = null,
): Promise<Derived[]> {
    if (sites.length === 0) return [];
    const marks = await marksOf(
        db,
        sites.map((s) => s.link.shapeKey),
    );
    // Where each walk starts: a later part of a cut walk, at its first part's start
    const starts = sites.map((site) => walkStartOfSite(site, everyone));
    // Who another shape took, asked ahead (deriveWalk is synchronous)
    const takenKeys = await takenAhead(db, sites, starts, marks);
    // Whose walk a move of their own plays over, asked ahead too
    const over = await playedOverAhead(db, sites);
    // Where each member stands where its walk starts (it walks from its spot), read with one
    // resolver built only when a walk gets that far
    const walking = sites.some(
        (site, i) =>
            site.lane !== null && site.marcherId !== null && starts[i] != null,
    );
    const snapshot = walking ? (await readTimelineTables(db)).snapshot : null;
    let resolver: Resolver | undefined;
    const positionAt: PositionAt = (marcherId, beat) => {
        if (!snapshot) throw new Error("no walk reads where its members are");
        resolver ??= createResolver(snapshot);
        return resolver.positionAt(marcherId, beat) as [number, number];
    };
    // The last part of each whole walk, whose end spot the whole walk lands on
    const lasts = sites.map((site) => lastPartOf(site, everyone));
    const ends = await endSpotsOf(db, [
        ...sites,
        ...lasts.flatMap((l) => (l ? [l.last] : [])),
    ]);
    const reads: WalkReads = {
        marks,
        before,
        everyone,
        ends,
        pairs: newMarkPairs(),
        positionAt,
        claimed: (m, after, upTo) => takenKeys.has(`${m}:${after}:${upTo}`),
    };
    const derived = sites.map((site, i) =>
        deriveSite(
            reads,
            site,
            starts[i] ?? null,
            lasts[i] ?? null,
            over.has(i),
        ),
    );
    // A part whose part before ends ends with it, in order along each cut walk
    const order = sites
        .map((site, i) => ({ site, i }))
        .filter(({ site }) => (site.link.part?.from ?? 0) > 0)
        .sort((a, b) => a.site.link.part!.from - b.site.link.part!.from);
    for (const { site, i } of order) {
        const before = partBefore(site, sites);
        if (before && "ended" in derived[sites.indexOf(before)]!)
            derived[i] = { ended: "partBeforeGone" };
    }
    return derived;
}

/**
 * **Make shape match previous page** on shape `shapeKey`'s mark at count `beat` (P8): where each
 * of `marcherIds` whose walk round the shape ends there (a whole walk, or a cut walk's last part)
 * lands once that mark is gone, the walk static again: the spot it goes to round the shape where
 * it starts. The rest aren't listed: they go back to where the mark before put them.
 */
export async function plainWalkEndsAt(
    db: DbConnection | DbTransaction,
    shapeKey: number,
    beat: number,
    marcherIds: readonly number[],
): Promise<Map<number, [number, number]>> {
    const out = new Map<number, [number, number]>();
    if (marcherIds.length === 0 || !(await hasShapeWalks(db))) return out;
    const ids = new Set(marcherIds);
    const everyone = await readWalkSites(db);
    const sites = everyone.filter(
        (s) =>
            s.link.shapeKey === shapeKey &&
            s.lane !== null &&
            s.marcherId !== null &&
            ids.has(s.marcherId) &&
            sameBeat(s.lane.end, beat) &&
            (!s.link.part || s.link.part.to === s.link.part.of),
    );
    const derived = await deriveSites(db, sites, everyone);
    sites.forEach((site, i) => {
        const d = derived[i]!;
        if (!("ended" in d)) out.set(site.marcherId!, [d.endAt[0], d.endAt[1]]);
    });
    return out;
}

/**
 * **A walk cut in two** (Split at a count inside it): the walk link on `routeId` (the route the
 * half from the count keeps) becomes two, one per half, each the stretch of the whole walk it
 * plays (`WalkPart`), split where the count falls in it (`ticks`, each half's length). Both stay
 * linked, so the walk still follows its shape, and each half plays what it did. The half before is
 * on `beforeRouteId`; with none (that half only stands still), or a cut that leaves a stretch
 * empty, the link ends. Any other link on the route is left to its own writer.
 */
export async function cutWalkLinkInTransaction(
    tx: DbTransaction,
    {
        routeId,
        beforeRouteId,
        ticks,
    }: {
        routeId: number;
        beforeRouteId: number | null;
        ticks: { readonly before: number; readonly after: number };
    },
): Promise<void> {
    const S = schema.timeline_route_sources;
    const rows = await tx
        .select({ id: S.id, data: S.data })
        .from(S)
        .where(and(eq(S.route_id, routeId), isWalkLink()))
        .all();
    const whole = ticks.before + ticks.after;
    for (const row of rows) {
        const link = walkLinkOf(row.data);
        if (!link) continue;
        const part = link.part ?? { from: 0, to: whole, of: whole };
        const at =
            part.from +
            Math.round(((part.to - part.from) * ticks.before) / whole);
        if (beforeRouteId === null || !(at > part.from && at < part.to)) {
            await tx.delete(S).where(eq(S.id, row.id));
            continue;
        }
        await tx.insert(S).values({
            route_id: beforeRouteId,
            kind: "recipe",
            source_route_id: null,
            data: linkData({ ...link, part: { ...part, to: at } }),
        });
        await tx
            .update(S)
            .set({
                data: linkData({ ...link, part: { ...part, from: at } }),
            })
            .where(eq(S.id, row.id));
    }
}

/** A walk's route as stored: its exact path as written, and the frame it rides (P8) */
interface StoredRoute {
    readonly exact: string | null;
    readonly frame: RouteFrame | null;
}

/** The stored exact paths and frames of `routeIds` */
async function storedPaths(
    db: DbConnection | DbTransaction,
    routeIds: readonly number[],
): Promise<Map<number, StoredRoute>> {
    const R = schema.timeline_routes;
    const out = new Map<number, StoredRoute>();
    if (routeIds.length === 0) return out;
    const rows = await db
        .select({ id: R.id, exact: R.exact_path, geometry: R.geometry })
        .from(R)
        .where(inArray(R.id, [...new Set(routeIds)]))
        .all();
    for (const row of rows)
        out.set(row.id, {
            exact: row.exact,
            frame: (JSON.parse(row.geometry) as RouteGeometry).frame ?? null,
        });
    return out;
}

/** Whether the path stored as `raw` is `path` */
const samePath = (raw: string | null | undefined, path: ExactPath): boolean => {
    if (raw == null) return false;
    const written = JSON.stringify(path);
    return raw === written || JSON.stringify(JSON.parse(raw)) === written;
};

/** Whether the frame stored is `frame`, number for number (none for none) */
const sameFrame = (
    stored: RouteFrame | null | undefined,
    frame: RouteFrame | null | undefined,
): boolean => JSON.stringify(stored ?? null) === JSON.stringify(frame ?? null);

/** Whether route `stored` holds the walk `d`: its path and its frame */
const sameRoute = (
    stored: StoredRoute | undefined,
    d: Pick<Extract<Derived, { path: ExactPath }>, "path" | "frame">,
): boolean =>
    stored !== undefined &&
    samePath(stored.exact, d.path) &&
    sameFrame(stored.frame, d.frame);

/** Where the walk stored on a route lands on the field, or null when it has no exact path */
const storedLanding = (
    stored: StoredRoute | undefined,
): [number, number] | null =>
    stored?.exact == null
        ? null
        : landsAt({
              path: JSON.parse(stored.exact) as ExactPath,
              frame: stored.frame,
          });

// ---------------------------------------------------------------------------
// The invariant: walks are true
// ---------------------------------------------------------------------------

/** A link whose stored path isn't the walk it says, or doesn't play as one */
export interface UntrueWalk {
    readonly routeId: number;
    readonly marcherId: number | null;
    /**
     * What's wrong: the walk it says can't be worked out, the stored path isn't it, a part of a
     * walk cut in two doesn't play as its share of the whole walk (`notAsWhole`), or (with the
     * playback check) the path doesn't start where its walker stands at its start (`offStart`) or
     * doesn't end on its end spot (`offEnd`), so playback bends its ends onto them (EP-F), or it
     * isn't what plays (`notPlaying`: another row of its walker plays over it)
     */
    readonly problem:
        | WalkEndReason
        | "stale"
        | "notAsWhole"
        | "offStart"
        | "offEnd"
        | "notPlaying";
}

/** How far a part of a walk cut in two may play off the whole walk (a stretch carried, P8) */
const AS_WHOLE = 0.05;

/** How many points of a part of a walk cut in two the walk check plays against the whole */
const AS_WHOLE_SAMPLES = 8;

/**
 * Whether the part of a walk cut in two stored as `path` with `frame` plays as its share of the
 * whole walk `whole`, within `AS_WHOLE` at evenly spaced points of its move
 */
export function playsAsWhole(
    path: ExactPath,
    frame: RouteFrame | null,
    whole: WholeWalk,
): boolean {
    const ticks = path.keys[path.keys.length - 1]!.tick;
    const wholeTicks = whole.path.keys[whole.path.keys.length - 1]!.tick;
    const part = frame ? frameMotion(frame) : null;
    const all = whole.frame ? frameMotion(whole.frame) : null;
    for (let i = 0; i <= AS_WHOLE_SAMPLES; i++) {
        const q = i / AS_WHOLE_SAMPLES;
        const u = whole.from + (whole.to - whole.from) * q;
        const here = exactPointAt(path, q * ticks);
        const there = exactPointAt(whole.path, u * wholeTicks);
        const [x, y] = part ? part.push(q, here) : here;
        const [wx, wy] = all ? all.push(u, there) : there;
        if (Math.hypot(x - wx, y - wy) > AS_WHOLE) return false;
    }
    return true;
}

/** Whether a walk's end spot is where its path ends (or isn't the link's to keep) */
const endKept = (d: Extract<Derived, { path: ExactPath }>): boolean =>
    !d.endSpot || samePlace(d.endSpot, landsAt(d));

/**
 * Whether link `link` says the walk worked out as `d`: the same spots round, counted on a loop of
 * the same spot count (a link with no count kept says only its spots)
 */
const linkKept = (
    link: ShapeWalkLink,
    d: Extract<Derived, { path: ExactPath }>,
): boolean =>
    link.spots === d.spots && (link.n === undefined || link.n === d.n);

/** How far a walk's path may be off its walker's spots and still play as stored */
const ON_ITS_SPOTS = 1e-6;

/** Whether `a` is further from `spot` than a path may be and still play as stored */
function offItsSpot(
    a: readonly number[],
    spot: readonly [number, number],
): boolean {
    return Math.hypot(a[0]! - spot[0], a[1]! - spot[1]) > ON_ITS_SPOTS;
}

/** Where in a walk's move the playback check compares the path with what plays */
const PLAYBACK_SAMPLES = [0.25, 0.5, 0.75] as const;

/**
 * **Walks are true** (D3): every walk link's stored path is the walk it says, worked out again
 * from the rows; its end spot is where that walk ends, so the member goes the spots round the link
 * says from where it stands (D6); the link counts its spots on the loop as it is; and each part of a
 * walk cut in two plays as its share of the whole walk (`playsAsWhole`, within `AS_WHOLE`). Empty
 * when they all are; the history fuzzer checks it after every edit, undo and redo.
 *
 * The playback check (on unless `playback: false`) checks each stored path against how it plays
 * too: it starts where its walker stands at its move's start (the resolver's) and ends on its
 * row's end spot, so playback never bends its ends (EP-F). The link's upkeep keeps both after
 * every edit: a member off its start spot or end spot leaves, an end spot the walk left moves with
 * it, and a member a hair off its spot (within `ON_SPOT`) has its path put on it exactly.
 *
 * The playback check also checks each path is what the resolver plays inside its move
 * (`notPlaying` when another row of its walker plays over it; off with `playing: false`): a walk's
 * writers never leave one under another row (`clearWalkWindowInTransaction`), and a move of the
 * walker's own set inside a walk later (an Expert move) ends its link (`ownMove`).
 */
export async function walksAreTrue(
    db: DbConnection | DbTransaction,
    {
        playback = true,
        playing = true,
    }: { playback?: boolean; playing?: boolean } = {},
): Promise<UntrueWalk[]> {
    const sites = await readWalkSites(db);
    const derived = await deriveSites(db, sites);
    const stored = await storedPaths(
        db,
        sites.map((s) => s.routeId),
    );
    const out: UntrueWalk[] = [];
    const played: {
        site: WalkSite;
        path: ExactPath;
        frame: RouteFrame | null;
    }[] = [];
    sites.forEach((site, i) => {
        const d = derived[i]!;
        if ("ended" in d)
            out.push({
                routeId: site.routeId,
                marcherId: site.marcherId,
                problem: d.ended,
            });
        else if (
            !sameRoute(stored.get(site.routeId), d) ||
            !endKept(d) ||
            !linkKept(site.link, d)
        )
            out.push({
                routeId: site.routeId,
                marcherId: site.marcherId,
                problem: "stale",
            });
        else if (d.whole && !playsAsWhole(d.path, d.frame ?? null, d.whole))
            out.push({
                routeId: site.routeId,
                marcherId: site.marcherId,
                problem: "notAsWhole",
            });
        else played.push({ site, path: d.path, frame: d.frame ?? null });
    });
    if (playback && played.length > 0)
        out.push(...(await offTheirSpots(db, played, playing)));
    return out;
}

/**
 * The walks of `played` whose paths don't start where their walkers stand, don't land on their
 * end spots (carried by their frames, P8), or (with `playing`) aren't what plays over their moves
 */
async function offTheirSpots(
    db: DbConnection | DbTransaction,
    played: readonly {
        site: WalkSite;
        path: ExactPath;
        frame: RouteFrame | null;
    }[],
    playing: boolean,
): Promise<UntrueWalk[]> {
    const resolver = createResolver((await readTimelineTables(db)).snapshot);
    const D = schema.timeline_slot_destinations;
    const ends = await db
        .select({
            transitionId: D.transition_id,
            slot: D.slot_index,
            x: D.x,
            y: D.y,
        })
        .from(D)
        .where(
            inArray(D.transition_id, [
                ...new Set(played.map(({ site }) => site.lane!.transitionId)),
            ]),
        )
        .all();
    const endOf = new Map(ends.map((e) => [`${e.transitionId}:${e.slot}`, e]));
    const off = (a: readonly number[], x: number, y: number) =>
        offItsSpot(a, [x, y]);
    const out: UntrueWalk[] = [];
    for (const { site, path, frame } of played) {
        const lane = site.lane!;
        const [x, y] = resolver.positionAt(site.marcherId!, lane.start);
        const end = endOf.get(`${lane.transitionId}:${lane.slot}`);
        const ticks = path.keys[path.keys.length - 1]!.tick;
        // What plays inside the move is the path, at the even share of its ticks (EP-R), carried
        // by its frame (R-21, P8)
        const motion = playing && frame ? frameMotion(frame) : null;
        const plays =
            !playing ||
            PLAYBACK_SAMPLES.every((p) => {
                const at = exactPointAt(path, p * ticks);
                const [px, py] = motion ? motion.push(p, at) : at;
                const [rx, ry] = resolver.positionAt(
                    site.marcherId!,
                    lane.start + p * (lane.end - lane.start),
                );
                return !off([px, py], rx, ry);
            });
        const problem = off(path.from, x, y)
            ? "offStart"
            : !end || off(landsAt({ path, frame }), end.x, end.y)
              ? "offEnd"
              : !plays
                ? "notPlaying"
                : null;
        if (problem)
            out.push({
                routeId: site.routeId,
                marcherId: site.marcherId,
                problem,
            });
    }
    return out;
}

// ---------------------------------------------------------------------------
// The upkeep
// ---------------------------------------------------------------------------

/** What `keepLinkedWalksTrueInTransaction` did */
export interface WalkUpkeep {
    /** The routes whose paths it wrote again */
    readonly rewritten: readonly number[];
    /** The routes whose end spots it moved with their walk (D6) */
    readonly endsMoved: readonly number[];
    /** The members that joined a walk (added to the shape where it starts), with their routes */
    readonly joined: readonly { marcherId: number; routeId: number }[];
    /**
     * The members added to the shape where a walk starts that didn't join it, and why: they walk
     * straight, as they did. Every member added there is in `joined` or here, never neither.
     */
    readonly straight: readonly NotJoined[];
    /** Every link it ended, with whose it was and why (D4, D6); nothing is shown */
    readonly ended: readonly EndedWalkLink[];
    /** The shapes whose own end marks it saved again, following their walks (`ownsEndSpots`) */
    readonly marks: readonly number[];
}

const NOTHING_KEPT: WalkUpkeep = {
    rewritten: [],
    endsMoved: [],
    joined: [],
    straight: [],
    ended: [],
    marks: [],
};

/** A member added to the shape where a walk starts that didn't join it (`WalkUpkeep.straight`) */
export interface NotJoined {
    readonly shapeKey: number;
    readonly marcherId: number;
    readonly reason: NotJoinedReason;
}

/**
 * Whether the walk upkeep wrote anything (`report`): then the turns, which ride from the end spots
 * and marks it writes, are laid again (`keepShapeTurnsTrueAfterWalksInTransaction`)
 */
export const walkUpkeepWrote = (report: WalkUpkeep): boolean =>
    report.rewritten.length > 0 ||
    report.endsMoved.length > 0 ||
    report.joined.length > 0 ||
    report.ended.length > 0 ||
    report.marks.length > 0;

const reportListeners = new Set<(report: WalkUpkeep) => void>();

/**
 * Calls `listener` with the walk upkeep's report after each edit that commits with one (an edit
 * that rewrote, moved, joined or ended a walk, or added a member to the shape where one starts
 * that didn't join), as `onShapeTurnReport` does for turning shapes.
 * Returns the unsubscribe.
 */
export function onShapeWalkReport(
    listener: (report: WalkUpkeep) => void,
): () => void {
    reportListeners.add(listener);
    return () => reportListeners.delete(listener);
}

/**
 * Hands `report` to the listeners: `transactionWithHistory` calls it after the commit, so a
 * listener that throws is logged and the others still hear it; the edit stands
 */
export function notifyShapeWalkReport(report: WalkUpkeep | null): void {
    if (
        !report ||
        (report.rewritten.length === 0 &&
            report.endsMoved.length === 0 &&
            report.joined.length === 0 &&
            report.straight.length === 0 &&
            report.ended.length === 0)
    )
        return;
    for (const listener of Array.from(reportListeners)) {
        try {
            listener(report);
        } catch (error) {
            console.error("A walk report listener failed", error);
        }
    }
}

/**
 * The marks of the shapes that had walks, as they stood before an edit (`readWalkUpkeepBefore`),
 * so the upkeep after it can tell who the edit added to a shape: they join its walks (D6)
 */
export interface WalkUpkeepBefore {
    readonly marks: MarksByShape;
}

/**
 * What the walk upkeep reads before an edit (`transactionWithHistory`): the marks of every shape
 * that has a walk round it. Null, after one cheap read, for a show with none.
 */
export async function readWalkUpkeepBefore(
    tx: DbConnection | DbTransaction,
): Promise<WalkUpkeepBefore | null> {
    if (!(await hasShapeWalks(tx))) return null;
    const S = schema.timeline_route_sources;
    const keys = await tx
        .selectDistinct({
            key: sql<number>`json_extract(${S.data}, '$.shapeKey')`,
        })
        .from(S)
        .where(isWalkLink())
        .all();
    return {
        marks: await marksOf(
            tx,
            keys.map((k) => Number(k.key)),
        ),
    };
}

/**
 * What an edit changed that a walk reads, from `timeline_change_log` (drained just after the
 * upkeeps): the routes and lanes it touched, the marchers whose rows or starting spots (page 1) it
 * touched (only theirs: a row shares its move with every other member's), and every marcher in a
 * move whose spots or timing it changed
 */
async function readWalkChanges(tx: DbTransaction): Promise<{
    routes: Set<number>;
    transitions: Set<number>;
    marchers: Set<number>;
}> {
    const log = schema.timeline_change_log;
    const rows = await tx
        .select({
            tbl: log.tbl,
            rowId: log.row_id,
            beforeMarcher: sql<
                number | null
            >`json_extract(${log.before}, '$.marcher')`,
            afterMarcher: sql<
                number | null
            >`json_extract(${log.after}, '$.marcher')`,
            beforeRoute: sql<
                number | null
            >`json_extract(${log.before}, '$.route')`,
            afterRoute: sql<
                number | null
            >`json_extract(${log.after}, '$.route')`,
            beforeTransition: sql<
                number | null
            >`json_extract(${log.before}, '$.transition')`,
            afterTransition: sql<
                number | null
            >`json_extract(${log.after}, '$.transition')`,
        })
        .from(log)
        .where(
            inArray(log.tbl, [
                "marchers",
                "assignments",
                "lanes",
                "routes",
                "transitions",
                "slot_destinations",
            ]),
        )
        .all();
    const routes = new Set<number>();
    const transitions = new Set<number>();
    const marchers = new Set<number>();
    const add = (set: Set<number>, ...ids: (number | null)[]) => {
        for (const id of ids) if (id !== null) set.add(Number(id));
    };
    for (const r of rows) {
        if (r.tbl === "routes") add(routes, r.rowId);
        else if (r.tbl === "transitions" || r.tbl === "slot_destinations")
            add(transitions, r.rowId);
        else if (r.tbl === "lanes") {
            add(routes, r.beforeRoute, r.afterRoute);
            add(transitions, r.beforeTransition, r.afterTransition);
        } else if (r.tbl === "marchers")
            // A starting spot (page 1): where the member's first move starts
            add(marchers, r.rowId);
        else add(marchers, r.beforeMarcher, r.afterMarcher);
    }
    if (transitions.size > 0) {
        const A = schema.timeline_assignments;
        const inMoves = await tx
            .selectDistinct({ marcherId: A.marcher_id })
            .from(A)
            .where(inArray(A.transition_id, [...transitions]))
            .all();
        for (const { marcherId } of inMoves) marchers.add(marcherId);
    }
    return { routes, transitions, marchers };
}

/**
 * The marchers the marks of `shapeKeys` list: a shape placed or changed elsewhere may take a walk's
 * member (`claimedBy`) without moving it
 */
async function membersOf(
    tx: DbTransaction,
    shapeKeys: ReadonlySet<number>,
): Promise<Set<number>> {
    if (shapeKeys.size === 0) return new Set();
    const M = schema.timeline_shape_recipe_marchers;
    const R = schema.timeline_shape_recipes;
    const rows = await tx
        .selectDistinct({ marcherId: M.marcher_id })
        .from(M)
        .innerJoin(R, eq(R.id, M.recipe_id))
        .where(inArray(R.shape_key, [...shapeKeys]))
        .all();
    return new Set(rows.map((r) => r.marcherId));
}

/** What the upkeep did so far, filled as it goes */
interface Kept {
    rewritten: number[];
    endsMoved: number[];
    joined: { marcherId: number; routeId: number }[];
    straight: NotJoined[];
    ended: EndedWalkLink[];
    marks: number[];
    /** The routes whose links ended so far */
    endedRoutes: Set<number>;
    /** End spots moved so far: a walk starting from one is worked out again after it */
    moved: { marcherId: number; beat: number }[];
    /** The walkers worked out so far that still walk, where they land: the end marks follow them */
    landed: Landed[];
    /** The walkers worked out so far that still walk: their own marks inside their walks follow */
    walking: Walking[];
}

/** A walker worked out by the upkeep, still linked, and its whole walk's counts */
interface Walking {
    readonly shapeKey: number;
    /** Where its whole walk starts and ends */
    readonly start: number;
    readonly end: number;
    readonly marcherId: number;
}

/** A walker worked out by the upkeep, still linked, and where its walk lands */
interface Landed {
    readonly shapeKey: number;
    /** Where its walk starts, and its end count */
    readonly start: number;
    readonly end: number;
    readonly marcherId: number;
    readonly endSlot: number;
    readonly endAt: readonly [number, number];
}

/**
 * Ends the walk link `site` for `reason` (D4): the link row goes. A member that leaves (`LEAVES`)
 * walks straight: its path goes too (its lane and route, as Remove path takes them). Any other end
 * keeps the route as it plays.
 */
async function endWalkInTransaction(
    tx: DbTransaction,
    site: Pick<WalkSite, "linkId" | "routeId">,
    reason: WalkEndReason,
): Promise<void> {
    const S = schema.timeline_route_sources;
    await tx.delete(S).where(eq(S.id, site.linkId));
    if (!LEAVES.has(reason)) return;
    await tx
        .delete(schema.timeline_lanes)
        .where(eq(schema.timeline_lanes.route_id, site.routeId));
    await deleteRouteSourcesInTransaction(tx, [site.routeId]);
    await tx
        .delete(schema.timeline_routes)
        .where(eq(schema.timeline_routes.id, site.routeId));
}

/**
 * What becomes of each of the walks `ordered` (one walk's parts in order, worked out as `derived`):
 * it ends (`ends`, why), or its end spot moves with it (`moves`), or it's kept, its path written
 * again where it differs. A part after one that ends ends with it, and a member that leaves a walk
 * cut in two leaves every part of it, so it walks straight all the way.
 */
function decideSites(
    ordered: readonly WalkSite[],
    derived: readonly Derived[],
    stored: ReadonlyMap<number, StoredRoute>,
    everyone: readonly WalkSite[],
): { ends: Map<WalkSite, WalkEndReason>; moves: Set<WalkSite> } {
    const ends = new Map<WalkSite, WalkEndReason>();
    const moves = new Set<WalkSite>();
    for (const [i, site] of ordered.entries()) {
        const d = derived[i]!;
        const before = partBefore(site, everyone);
        const beforeEnds = before && ends.get(before);
        if ("ended" in d) ends.set(site, d.ended);
        else if (beforeEnds)
            ends.set(
                site,
                LEAVES.has(beforeEnds) ? beforeEnds : "partBeforeGone",
            );
        else if (!endKept(d) && site.lane) {
            // Still where the walk left it: the end spot goes with the walk (the shape where it
            // starts was edited). Moved off it, the member leaves (D6). Exactly where it left it
            // (`ON_ITS_SPOTS`), carried by its frame (P8): a path already put on an end spot
            // nudged a hair (`onTheirSpots`) would otherwise take a second nudge back, where one
            // as far leaves
            const was = storedLanding(stored.get(site.routeId));
            if (
                was !== null &&
                Math.hypot(d.endSpot![0] - was[0], d.endSpot![1] - was[1]) <=
                    ON_ITS_SPOTS
            )
                moves.add(site);
            else ends.set(site, "offSpot");
        }
    }
    // A member leaving a walk cut in two leaves all of it
    for (const [site, reason] of [...ends]) {
        if (!LEAVES.has(reason)) continue;
        for (const other of ordered)
            if (other !== site && sameCutWalk(site, other)) {
                ends.set(other, reason);
                moves.delete(other);
            }
    }
    return { ends, moves };
}

/**
 * Writes the walk `site`, still linked, as worked out (`d`): its end spot moved with it (`move`),
 * its path where it differs from the one stored, its link's spots as counted on the loop now
 */
async function writeKeptSiteInTransaction(
    tx: DbTransaction,
    site: WalkSite,
    d: Exclude<Derived, { readonly ended: WalkEndReason }>,
    stored: ReadonlyMap<number, StoredRoute>,
    everyone: readonly WalkSite[],
    move: boolean,
    kept: Kept,
): Promise<void> {
    const lane = site.lane!;
    if (move) {
        await updateTimelineSlotDestinationInTransaction({
            tx,
            transitionId: lane.transitionId,
            slotIndex: lane.slot,
            point: landsAt(d),
        });
        kept.endsMoved.push(site.routeId);
        kept.moved.push({ marcherId: site.marcherId!, beat: lane.end });
    }
    const part = site.link.part;
    const start = walkStartOfSite(site, everyone)!;
    if (!part || part.to === part.of)
        kept.landed.push({
            shapeKey: site.link.shapeKey,
            start,
            end: lane.end,
            marcherId: site.marcherId!,
            endSlot: d.endSlot,
            endAt: d.endAt,
        });
    const end = walkEndOfSite(site, everyone);
    if (end !== null)
        kept.walking.push({
            shapeKey: site.link.shapeKey,
            start,
            end,
            marcherId: site.marcherId!,
        });
    // The path, and the frame it rides (P8): none takes any frame off
    const pathKept = sameRoute(stored.get(site.routeId), d);
    if (!pathKept)
        await writeExactPathInTransaction(tx, site.routeId, d.path, {
            frame: d.frame ?? null,
        });
    // The link counts its spots on the loop as it is now (`scaledSpots`), keeping how it was slid
    if (!linkKept(site.link, d) || site.link.n === undefined) {
        const S = schema.timeline_route_sources;
        const { spots0: _, n0: __, ...link } = site.link;
        const slid = slidAs(site.link) ?? { spots: d.spots, n: d.n };
        await tx
            .update(S)
            .set({
                data: linkData({ ...link, ...countedAs(d.spots, d.n, slid) }),
            })
            .where(eq(S.id, site.linkId));
    }
    if (!pathKept || !linkKept(site.link, d)) kept.rewritten.push(site.routeId);
}

/**
 * Works the walks `here` (all starting at one count) out again and writes what changed (see
 * `keepLinkedWalksTrueInTransaction`, and `decideSites` for what becomes of each)
 */
async function settleWalksInTransaction(
    tx: DbTransaction,
    here: readonly WalkSite[],
    everyone: readonly WalkSite[],
    kept: Kept,
    before: MarksByShape | null,
): Promise<void> {
    if (here.length === 0) return;
    const ordered = [...here].sort(
        (a, b) => (a.link.part?.from ?? 0) - (b.link.part?.from ?? 0),
    );
    const derived = await deriveSites(tx, ordered, everyone, before);
    const stored = await storedPaths(
        tx,
        ordered.map((s) => s.routeId),
    );
    const { ends, moves } = decideSites(ordered, derived, stored, everyone);
    for (const [i, site] of ordered.entries()) {
        const d = derived[i]!;
        const reason = ends.get(site);
        if (reason !== undefined || "ended" in d) {
            await endWalkInTransaction(tx, site, reason ?? "noWalker");
            kept.endedRoutes.add(site.routeId);
            kept.ended.push({
                shapeKey: site.link.shapeKey,
                marcherId: site.marcherId,
                reason: reason ?? "noWalker",
            });
            continue;
        }
        await writeKeptSiteInTransaction(
            tx,
            site,
            d,
            stored,
            everyone,
            moves.has(site),
            kept,
        );
    }
}

/**
 * **The walk's own end mark follows it** (see `ownsEndSpots`): where the walks starting at a count
 * that `landed` worked out end on a mark of their shape that isn't the designer's (written as
 * members left or joined the shape there), that mark is saved again as the loop the walks go round
 * now (the mark in force where they start, with no turn as drawn), each walker listed on the spot
 * it lands on and joiners added. Anyone else it lists keeps their slot only while they stand on
 * its spot there and no walker lands on it; otherwise they're left out (a hole), so the mark never
 * lists a member off its spot, or two on one. Nothing is written when it already says so. A walk
 * starting there then starts from it.
 */
async function followEndMarksInTransaction(
    tx: DbTransaction,
    landed: readonly Landed[],
    before: MarksByShape | null,
    kept: Kept,
): Promise<void> {
    if (landed.length === 0) return;
    // Where the others the end marks list stand, read once when one is asked
    let resolver: Resolver | undefined;
    const standsAt = async (marcherId: number, beat: number) => {
        resolver ??= createResolver((await readTimelineTables(tx)).snapshot);
        return resolver.positionAt(marcherId, beat) as [number, number];
    };
    const walks = new Map<string, Landed[]>();
    for (const l of landed) {
        const key = `${l.shapeKey}:${l.start}:${l.end}`;
        walks.set(key, [...(walks.get(key) ?? []), l]);
    }
    const marks = await marksOf(
        tx,
        landed.map((l) => l.shapeKey),
    );
    for (const walk of walks.values()) {
        const { shapeKey, start, end } = walk[0]!;
        const shape = marks.get(shapeKey) ?? [];
        const endMark = ownMarkAt(shape, end);
        const from = markInForce(shape, start);
        if (!endMark || !from || isUngrouped(from)) continue;
        const was = before
            ? markInForce(before.get(shapeKey) ?? [], start)
            : undefined;
        if (ownsEndSpots(endMark, [from, was])) continue;
        const loop = loopOf(from);
        if (!loop) continue;
        const n = loopSpots(loop);
        const at = new Map(walk.map((l) => [l.marcherId, l]));
        // One to a spot: each walker starts from a spot of its own (`startSlot`), so lands on one
        const members: ShapeRecipeMember[] = [];
        const filled = new Set<number>();
        for (const l of walk) {
            if (filled.has(l.endSlot)) continue;
            filled.add(l.endSlot);
            members.push({
                marcherId: l.marcherId,
                slot: l.endSlot,
                x: l.endAt[0],
                y: l.endAt[1],
            });
        }
        for (const m of endMark.members) {
            if (at.has(m.marcherId)) continue;
            const slot = m.slot % n;
            const spot = loopSpot(loop, slot)!;
            if (
                filled.has(slot) ||
                !onSpot(await standsAt(m.marcherId, end), spot)
            )
                continue;
            filled.add(slot);
            members.push({
                marcherId: m.marcherId,
                slot,
                x: spot.x,
                y: spot.y,
            });
        }
        await saveFollowedMarkInTransaction(tx, endMark, from, members, kept);
    }
}

/**
 * Saves the walk's own `mark` again as it follows the walk (`followEndMarksInTransaction`,
 * `followInsideMarksInTransaction`): the loop the walk goes round now, `from` with no turn as
 * drawn, listing `members`. Nothing is written when it already says so.
 */
async function saveFollowedMarkInTransaction(
    tx: DbTransaction,
    mark: StoredShapeRecipe,
    from: StoredShapeRecipe,
    members: ShapeRecipeMember[],
    kept: Kept,
): Promise<void> {
    members.sort((a, b) => a.slot - b.slot || a.marcherId - b.marcherId);
    const listed = new Map(mark.members.map((m) => [m.marcherId, m]));
    const same =
        sameLoop(mark, from) &&
        members.length === mark.members.length &&
        members.every((m) => {
            const was = listed.get(m.marcherId);
            return (
                was !== undefined &&
                was.slot === m.slot &&
                onSpot([was.x, was.y], m)
            );
        });
    if (same) return;
    await saveShapeRecipeInTransaction({
        tx,
        beat: mark.beat,
        recipe: {
            kind: from.kind,
            kindVersion: from.kindVersion,
            params: withDrawnTurn(from.params, undefined),
            orderMode: mark.orderMode,
            reverse: mark.reverse,
        },
        members,
        replaces: mark.id,
        keepOrderMarks: true,
    });
    if (!kept.marks.includes(from.shapeKey)) kept.marks.push(from.shapeKey);
}

/**
 * **The walk's own marks inside it follow it**, as its end mark does
 * (`followEndMarksInTransaction`): where the walks starting at a count that `walking` worked out
 * pass a count with a mark of their shape strictly inside them, cut there or not, that isn't the
 * designer's (the loop they go round, before or after the edit, with no turn as drawn: written as
 * members left or joined the shape there, or the same shape saved there), that mark is saved again
 * as the loop the walks go round now (the mark in force where they start, with no turn as drawn).
 * Each walker is listed on the spot it stands on there as the walk plays, the walkers it doesn't
 * list yet (joiners) too; one between spots there (a count between two, or a walk riding a frame)
 * keeps its slot, and a joiner there takes the free spot nearest it. Anyone else it lists
 * keeps their slot only while they stand on its spot there and no walker stands on it. Nothing is
 * written when it already says so. So a mark inside a walk stays the walk's own when the shape
 * where it starts is edited, and only a mark the designer places or turns there ends the walk
 * (`markInside`).
 */
async function followInsideMarksInTransaction(
    tx: DbTransaction,
    walking: readonly Walking[],
    before: MarksByShape | null,
    kept: Kept,
): Promise<void> {
    if (walking.length === 0) return;
    // Where the members stand as the walks now play, read once when one is asked
    let resolver: Resolver | undefined;
    const standsAt = async (marcherId: number, beat: number) => {
        resolver ??= createResolver((await readTimelineTables(tx)).snapshot);
        return resolver.positionAt(marcherId, beat) as [number, number];
    };
    const walks = new Map<string, Set<number>>();
    for (const w of walking) {
        const key = `${w.shapeKey}:${w.start}:${w.end}`;
        walks.set(key, (walks.get(key) ?? new Set()).add(w.marcherId));
    }
    const marks = await marksOf(
        tx,
        walking.map((w) => w.shapeKey),
    );
    for (const [key, walkers] of walks) {
        const [shapeKey, start, end] = key.split(":").map(Number) as [
            number,
            number,
            number,
        ];
        const shape = marks.get(shapeKey) ?? [];
        const from = markInForce(shape, start);
        if (!from || isUngrouped(from)) continue;
        const was = before
            ? markInForce(before.get(shapeKey) ?? [], start)
            : undefined;
        const loop = loopOf(from);
        if (!loop) continue;
        const inside = shape.filter(
            (m) =>
                !isUngrouped(m) &&
                m.id !== from.id &&
                m.beat > start + 1e-9 &&
                m.beat < end - 1e-9 &&
                !sameBeat(m.beat, start) &&
                !sameBeat(m.beat, end) &&
                !ownsEndSpots(m, [from, was]),
        );
        for (const mark of inside)
            await saveFollowedMarkInTransaction(
                tx,
                mark,
                from,
                await insideListing(mark, loop, walkers, standsAt),
                kept,
            );
    }
}

/**
 * Whom the walk's own `mark` inside a walk round `loop` lists as it follows the walk
 * (`followInsideMarksInTransaction`): each of `walkers` on the spot it stands on there, one to a
 * spot, or when it stands between spots, on its slot (a walker the mark doesn't list yet, one that
 * joined where the walk starts, on the free spot nearest it); then anyone else on its slot while
 * they stand on its spot and no walker does. So every walker is listed, as the end mark lists
 * every walker that lands (`followEndMarksInTransaction`), and the shape after the walk has them.
 */
async function insideListing(
    mark: StoredShapeRecipe,
    loop: KindLoop,
    walkers: ReadonlySet<number>,
    standsAt: (marcherId: number, beat: number) => Promise<[number, number]>,
): Promise<ShapeRecipeMember[]> {
    const n = loopSpots(loop);
    const members: ShapeRecipeMember[] = [];
    const filled = new Set<number>();
    const list = (marcherId: number, slot: number) => {
        const spot = loopSpot(loop, slot)!;
        filled.add(slot);
        members.push({ marcherId, slot, x: spot.x, y: spot.y });
    };
    // Walkers on a spot there first, one to a spot: those it lists, then those it doesn't yet
    const listed = new Set(mark.members.map((m) => m.marcherId));
    const joining = [...walkers]
        .filter((id) => !listed.has(id))
        .sort((a, b) => a - b);
    const between: ShapeRecipeMember[] = [];
    for (const m of mark.members) {
        if (!walkers.has(m.marcherId)) continue;
        const slot = spotUnder(loop, await standsAt(m.marcherId, mark.beat));
        if (slot === null) between.push(m);
        else if (!filled.has(slot)) list(m.marcherId, slot);
    }
    const joiningBetween: { marcherId: number; at: [number, number] }[] = [];
    for (const marcherId of joining) {
        const at = await standsAt(marcherId, mark.beat);
        const slot = spotUnder(loop, at);
        if (slot === null) joiningBetween.push({ marcherId, at });
        else if (!filled.has(slot)) list(marcherId, slot);
    }
    for (const m of between)
        if (!filled.has(m.slot % n)) list(m.marcherId, m.slot % n);
    for (const { marcherId, at } of joiningBetween) {
        const slot = nearestFreeSpot(loop, at, filled);
        if (slot !== null) list(marcherId, slot);
    }
    for (const m of mark.members) {
        if (walkers.has(m.marcherId)) continue;
        const slot = m.slot % n;
        if (
            filled.has(slot) ||
            !onSpot(
                await standsAt(m.marcherId, mark.beat),
                loopSpot(loop, slot),
            )
        )
            continue;
        list(m.marcherId, slot);
    }
    return members;
}

/** The spot of `loop` nearest `at` that isn't in `filled`, or null when every spot is */
function nearestFreeSpot(
    loop: KindLoop,
    at: readonly [number, number],
    filled: ReadonlySet<number>,
): number | null {
    let best: number | null = null;
    let least = Infinity;
    for (let slot = 0; slot < loopSpots(loop); slot++) {
        if (filled.has(slot)) continue;
        const spot = loopSpot(loop, slot)!;
        const far = Math.hypot(spot.x - at[0], spot.y - at[1]);
        if (far < least) [best, least] = [slot, far];
    }
    return best;
}

/**
 * **Unlink from shape** (D6), the rows: the walk links `routeIds` hold go, every part of a walk cut
 * in two with them, and nothing else, so playback doesn't change; their paths are the marchers' own
 * from now on. Returns the links that ended, each with its member (who starts its move).
 */
export async function unlinkShapeWalksInTransaction(
    tx: DbTransaction,
    routeIds: readonly number[],
): Promise<EndedWalkLink[]> {
    if (routeIds.length === 0) return [];
    const ids = new Set(routeIds);
    const all = await readWalkSites(tx);
    const chosen = all.filter((s) => ids.has(s.routeId));
    // A walk cut in two is one walk: every part of it goes
    const sites = all.filter(
        (s) =>
            ids.has(s.routeId) ||
            chosen.some(
                (c) =>
                    sameCutWalk(c, s) &&
                    walkStartOfSite(c, all) === walkStartOfSite(s, all),
            ),
    );
    const S = schema.timeline_route_sources;
    const out: EndedWalkLink[] = [];
    for (const site of sites) {
        await tx.delete(S).where(eq(S.id, site.linkId));
        out.push({
            shapeKey: site.link.shapeKey,
            marcherId: site.marcherId,
            reason: "unlinked",
        });
    }
    return out;
}

/**
 * Thrown inside joiners' nested transaction so what it wrote rolls back: not every joiner's walk
 * could be written (`walking` lists those that were, `straight` the others and why)
 */
class PartlyJoined extends Error {
    constructor(
        readonly walking: readonly number[],
        readonly straight: ShapeWalkWritten["straight"],
    ) {
        super("not every joiner's walk could be written");
    }
}

/**
 * **Joiners** (D6): the members the edit added to the shape where the whole walks starting at
 * `beat` start (listed there now, not in the mark in force there before the edit) join each,
 * walking the same fraction of the loop from their own spots: moves to their end spots, their
 * paths and links (`joinWalkInTransaction`), all of a walk's joiners in one write. Where the
 * designer placed or turned the shape at the walk's end, that mark owns the end spots (judged
 * against the start shape before the edit too, `ownsEndSpots`), so nobody joins (`endMarkSet`;
 * a turning walk, P8, builds on it). A joiner that can't (it doesn't stand on its spot, another
 * shape takes it, a move of its own there that can't take the walk) is left as it was: the joins
 * are written in a nested transaction, rolled back and written again without the ones that failed.
 * Each that doesn't join is reported, with why (`WalkUpkeep.straight`). A walk cut in two takes
 * nobody new.
 */
async function joinWalksInTransaction(
    tx: DbTransaction,
    beat: number,
    sites: readonly WalkSite[],
    before: WalkUpkeepBefore,
    kept: Kept,
): Promise<void> {
    const ended = kept.endedRoutes;
    const walks = new Map<string, WalkSite[]>();
    for (const site of sites) {
        const lane = site.lane;
        if (!lane || site.link.part || !sameBeat(lane.start, beat)) continue;
        if (!before.marks.has(site.link.shapeKey)) continue;
        const key = `${site.link.shapeKey}:${lane.start}:${lane.end}:${site.link.spots}`;
        walks.set(key, [...(walks.get(key) ?? []), site]);
    }
    if (walks.size === 0) return;
    const now = await marksOf(
        tx,
        [...walks.values()].map((w) => w[0]!.link.shapeKey),
    );
    for (const walk of walks.values()) {
        const { link, lane } = walk[0]!;
        const { shapeKey } = link;
        const shape = now.get(shapeKey) ?? [];
        const mark = markInForce(shape, beat);
        if (!mark || isUngrouped(mark)) continue;
        // Who the shape had there before the edit, whichever of its marks was in force
        const old = markInForce(before.marks.get(shapeKey) ?? [], beat);
        const had = new Set(old?.members.map((m) => m.marcherId) ?? []);
        const walking = new Set(
            walk.filter((s) => !ended.has(s.routeId)).map((s) => s.marcherId),
        );
        const joiners = mark.members
            .map((m) => m.marcherId)
            .filter((id) => !had.has(id) && !walking.has(id));
        if (joiners.length === 0) continue;
        const straight = (marcherId: number, reason: NotJoinedReason) =>
            kept.straight.push({ shapeKey, marcherId, reason });
        // The designer's mark where the walk ends owns its end spots: nobody new walks onto them
        const end = ownMarkAt(shape, lane!.end);
        if (end && ownsEndSpots(end, [mark, old])) {
            for (const marcherId of joiners) straight(marcherId, "endMarkSet");
            continue;
        }
        // Read against the marks before the edit, as the walks it kept were: the walk's own mark
        // where it ends hasn't followed the edit yet, and isn't the designer's (P8)
        const derived = await deriveSites(
            tx,
            joiners.map((marcherId) => ({
                link: { ...link, part: undefined },
                lane: { ...lane!, slot: -1 },
                marcherId,
            })),
            undefined,
            before.marks,
        );
        const ready: {
            marcherId: number;
            d: Extract<Derived, { path: ExactPath }>;
        }[] = [];
        joiners.forEach((marcherId, i) => {
            const d = derived[i]!;
            if ("ended" in d) straight(marcherId, d.ended);
            else ready.push({ marcherId, d });
        });
        if (ready.length === 0) continue;
        const range = { start: lane!.start, end: lane!.end };
        const { spots } = ready[0]!.d;
        const written = await joinAll(
            tx,
            shapeKey,
            range,
            spots,
            slidAs(link),
            ready,
            before.marks,
        );
        for (const { marcherId, reason } of written.straight)
            straight(marcherId, reason);
        for (const routes of written.walking) {
            const { d } = ready.find((j) => j.marcherId === routes.marcherId)!;
            kept.joined.push(routes);
            kept.moved.push({ marcherId: routes.marcherId, beat: range.end });
            kept.landed.push({
                shapeKey,
                start: range.start,
                end: range.end,
                marcherId: routes.marcherId,
                endSlot: d.endSlot,
                endAt: d.endAt,
            });
            // The walk's own marks inside it list it too, as its end mark does
            kept.walking.push({
                shapeKey,
                start: range.start,
                end: range.end,
                marcherId: routes.marcherId,
            });
        }
    }
}

/**
 * Writes the joins of `ready` to one walk in one nested transaction (`joinWalkInTransaction`). If
 * some can't be written it rolls back and writes the others again; if the write is refused
 * (`TimelineWriteError`) each is tried alone. Any other error is the edit's. Returns who walks and
 * who doesn't, with the writer's reason (`refused` for a write refused whole).
 */
async function joinAll(
    tx: DbTransaction,
    shapeKey: number,
    range: { start: number; end: number },
    spots: number,
    slid: SlidAs | null,
    ready: readonly {
        marcherId: number;
        d: Extract<Derived, { path: ExactPath }>;
    }[],
    before: MarksByShape | null,
): Promise<ShapeWalkWritten> {
    // The writer is loaded when needed: it writes moves, which write through the history this
    // upkeep is part of
    const { joinWalkInTransaction } = await import("./timelineShapeWalk");
    const attempt = async (ids: readonly number[]) => {
        try {
            return await tx.transaction(async (sp) => {
                const written = await joinWalkInTransaction({
                    tx: sp,
                    shapeKey,
                    range,
                    spots,
                    slid,
                    before,
                    joiners: ready
                        .filter((j) => ids.includes(j.marcherId))
                        .map(({ marcherId, d }) => ({
                            marcherId,
                            at: landsAt(d),
                        })),
                });
                if (written.walking.length < ids.length)
                    throw new PartlyJoined(
                        written.walking.map((r) => r.marcherId),
                        written.straight,
                    );
                return written;
            });
        } catch (error) {
            if (error instanceof PartlyJoined) return error;
            if (error instanceof TimelineWriteError) return null;
            throw error;
        }
    };
    const ids = ready.map((j) => j.marcherId);
    const refused = (these: readonly number[]) =>
        these.map((marcherId) => ({ marcherId, reason: "refused" as const }));
    const all = await attempt(ids);
    if (all !== null && !(all instanceof PartlyJoined)) return all;
    if (all instanceof PartlyJoined) {
        // The writer's reason for each it left out; the others are written again without them
        const again =
            all.walking.length === 0 ? null : await attempt(all.walking);
        const walking =
            again === null || again instanceof PartlyJoined
                ? []
                : again.walking;
        const walks = new Set(walking.map((w) => w.marcherId));
        const said = new Set(all.straight.map((s) => s.marcherId));
        return {
            walking,
            straight: [
                ...all.straight,
                ...refused(ids.filter((id) => !walks.has(id) && !said.has(id))),
            ],
        };
    }
    if (ids.length === 1) return { walking: [], straight: refused(ids) };
    const walking: { marcherId: number; routeId: number }[] = [];
    const straight: ShapeWalkWritten["straight"][number][] = [];
    for (const id of ids) {
        const alone = await attempt([id]);
        if (alone === null) straight.push(...refused([id]));
        else if (alone instanceof PartlyJoined)
            straight.push(
                ...(alone.straight.length > 0 ? alone.straight : refused([id])),
            );
        else walking.push(...alone.walking);
    }
    return { walking, straight };
}

/**
 * The walks an edit could have changed (`keepLinkedWalksTrueInTransaction`): those whose shape's
 * marks it wrote (`shapes`), or whose member, lane, route or move it changed. A walk cut in two is
 * worked out whole: every part of one with a part affected, and a part whose part before the edit
 * unlinked (a path drawn over it), which ends.
 */
async function sitesToWorkOut(
    tx: DbTransaction,
    sites: readonly WalkSite[],
    shapes: ReadonlySet<number>,
): Promise<Set<WalkSite>> {
    const changed = await readWalkChanges(tx);
    const listed = await membersOf(tx, shapes);
    const affected = sites.filter(
        (s) =>
            shapes.has(s.link.shapeKey) ||
            changed.routes.has(s.routeId) ||
            (s.lane !== null && changed.transitions.has(s.lane.transitionId)) ||
            (s.marcherId !== null &&
                (changed.marchers.has(s.marcherId) || listed.has(s.marcherId))),
    );
    const broken = sites.filter(
        (s) =>
            (s.link.part?.from ?? 0) > 0 && walkStartOfSite(s, sites) === null,
    );
    return new Set(
        sites.filter(
            (s) =>
                affected.includes(s) ||
                broken.includes(s) ||
                affected.some((a) => sameCutWalk(a, s)),
        ),
    );
}

/**
 * **Keeps every walk round a shape true after an edit** (D3, D6; see the module comment). The
 * links the edit could have changed are those whose shape's marks it wrote, or whose member, lane,
 * route or move it changed. They're taken in the order their walks start, so a walk starting where
 * an earlier one ends is worked out from that walk's end spots once they've moved. For each:
 *
 * - its path is written again where it differs;
 * - its end spot moves with the walk where it still stands where the walk left it (the shape where
 *   the walk starts was edited); moved off it, the member leaves;
 * - a link whose walk can't be worked out ends: a member that leaves (`LEAVES`) walks straight, its
 *   path gone with its link; any other keeps its route as it plays (D4). A later part of a walk cut
 *   in two ends with the part before it.
 *
 * Then a member the edit added to the shape where a walk starts joins it (`before`).
 *
 * `transactionWithHistory` runs it after the shape recipe upkeep, so what it writes is in the
 * edit's undo step; never in undo or redo replay. A show with no walks pays one read. The shapes
 * whose marks the edit wrote are the ones it noted (`shapeMarksEditedIn`, every mark writer notes
 * its keys: `shapeTurnLists.test.ts`).
 *
 * @param before the walked shapes' marks before the edit (`readWalkUpkeepBefore`); without it,
 * nobody joins
 */
export async function keepLinkedWalksTrueInTransaction(
    tx: DbTransaction,
    before: WalkUpkeepBefore | null = null,
): Promise<WalkUpkeep> {
    if (!(await hasShapeWalks(tx))) return NOTHING_KEPT;
    const sites = await readWalkSites(tx);
    const shapes = shapeMarksEditedIn(tx);
    const first = await sitesToWorkOut(tx, sites, shapes);
    const marksEdited = shapes.size > 0;
    if (first.size === 0 && !marksEdited) return NOTHING_KEPT;
    const kept: Kept = {
        rewritten: [],
        endsMoved: [],
        joined: [],
        straight: [],
        ended: [],
        marks: [],
        endedRoutes: new Set(),
        moved: [],
        landed: [],
        walking: [],
    };
    const was = before?.marks ?? null;
    const starts = new Map(sites.map((s) => [s, walkStartOfSite(s, sites)]));
    // A walk starting where a member's end spot moved is worked out again after it
    const reached = (site: WalkSite, start: number) =>
        site.marcherId !== null &&
        kept.moved.some(
            (m) => m.marcherId === site.marcherId && m.beat <= start + 1e-9,
        );
    // Parts with no start (the part before isn't linked) end first
    await settleWalksInTransaction(
        tx,
        sites.filter((s) => first.has(s) && starts.get(s) == null),
        sites,
        kept,
        was,
    );
    const beats = [
        ...new Set([...starts.values()].filter((b): b is number => b != null)),
    ].sort((a, b) => a - b);
    for (const beat of beats) {
        const landedBefore = kept.landed.length;
        const walkingBefore = kept.walking.length;
        await settleWalksInTransaction(
            tx,
            sites.filter(
                (s) =>
                    starts.get(s) === beat &&
                    (first.has(s) || reached(s, beat)),
            ),
            sites,
            kept,
            was,
        );
        if (before && marksEdited)
            await joinWalksInTransaction(tx, beat, sites, before, kept);
        // The walks' own end marks follow them, before a walk starting there is worked out
        await followEndMarksInTransaction(
            tx,
            kept.landed.slice(landedBefore),
            was,
            kept,
        );
        // And so do their own marks inside them, cut there or not
        await followInsideMarksInTransaction(
            tx,
            kept.walking.slice(walkingBefore),
            was,
            kept,
        );
    }
    const {
        moved: _,
        endedRoutes: __,
        landed: ___,
        walking: ____,
        ...did
    } = kept;
    return did;
}
