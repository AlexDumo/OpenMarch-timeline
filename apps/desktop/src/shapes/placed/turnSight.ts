import {
    exactPlayer,
    frameMotion,
    TICKS_PER_BEAT,
    type ExactPlayer,
    type FrameMotion,
    type Resolver,
    type RouteFrame,
    type SpanInfo,
    type TimelineSnapshot,
} from "@openmarch/core";
import { ORDER_MARK_KINDS } from "@/db-functions/shapeRecipes";
import {
    ownsEndSpots,
    type ShapeWalkLink,
} from "@/db-functions/shapeWalkUpkeep";
import { editingPositionAt } from "@/timeline/timelineIsolationPlan";
import { moveStart } from "../field/previewContext";
import {
    getTimelineHost,
    resolverSpans,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { drawnTurnOf, turnSwept, withDrawnTurn } from "../frame/drawnTurn";
import {
    displayedBeat,
    useTimelineSelectionStore,
} from "@/stores/TimelineSelectionStore";
import type { XY } from "../types";
import type { KindLoop } from "../geometry/loop";
import {
    isWalkCount,
    loopSpot,
    loopSpots,
    loopWalkPath,
    scaledSpots,
    walkEndSlot,
} from "../geometry/loopWalk";
import { isUngrouped, type PlacedBox, type PlacedRecipe } from "./placedBox";
import { shapeEditPlan } from "./shapeEditPlan";
import { usePlacedBoxStore } from "./placedBoxStore";
import { walkFrameBetween } from "./walkFrame";
import { recipeCount, sameCount } from "./recipeCount";
import {
    moveRun,
    riderAt,
    runProgress,
    walkLine,
    shapeBetween,
    loopLegLines,
    loopWalkVia,
    shapeStanding,
    type ShapeBetween,
} from "./turnMotion";
import {
    riderRun,
    sameSlotMembers,
    shareOfTurn,
    turnFrameBetween,
    type RiderPart,
    type TurnMark,
    type TurnTransition,
} from "./turnPairs";

/**
 * **Seeing a turning shape** (#355, bean council P9), read from the show as the field draws it:
 *
 * - **The in-between outline.** With a shape selected (its members exactly the selection) and the
 *   playhead strictly inside a move between two of its marks that turns, where its riders are
 *   turning, the shape as it stands there (`turningShapeAt`). Inside a walk round the shape
 *   (#1208), the shape as it stands where the walk starts, which the walk goes round unchanged
 *   (D3). The field draws it with no handles (`PlacedBoxesOverlay`): at a mark the shape is
 *   selected as ever, with its handles.
 * - **Live walks.** While a mark's handle is dragged, the walks of the members who ride a turning
 *   move into or out of that mark, and of those who walk round the shape from it, worked out from
 *   the mark as dragged, in memory (`turnWalks`). The walks into the mark are those inside the
 *   edit window, as Preview plays them: on a turn cut at a count, from where each rider stands
 *   part way round.
 *
 * Who rides is read as the turn upkeep lays it (`shapeTurnUpkeep.ts`, `riderRun`): a member
 * listed at the same slot in both marks, walking one unbroken run of founding moves between them,
 * with no lane of its own on them that isn't a turn's.
 */

/** What these read of the show: the resolver and its mirror's lanes */
export interface TurnReads {
    /** A member's spans as the resolver plays them */
    spans(marcherId: number): readonly SpanInfo[];
    /** Where a member stands at a count */
    positionAt(marcherId: number, beat: number): XY;
    /**
     * The lane on a slot of a move: `turn` when its route turns (a frame, R-21), `own` for any
     * other (a drawn path, a group path, a walk round a shape), null for none
     */
    lane(transitionId: number, slot: number): "turn" | "own" | null;
    /** The walk round a shape (#1208) the lane on a slot of a move walks, null for none */
    walk(transitionId: number, slot: number): ShapeWalkLink | null;
    /** The frame (R-21) the lane on a slot of a move is walked in, null for none */
    frame(transitionId: number, slot: number): RouteFrame | null;
    /** A move's counts, and whether it follows the leader, as the turn upkeep reads them */
    transition(transitionId: number): TurnTransition | undefined;
}

/** A shape's marks (no order marks), in count order */
export function marksOfShape(
    recipes: readonly PlacedRecipe[],
    shapeKey: number,
): PlacedRecipe[] {
    return recipes
        .filter((r) => r.shapeKey === shapeKey && !ORDER_MARK_KINDS.has(r.kind))
        .sort((a, b) => recipeCount(a) - recipeCount(b) || a.id - b.id);
}

/** A stored mark as the turn planner reads it */
export const turnMarkOf = (recipe: PlacedRecipe): TurnMark => ({
    id: recipe.id,
    beat: recipeCount(recipe),
    shapeKey: recipe.shapeKey,
    kind: recipe.kind,
    kindVersion: recipe.kindVersion,
    params: recipe.params,
    members: recipe.ownMembers ?? recipe.members,
});

/** A turning move, or a walk round the shape, the playhead is inside, and the shape there */
export interface TurningShape {
    /** `turn`: riders turn with it between two marks; `walk`: members walk round it (#1208) */
    readonly role: "turn" | "walk";
    readonly shapeKey: number;
    /** The mark it turns from, or the one in force where the walk starts */
    readonly from: TurnMark;
    /** The mark it turns to; null for a walk, which ends on no mark of its own (D2) */
    readonly to: TurnMark | null;
    /** The counts its riders walk, or the walk's move */
    readonly run: { readonly start: number; readonly end: number };
    readonly between: ShapeBetween;
}

/**
 * The shape selected by `selected` (exactly the members of one of its marks) at `beat` when the
 * playhead is strictly inside a move between two of its marks that turns, with a member riding
 * the turn there, or strictly inside a walk round it; null otherwise, and at either end of the
 * riders' walk, where the shape stands on its spots and is selected as ever
 */
export function turningShapeAt({
    beat,
    recipes,
    selected,
    reads = storeReads(),
}: {
    beat: number;
    recipes: readonly PlacedRecipe[];
    selected: ReadonlySet<number>;
    reads?: TurnReads | null;
}): TurningShape | null {
    if (!reads || selected.size === 0) return null;
    const keys = new Set(
        recipes
            .filter((r) => r.members.some((m) => selected.has(m.marcherId)))
            .map((r) => r.shapeKey),
    );
    for (const key of keys) {
        const marks = marksOfShape(recipes, key);
        if (marks.some((m) => sameCount(recipeCount(m), beat))) continue;
        const found =
            turnAt(marks, key, beat, selected, reads) ??
            walkAt(marks, key, beat, selected, reads);
        if (found) return found;
    }
    return null;
}

/** Shape `key` turning at `beat` between two of `marks` (see `turningShapeAt`) */
function turnAt(
    marks: readonly PlacedRecipe[],
    key: number,
    beat: number,
    selected: ReadonlySet<number>,
    reads: TurnReads,
): TurningShape | null {
    const next = marks.findIndex((m) => recipeCount(m) > beat + 1e-9);
    if (next <= 0) return null;
    const a = turnMarkOf(marks[next - 1]!);
    const b = turnMarkOf(marks[next]!);
    if (sameCount(a.beat, b.beat)) return null;
    if (!listsExactly(a, selected) && !listsExactly(b, selected)) return null;
    const frame = turnFrameBetween(a, b);
    if (!frame) return null;
    const run = ridersRun(a, b, beat, reads);
    if (!run) return null;
    const between = shapeBetween(a, b, runProgress(run, beat), frame);
    return between
        ? { role: "turn", shapeKey: key, from: a, to: b, run, between }
        : null;
}

/**
 * Shape `key` walked round at `beat` (#1208): a member of the mark in force is strictly inside a
 * walk round it. The shape is the mark in force where the walk starts, carried as the walk's
 * routes carry their walkers (`walkThrough`): standing still (D3), or with a frame on them (P8).
 */
function walkAt(
    marks: readonly PlacedRecipe[],
    key: number,
    beat: number,
    selected: ReadonlySet<number>,
    reads: TurnReads,
): TurningShape | null {
    const last = marks.filter((m) => recipeCount(m) < beat).at(-1);
    if (!last) return null;
    const inForce = turnMarkOf(last);
    if (!listsExactly(inForce, selected)) return null;
    for (const { marcherId } of inForce.members) {
        const walk = walkThrough(reads.spans(marcherId), key, beat, reads);
        if (!walk) continue;
        const at = marks
            .filter((m) => recipeCount(m) <= walk.run.start + 1e-9)
            .at(-1);
        const from = at && turnMarkOf(at);
        const standing = from && shapeStanding(from, walk.p);
        if (from && standing)
            return {
                role: "walk",
                shapeKey: key,
                from,
                to: null,
                run: walk.run,
                between: { ...standing, frame: walk.frame, place: walk.place },
            };
    }
    return null;
}

/**
 * The walk round shape `key` that a member with `spans` is strictly inside at `beat`, read as the
 * resolver plays it: its parts (a walk cut in two, each part on its own move, linked as the
 * stretch of the whole it plays), and the frame each part's route is walked in (R-21), if any. A
 * frame is in field coordinates as its move starts, so the shape where the walk starts is carried
 * to the playhead through every part before at its end, then this one at its progress. Null when
 * the member isn't walking round the shape there.
 */
export function walkThrough(
    spans: readonly SpanInfo[],
    key: number,
    beat: number,
    reads: TurnReads,
): {
    run: { start: number; end: number };
    p: number;
    frame: RouteFrame | null;
    place: (x: XY) => XY;
} | null {
    const here = spans.findIndex(
        (s) =>
            s.kind !== "hold" && s.start < beat - 1e-9 && beat < s.end - 1e-9,
    );
    const linkAt = (i: number) => {
        const s = spans[i];
        return s?.transitionId == null || s.slot == null
            ? null
            : reads.walk(s.transitionId, s.slot);
    };
    const link = here < 0 ? null : linkAt(here);
    if (link?.shapeKey !== key) return null;
    // The parts before it and after it, each linked on the move next to it
    const nextTo = (i: number, way: -1 | 1) => {
        for (let j = i + way; j >= 0 && j < spans.length; j += way) {
            const s = spans[j]!;
            const meet = way < 0 ? s.end : s.start;
            const at = way < 0 ? spans[i]!.start : spans[i]!.end;
            if (!sameCount(meet, at)) return -1;
            if (s.kind !== "hold") return j;
        }
        return -1;
    };
    const joined = (a: ShapeWalkLink | null, b: ShapeWalkLink | null) =>
        a?.part !== undefined &&
        b?.part !== undefined &&
        a.shapeKey === b.shapeKey &&
        a.spots === b.spots &&
        a.part.of === b.part.of &&
        a.part.to === b.part.from;
    let first = here;
    for (
        let j = nextTo(first, -1);
        j >= 0 && joined(linkAt(j), linkAt(first));
    )
        [first, j] = [j, nextTo(j, -1)];
    let last = here;
    for (let j = nextTo(last, 1); j >= 0 && joined(linkAt(last), linkAt(j)); )
        [last, j] = [j, nextTo(j, 1)];
    const frameAt = (i: number) => {
        const s = spans[i]!;
        return reads.frame(s.transitionId!, s.slot!);
    };
    const before = spans
        .slice(first, here)
        .map((_, k) => frameAt(first + k))
        .flatMap((f) => (f ? [frameMotion(f)] : []));
    const frame = frameAt(here);
    const motion = frame && frameMotion(frame);
    const q = runProgress(
        { start: spans[here]!.start, end: spans[here]!.end },
        beat,
    );
    const run = { start: spans[first]!.start, end: spans[last]!.end };
    return {
        run,
        p: runProgress(run, beat),
        frame,
        place:
            before.length === 0 && !motion
                ? (x) => x
                : (x) => {
                      let y: readonly [number, number] = [x.x, x.y];
                      for (const m of before) y = m.push(1, y);
                      if (motion) y = motion.push(q, y);
                      return { x: y[0], y: y[1] };
                  },
    };
}

const listsExactly = (mark: TurnMark, ids: ReadonlySet<number>) =>
    mark.members.length === ids.size &&
    mark.members.every((m) => ids.has(m.marcherId));

/**
 * The counts the riders of the move from `a` to `b` walk, when one of them is turning at `beat`
 * (strictly inside its run, on a move whose lane turns): null when nobody is
 */
function ridersRun(
    a: TurnMark,
    b: TurnMark,
    beat: number,
    reads: TurnReads,
): { start: number; end: number } | null {
    for (const id of sameSlotMembers(a, b)) {
        const spans = reads.spans(id);
        const run = moveRun(spans, a.beat, b.beat);
        if (!run || beat <= run.start + 1e-9 || beat >= run.end - 1e-9)
            continue;
        const here = spans.find((s) => s.start <= beat && beat < s.end);
        if (
            here?.transitionId != null &&
            here.slot != null &&
            reads.lane(here.transitionId, here.slot) === "turn"
        )
            return run;
    }
    return null;
}

/** A rider's walk in a turning move, as the field draws it */
export interface TurnWalk {
    readonly marcherId: number;
    readonly from: XY;
    readonly to: XY;
    /** The points it passes between its ends, so it's drawn round the turn */
    readonly via: readonly XY[];
    /** Where it stands at progress `p` of its walk, 0 to 1 */
    at(p: number): XY;
}

/** A member of a mark being edited: its spot as the edit has it */
export interface EditedSpot {
    readonly marcherId: number;
    readonly slot: number;
    readonly x: number;
    readonly y: number;
}

/**
 * The walks of `box`'s members that ride a turning move into its mark (`into`) or out of it to
 * its shape's next mark (`out`), with the mark drawn as `params` and its members on `spots`: the
 * box as it's being edited, in memory, nothing written. A mark the edit would add on a count the
 * shape is only carried onto (`count`) turns from the mark it's carried from, and leaves the next
 * mark the rest of the turn (D5, as `shareOfTurn` saves it).
 */
export function turnWalks({
    box,
    params,
    spots,
    count,
    recipes = usePlacedBoxStore.getState().recipes,
    reads = storeReads(),
    windowStart = moveStart(),
}: {
    box: PlacedBox;
    params: unknown;
    spots: readonly EditedSpot[];
    /** The count the edit saves at: the box's own mark's, or the count it's carried onto */
    count: number;
    recipes?: readonly PlacedRecipe[];
    reads?: TurnReads | null;
    /** Where the edit window starts (the start flag, or the isolated move's start); null for none */
    windowStart?: number | null;
}): { into: TurnWalk[]; out: TurnWalk[] } {
    const none = { into: [], out: [] };
    if (!reads) return none;
    const marks = marksOfShape(recipes, box.recipe.shapeKey);
    const own = sameCount(recipeCount(box.recipe), count);
    const beforeRecipe = marks
        .filter((m) => recipeCount(m) < count - 1e-9)
        .at(-1);
    const afterRecipe = marks.find((m) => recipeCount(m) > count + 1e-9);
    // As the save would store it: its turn as drawn counted from the mark before (`commitBox`,
    // `markedRecipe`)
    const swept = turnSwept(box.params, params);
    const drawn = (own ? (drawnTurnOf(box.params) ?? 0) : 0) + swept;
    const edited: TurnMark = {
        id: own ? box.recipe.id : -1,
        beat: count,
        shapeKey: box.recipe.shapeKey,
        kind: box.recipe.kind,
        kindVersion: box.recipe.kindVersion,
        params: {
            ...(withDrawnTurn(params, drawn) as object),
            spots: box.spots,
        },
        members: spots.map(({ marcherId, slot }) => ({ marcherId, slot })),
    };
    const round = walksRound({
        box,
        edited,
        params,
        spots,
        count,
        until: afterRecipe && recipeCount(afterRecipe),
        marks,
        reads,
    });
    if (!beforeRecipe && !afterRecipe) return { into: [], out: round };
    const at = new Map(spots.map((s) => [s.marcherId, { x: s.x, y: s.y }]));
    const before = beforeRecipe && turnMarkOf(beforeRecipe);
    const after =
        afterRecipe && nextMark(before, edited, turnMarkOf(afterRecipe), own);
    return {
        // Inside the edit window, as Preview plays it: from where each one stands where it starts
        into: before
            ? walksBetween(
                  before,
                  edited,
                  reads,
                  (id, run) => ({
                      from: reads.positionAt(id, run.start),
                      to: at.get(id),
                  }),
                  windowStart === null
                      ? undefined
                      : { start: windowStart, end: count },
              )
            : [],
        out: [
            ...(after
                ? walksBetween(edited, after, reads, (id, run) => ({
                      from: at.get(id),
                      to: reads.positionAt(id, run.end),
                  }))
                : []),
            ...round,
        ],
    };
}

/**
 * The shape's next mark `after` the one being edited: as it is, or with the rest of the turn when
 * the edit adds a mark between two (D5: the added one keeps its own turn)
 */
function nextMark(
    before: TurnMark | undefined,
    edited: TurnMark,
    after: TurnMark,
    own: boolean,
): TurnMark {
    const shared = !own && before && shareOfTurn(before, edited, after);
    return shared
        ? { ...after, params: withDrawnTurn(after.params, shared.after) }
        : after;
}

/**
 * The walks round the shape (#1208) that start from the mark being edited, on its count or on one
 * it's carried onto before the shape's next mark (`until`): each member's walk round the loop as
 * dragged, from the spot it starts on, its link's `spots` on (`loopWalkPath`), as the upkeep will
 * write it once the edit is saved (`deriveWalk`). Where the designer's mark of the shape stands
 * where the walk ends (the bean, P8), the walk rides the frame from the mark as dragged to that
 * one (`walkFrameBetween`), as the resolver plays it; one the frame can't carry (another form)
 * unlinks, so it isn't drawn. A walk cut in two is drawn whole, from its first part.
 */
function walksRound({
    box,
    edited,
    params,
    spots,
    count,
    until,
    marks,
    reads,
}: {
    box: PlacedBox;
    /** The mark as dragged, as the save would store it */
    edited: TurnMark;
    params: unknown;
    spots: readonly EditedSpot[];
    count: number;
    until: number | undefined;
    /** The shape's marks, in count order */
    marks: readonly PlacedRecipe[];
    reads: TurnReads;
}): TurnWalk[] {
    const loop = box.kind.loop?.(params, box.spots);
    if (!loop) return [];
    const was = box.kind.loop?.(box.params, box.spots) ?? null;
    const n = loopSpots(loop);
    // Drawn from the loop's legs, sampled once for every walker
    const lines = loopLegLines(loop);
    // The frame each walk rides to the shape's mark where it ends, once for each end count
    const frames = new Map<number, FrameMotion | null | "anotherForm">();
    // The mark the walk starts from before the edit too: the walk's own mark where it ends is of
    // that loop (`ownsEndSpots`, as the upkeep reads it)
    const starts = [edited, turnMarkOf(box.recipe)];
    const frameTo = (end: number) => {
        if (!frames.has(end)) {
            const there = marks.find(
                (m) => !isUngrouped(m) && sameCount(recipeCount(m), end),
            );
            const mark = there && turnMarkOf(there);
            const frame =
                mark && ownsEndSpots(mark, starts)
                    ? walkFrameBetween(edited, mark)
                    : { frame: null };
            frames.set(
                end,
                "anotherForm" in frame
                    ? "anotherForm"
                    : frame.frame && frameMotion(frame.frame),
            );
        }
        return frames.get(end)!;
    };
    const walks: TurnWalk[] = [];
    for (const spot of spots) {
        for (const span of reads.spans(spot.marcherId)) {
            if (span.kind === "hold" || span.start < count - 1e-9) continue;
            if (until !== undefined && span.start >= until - 1e-9) break;
            if (span.transitionId == null || span.slot == null) continue;
            const link = reads.walk(span.transitionId, span.slot);
            if (link?.shapeKey !== box.recipe.shapeKey) continue;
            if (link.part && link.part.from > 0) continue;
            // From its spot in the mark, or on a count the shape is carried onto, the spot it
            // stands on there; off every spot it leaves the walk (`startSlot`, D6)
            const slot = sameCount(span.start, count)
                ? spot.slot
                : was &&
                  slotAt(was, reads.positionAt(spot.marcherId, span.start));
            if (slot === null) continue;
            // A loop with more or fewer spots keeps the walk's slide as a fraction of it (P6)
            const turns =
                link.n === undefined
                    ? link.spots
                    : scaledSpots(link.spots, link.n, n);
            if (!isWalkCount(n, turns)) continue;
            const ticks =
                link.part?.of ??
                Math.round((span.end - span.start) * TICKS_PER_BEAT);
            const motion = frameTo(span.start + ticks / TICKS_PER_BEAT);
            if (motion === "anotherForm") continue;
            const walk = walkRound(loop, lines, slot, turns, ticks, motion);
            if (walk) walks.push({ marcherId: spot.marcherId, ...walk });
        }
    }
    return walks;
}

/** How many points a walk riding a frame is drawn by, for each spot it goes round */
const FRAMED_POINTS_PER_SPOT = 8;

/**
 * A walk `turns` spots round `loop` from `slot` over `ticks`, as drawn and played: on the loop's
 * own lines when it rides no frame, else followed point by point as `motion` carries it
 */
function walkRound(
    loop: KindLoop,
    lines: readonly (readonly XY[])[],
    slot: number,
    turns: number,
    ticks: number,
    motion: FrameMotion | null,
): Omit<TurnWalk, "marcherId"> | null {
    const start = loopSpot(loop, slot);
    const stop = loopSpot(loop, walkEndSlot(loopSpots(loop), slot, turns));
    if (!start || !stop) return null;
    // Where it stands part way: the exact path the upkeep writes, worked out only when asked
    let player: ExactPlayer | null | undefined;
    const still = (p: number): XY => {
        if (p <= 0) return start;
        if (p >= 1) return stop;
        if (player === undefined) {
            const path = loopWalkPath(loop, slot, turns, ticks);
            player = path && exactPlayer(path);
        }
        if (!player) return start;
        const [x, y] = player.pointAt(p * ticks);
        return { x, y };
    };
    if (!motion) {
        const via = loopWalkVia(loop, lines, slot, turns);
        return via && { from: start, to: stop, via, at: still };
    }
    const at = (p: number): XY => {
        const q = Math.min(1, Math.max(0, p));
        const [x, y] = motion.push(q, [still(q).x, still(q).y]);
        return { x, y };
    };
    const points = Math.max(2, Math.abs(turns) * FRAMED_POINTS_PER_SPOT);
    const via: XY[] = [];
    for (let k = 1; k < points; k++) via.push(at(k / points));
    return { from: at(0), to: at(1), via, at };
}

/** The spot of `loop` standing at `at`, as a carried shape reads its members (`ON_SPOT`) */
function slotAt(loop: KindLoop, at: XY): number | null {
    for (let slot = 0; slot < loopSpots(loop); slot++) {
        const spot = loopSpot(loop, slot);
        if (
            spot &&
            Math.abs(spot.x - at.x) <= 0.01 &&
            Math.abs(spot.y - at.y) <= 0.01
        )
            return slot;
    }
    return null;
}

/**
 * The riders' walks of the move from mark `a` to mark `b`, each as the turn upkeep lays it
 * (`riderRun`: who rides, and each of its moves' part of the turn), from and to where `ends` puts
 * the member at its run's start and end. With `within` (the edit window), only the counts inside
 * it: a rider part way through a turn cut at a count there starts where it stands, mid-turn.
 */
function walksBetween(
    a: TurnMark,
    b: TurnMark,
    reads: TurnReads,
    ends: (
        marcherId: number,
        run: { start: number; end: number },
    ) => { from: XY | undefined; to: XY | undefined },
    within?: { start: number; end: number },
): TurnWalk[] {
    const frame = turnFrameBetween(a, b);
    if (!frame) return [];
    const walks: TurnWalk[] = [];
    for (const id of sameSlotMembers(a, b)) {
        const spans = reads.spans(id);
        const run = moveRun(spans, a.beat, b.beat);
        if (!run) continue;
        const { from, to } = ends(id, run);
        if (!from || !to) continue;
        const parts = riderRun({
            marcherId: id,
            from: a.beat,
            to: b.beat,
            frame,
            spans,
            transition: reads.transition,
            // A lane that isn't a turn's: a drawn path, a group path, a walk round a shape
            blocked: (transitionId, slot) =>
                reads.lane(transitionId, slot) === "own",
            at: (beat) =>
                fieldXY(
                    sameCount(beat, run.start)
                        ? from
                        : sameCount(beat, run.end)
                          ? to
                          : reads.positionAt(id, beat),
                ),
            linked: (transitionId, slot) =>
                reads.lane(transitionId, slot) === "turn",
        });
        const walk = parts && partsWalk(id, parts, run, frame.turn, within);
        if (walk) walks.push(walk);
    }
    return walks;
}

const fieldXY = (p: XY): [number, number] => [p.x, p.y];

/**
 * Member `marcherId`'s walk over the moves it rides (`parts`, one run's, in order), inside the
 * counts `within` when given. At each count it stands where its move's route puts it (its part of
 * the turn, from the move's start to its end), as played. Null when it doesn't walk there, or a
 * move there isn't one it rides (a lane of its own), which leaves it drawn straight.
 */
function partsWalk(
    marcherId: number,
    parts: readonly RiderPart[],
    run: { start: number; end: number },
    turn: number,
    within: { start: number; end: number } | undefined,
): TurnWalk | null {
    const lo = Math.max(run.start, within?.start ?? run.start);
    const hi = Math.min(run.end, within?.end ?? run.end);
    if (!(hi - lo > 1e-9)) return null;
    const used = parts
        .filter((part) => part.end > lo + 1e-9 && part.start < hi - 1e-9)
        .map((part) => ({
            part,
            motion: frameMotion(part.frame),
            A: { x: part.from[0], y: part.from[1] },
            B: { x: part.to[0], y: part.to[1] },
        }));
    // Every count from `lo` to `hi` on a move it rides
    let reach = lo;
    for (const { part } of used) {
        if (part.start > reach + 1e-9) return null;
        reach = part.end;
    }
    if (reach < hi - 1e-9) return null;
    const at = (p: number): XY => {
        const beat = lo + Math.min(1, Math.max(0, p)) * (hi - lo);
        const here =
            used.find(({ part }) => beat <= part.end + 1e-9) ?? used.at(-1)!;
        return riderAt(
            here.motion,
            here.A,
            here.B,
            (beat - here.part.start) / (here.part.end - here.part.start),
        );
    };
    const line = walkLine(at, (turn * (hi - lo)) / (run.end - run.start));
    return {
        marcherId,
        from: line[0]!,
        to: line.at(-1)!,
        via: line.slice(1, -1),
        at,
    };
}

/**
 * `walks` (each a member's, from where it starts to its spot) with those of the members that ride
 * a turn into the mark (`turn.into`) drawn round it instead, and the walks out of the mark that
 * turn (`turn.out`) added
 */
export function withTurnWalks(
    walks: readonly { from: XY; to: XY; marcherId?: number }[],
    turn: {
        readonly into: readonly TurnWalk[];
        readonly out: readonly TurnWalk[];
    },
): { from: XY; to: XY; via?: readonly XY[] }[] {
    const plain = (w: { from: XY; to: XY }) => ({ from: w.from, to: w.to });
    if (turn.into.length === 0 && turn.out.length === 0)
        return walks.map(plain);
    const riding = new Set(turn.into.map((w) => w.marcherId));
    return [
        ...walks
            .filter(
                (w) => w.marcherId === undefined || !riding.has(w.marcherId),
            )
            .map(plain),
        ...[...turn.into, ...turn.out].map((w) => ({
            from: w.from,
            to: w.to,
            via: w.via,
        })),
    ];
}

/**
 * The count an edit of `box` saves at: its own mark's, or, on a count it's only carried onto, the
 * count the edit lands on (`commitBox`'s plan)
 */
export function editedCount(box: PlacedBox): number {
    if (!box.carried) return box.endBeat;
    const plan = shapeEditPlan(box.endBeat);
    return plan.ok
        ? plan.beat
        : displayedBeat(useTimelineSelectionStore.getState());
}

/** A lane as these read it: whether its route turns, the route, and its frame */
interface LaneSeen {
    readonly kind: "turn" | "own";
    readonly route: number;
    readonly frame: RouteFrame | null;
}

/** The lanes of `snapshot` by move and slot, each told whether its route turns */
let laneIndex: {
    snapshot: TimelineSnapshot;
    version: number;
    lanes: Map<string, LaneSeen>;
} | null = null;

function lanesOf(
    snapshot: TimelineSnapshot,
    version: number,
): Map<string, LaneSeen> {
    if (laneIndex?.snapshot === snapshot && laneIndex.version === version)
        return laneIndex.lanes;
    const lanes = new Map<string, LaneSeen>();
    for (const lane of Object.values(snapshot.lanes ?? {})) {
        const frame: RouteFrame | undefined =
            snapshot.routes?.[lane.route]?.geometry.frame;
        lanes.set(`${lane.transition}:${lane.slot}`, {
            kind:
                frame && !snapshot.routes?.[lane.route]?.exact ? "turn" : "own",
            route: lane.route,
            frame: frame ?? null,
        });
    }
    laneIndex = { snapshot, version, lanes };
    return lanes;
}

/** What the field reads: the running resolver and its mirror; null with none */
export function storeReads(): TurnReads | null {
    const { resolver, version } = useTimelineResolverStore.getState();
    const host = getTimelineHost();
    if (!resolver || !host) return null;
    return readsOf(resolver, host.snapshot, version);
}

/**
 * {@link TurnReads} from a resolver, the snapshot it was built from, and the walks' links by route
 * (`readWalkLinks`, read with the recipes)
 */
export function readsOf(
    resolver: Resolver,
    snapshot: TimelineSnapshot,
    version = 0,
    walks: ReadonlyMap<number, ShapeWalkLink> = usePlacedBoxStore.getState()
        .walks ?? new Map(),
): TurnReads {
    const lanes = lanesOf(snapshot, version);
    return {
        spans: (id) => resolverSpans(resolver, id),
        positionAt: (id, beat) => {
            const [x, y] = editingPositionAt(resolver, id, beat);
            return { x, y };
        },
        lane: (transitionId, slot) =>
            lanes.get(`${transitionId}:${slot}`)?.kind ?? null,
        walk: (transitionId, slot) => {
            const lane = lanes.get(`${transitionId}:${slot}`);
            return (lane && walks.get(lane.route)) ?? null;
        },
        frame: (transitionId, slot) =>
            lanes.get(`${transitionId}:${slot}`)?.frame ?? null,
        transition: (transitionId) => {
            const t = snapshot.transitions[transitionId];
            return (
                t && {
                    start: t.start,
                    end: t.end,
                    followsLeader: t.style === "follow_the_leader",
                }
            );
        },
    };
}
