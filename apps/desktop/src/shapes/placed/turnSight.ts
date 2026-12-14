import {
    frameMotion,
    type FrameMotion,
    type Resolver,
    type RouteFrame,
    type SpanInfo,
    type TimelineSnapshot,
} from "@openmarch/core";
import { ORDER_MARK_KINDS } from "@/db-functions/shapeRecipes";
import { editingPositionAt } from "@/timeline/timelineIsolationPlan";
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
import type { PlacedBox, PlacedRecipe } from "./placedBox";
import { shapeEditPlan } from "./shapeEditPlan";
import { usePlacedBoxStore } from "./placedBoxStore";
import { recipeCount, sameCount } from "./recipeCount";
import {
    moveRun,
    riderAt,
    riderLine,
    runProgress,
    shapeBetween,
    type ShapeBetween,
} from "./turnMotion";
import {
    sameSlotMembers,
    shareOfTurn,
    turnFrameBetween,
    type TurnMark,
} from "./turnPairs";

/**
 * **Seeing a turning shape** (#355, bean council P9), read from the show as the field draws it:
 *
 * - **The in-between outline.** With a shape selected (its members exactly the selection) and the
 *   playhead strictly inside a move between two of its marks that turns, where its riders are
 *   turning, the shape as it stands there (`turningShapeAt`). The field draws it with no handles
 *   (`PlacedBoxesOverlay`): at a mark the shape is selected as ever, with its handles.
 * - **Live walks.** While a mark's handle is dragged, the walks of the members who ride a turning
 *   move into or out of that mark, worked out from the mark as dragged, in memory (`turnWalks`).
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

/** A turning move the playhead is inside, and the shape as it stands there */
export interface TurningShape {
    readonly shapeKey: number;
    /** The marks it turns between */
    readonly from: TurnMark;
    readonly to: TurnMark;
    /** The counts its riders walk */
    readonly run: { readonly start: number; readonly end: number };
    readonly between: ShapeBetween;
}

/**
 * The shape selected by `selected` (exactly the members of one of its marks) at `beat` when the
 * playhead is strictly inside a move between two of its marks that turns, with a member riding
 * the turn there; null otherwise, and at either end of the riders' walk, where the shape stands on
 * its spots and is selected as ever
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
        const next = marks.findIndex((m) => recipeCount(m) > beat + 1e-9);
        if (next <= 0) continue;
        const a = turnMarkOf(marks[next - 1]!);
        const b = turnMarkOf(marks[next]!);
        if (sameCount(a.beat, beat) || sameCount(a.beat, b.beat)) continue;
        if (!listsExactly(a, selected) && !listsExactly(b, selected)) continue;
        const frame = turnFrameBetween(a, b);
        if (!frame) continue;
        const run = ridersRun(a, b, beat, reads);
        if (!run) continue;
        const between = shapeBetween(a, b, runProgress(run, beat), frame);
        if (between) return { shapeKey: key, from: a, to: b, run, between };
    }
    return null;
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
}: {
    box: PlacedBox;
    params: unknown;
    spots: readonly EditedSpot[];
    /** The count the edit saves at: the box's own mark's, or the count it's carried onto */
    count: number;
    recipes?: readonly PlacedRecipe[];
    reads?: TurnReads | null;
}): { into: TurnWalk[]; out: TurnWalk[] } {
    const none = { into: [], out: [] };
    if (!reads) return none;
    const marks = marksOfShape(recipes, box.recipe.shapeKey);
    const own = sameCount(recipeCount(box.recipe), count);
    const beforeRecipe = marks
        .filter((m) => recipeCount(m) < count - 1e-9)
        .at(-1);
    const afterRecipe = marks.find((m) => recipeCount(m) > count + 1e-9);
    if (!beforeRecipe && !afterRecipe) return none;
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
    const at = new Map(spots.map((s) => [s.marcherId, { x: s.x, y: s.y }]));
    const before = beforeRecipe && turnMarkOf(beforeRecipe);
    let after = afterRecipe && turnMarkOf(afterRecipe);
    // A mark added between two keeps its own turn, and the next one the rest (D5)
    if (!own && before && after) {
        const shared = shareOfTurn(before, edited, after);
        if (shared)
            after = {
                ...after,
                params: withDrawnTurn(after.params, shared.after),
            };
    }
    return {
        into: before
            ? walksBetween(before, edited, reads, (id, run) => ({
                  from: reads.positionAt(id, run.start),
                  to: at.get(id),
              }))
            : [],
        out: after
            ? walksBetween(edited, after, reads, (id, run) => ({
                  from: at.get(id),
                  to: reads.positionAt(id, run.end),
              }))
            : [],
    };
}

/** The riders' walks of the move from mark `a` to mark `b`, from and to where `ends` puts them */
function walksBetween(
    a: TurnMark,
    b: TurnMark,
    reads: TurnReads,
    ends: (
        marcherId: number,
        run: { start: number; end: number },
    ) => { from: XY | undefined; to: XY | undefined },
): TurnWalk[] {
    const frame = turnFrameBetween(a, b);
    if (!frame) return [];
    const motion = frameMotion(frame);
    const walks: TurnWalk[] = [];
    for (const id of sameSlotMembers(a, b)) {
        const spans = reads.spans(id);
        const run = moveRun(spans, a.beat, b.beat);
        if (!run || !rides(spans, run, reads)) continue;
        const { from, to } = ends(id, run);
        if (from && to) walks.push(walkOf(id, motion, from, to));
    }
    return walks;
}

/** Whether a member rides its run: none of its moves there has a lane of its own that isn't a turn's */
function rides(
    spans: readonly SpanInfo[],
    run: { start: number; end: number },
    reads: TurnReads,
): boolean {
    return spans.every(
        (s) =>
            s.kind === "hold" ||
            s.end <= run.start + 1e-9 ||
            s.start >= run.end - 1e-9 ||
            s.transitionId == null ||
            s.slot == null ||
            reads.lane(s.transitionId, s.slot) !== "own",
    );
}

function walkOf(
    marcherId: number,
    motion: FrameMotion,
    from: XY,
    to: XY,
): TurnWalk {
    const line = riderLine(motion, from, to);
    return {
        marcherId,
        from,
        to,
        via: line.slice(1, -1),
        at: (p) => riderAt(motion, from, to, p),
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

/** The lanes of `snapshot` by move and slot, each told whether its route turns */
let laneIndex: {
    snapshot: TimelineSnapshot;
    version: number;
    lanes: Map<string, "turn" | "own">;
} | null = null;

function lanesOf(
    snapshot: TimelineSnapshot,
    version: number,
): Map<string, "turn" | "own"> {
    if (laneIndex?.snapshot === snapshot && laneIndex.version === version)
        return laneIndex.lanes;
    const lanes = new Map<string, "turn" | "own">();
    for (const lane of Object.values(snapshot.lanes ?? {})) {
        const frame: RouteFrame | undefined =
            snapshot.routes?.[lane.route]?.geometry.frame;
        lanes.set(`${lane.transition}:${lane.slot}`, frame ? "turn" : "own");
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

/** {@link TurnReads} from a resolver and the snapshot it was built from */
export function readsOf(
    resolver: Resolver,
    snapshot: TimelineSnapshot,
    version = 0,
): TurnReads {
    const lanes = lanesOf(snapshot, version);
    return {
        spans: (id) => resolverSpans(resolver, id),
        positionAt: (id, beat) => {
            const [x, y] = editingPositionAt(resolver, id, beat);
            return { x, y };
        },
        lane: (transitionId, slot) =>
            lanes.get(`${transitionId}:${slot}`) ?? null,
    };
}
