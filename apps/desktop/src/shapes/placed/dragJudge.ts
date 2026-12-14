import type { ShapeRecipeMember } from "@/db-functions/shapeRecipes";
import type { AnyToolKind } from "../tool/toolKind";
import type { XY } from "../types";
import {
    PLACED_KINDS,
    boxesAt,
    isUngrouped,
    membershipAfter,
    movedBox,
    onSpot,
    placedOf,
    whoStands,
    withoutMembers,
    type MembershipChange,
    type PlacedBox,
    type PlacedRecipe,
} from "./placedBox";
import { recipeCount, sameCount } from "./recipeCount";

/**
 * **What a drag does to the shapes its marchers are in** (ADR 0006 §9.3, one rule; design note
 * `membership-rule.md`, 2026-12-13). A drag is read once, on the shape seen at the playhead: the
 * shape moved, marchers were pulled out of it, or marchers traded spots. That reading is saved on
 * every count where the drag moved those marchers, and nowhere else.
 *
 * 1. **One verdict per shape, at the playhead.** Each shape's mark in force there, as `boxesAt`
 *    reads it before the edit, with every dragged marcher on its new spot (`membershipAfter`).
 *    A mark its shape has since replaced gets no verdict.
 * 2. **Every mark the drag reached is re-fitted at its own count**, in this order: (a) a dragged
 *    marcher that didn't travel with its shape and now stands on none of the mark's spots leaves
 *    it, its spot kept as a hole; (b) if more than half of the marchers standing in it traveled
 *    with their shape (`MARK_MOVES_WITH`), the mark moves with them, frame, holes and turn
 *    kept; (c) otherwise dragged marchers that now stand on each other's spots are listed there.
 *    Nobody else is ever taken off a list or given another spot.
 * 3. **If the playhead still doesn't show the verdict, it is saved there**, as a new mark of the
 *    shape with each member where it stands and no turn copied: the result is checked, never
 *    predicted.
 *
 * A dragged marcher **lands** at the count its new spot starts at (the playhead, its hold's start
 * when the whole hold moved, or 0 for its starting spot) and stands there **until** it next moves
 * (the end of its standing span at the playhead before the edit). A mark is **reached** when it
 * lists a dragged marcher and its count is inside that span. Everything here is pure; the writer
 * is `boxMembershipEdit`.
 */

/** How many of the marchers standing in a reached mark must travel with their shape for it to move */
export type MarkRide = "more than half" | "all";

/**
 * Rule 2(b), a taste call for the owner's end try (membership-rule.md, change 3): a reached mark
 * moves with its marchers when **more than half** of those standing in it traveled with their
 * shape, so a shape dragged whole stays one mark on every count it was carried through. `"all"` is
 * the other option: it matches the playhead's own rule exactly, and saves the moved shape at the
 * playhead instead whenever anyone standing in the earlier mark stayed.
 */
export const MARK_MOVES_WITH: MarkRide = "more than half";

/** A count within this of another is the same count */
const EPS = 1e-9;

/** Where a dragged marcher's new spot is, from which count, and until when */
export interface Landing {
    /** The count its new spot starts at */
    readonly at: number;
    /** The last count it stands still on it, before it next moves (`Infinity` for good) */
    readonly until: number;
    readonly to: XY;
}

/** A mark the drag reached, re-fitted at its own count (rule 2) */
export interface MarkRefit {
    /** The mark as stored before the edit */
    readonly recipe: PlacedRecipe;
    /** The mark as re-fitted */
    readonly after: PlacedRecipe;
    /** It moved with its marchers, by this much */
    readonly delta: XY | null;
    /** The members taken off it: pulled out */
    readonly left: readonly number[];
    /** Members now listed on another spot, each with its new slot and spot */
    readonly relisted: readonly ShapeRecipeMember[];
}

/** A shape saved at the playhead because it didn't read as its verdict there (rule 3) */
export interface PlayheadSave {
    /** The shape as read at the playhead before the edit */
    readonly box: PlacedBox;
    readonly change: Exclude<MembershipChange, { type: "none" }>;
    /** The shape's own mark is at the playhead: the save goes over it */
    readonly own: boolean;
}

export interface DragJudgement {
    readonly refits: readonly MarkRefit[];
    readonly saves: readonly PlayheadSave[];
    /** Rule 1: each shape in force at the playhead as read there, and what the drag does to it */
    readonly verdicts: readonly {
        readonly box: PlacedBox;
        readonly change: MembershipChange;
    }[];
    /** The dragged marchers that traveled with their shape, and by how much */
    readonly traveled: ReadonlyMap<number, XY>;
}

const minus = (a: XY, b: XY): XY => ({ x: a.x - b.x, y: a.y - b.y });
const ORIGIN: XY = { x: 0, y: 0 };

/**
 * The drag's judgement (rules 1 to 3 above).
 *
 * @param recipes every mark of the shapes the dragged marchers are in, and of the shapes listing
 *   their members (`readShapeRecipesAround`), as stored before the edit
 * @param beat the playhead: the count the drag is made at
 * @param landings each dragged marcher's landing
 * @param before where a marcher stood at a count before the edit
 * @param ride rule 2(b), `MARK_MOVES_WITH` unless a test picks the other option
 */
export function judgeDrag({
    recipes,
    beat,
    landings,
    before,
    ride = MARK_MOVES_WITH,
    kinds = PLACED_KINDS,
}: {
    recipes: readonly PlacedRecipe[];
    beat: number;
    landings: ReadonlyMap<number, Landing>;
    before: (marcherId: number, count: number) => XY | undefined;
    ride?: MarkRide;
    kinds?: readonly AnyToolKind[];
}): DragJudgement {
    const drag = readingOf({ beat, landings, before, kinds });

    // Rule 1. One verdict per shape, on the shape in force at the playhead as it reads there
    const verdicts = boxesAt({
        recipes,
        beat,
        positionOf: drag.atPlayhead,
        kinds,
    })
        .filter(drag.inForce)
        .map((box) => ({
            box,
            change: membershipAfter(box, drag.moved, true),
        }));
    const traveled = new Map<number, XY>();
    for (const { box, change } of verdicts)
        if (change.type === "move")
            for (const m of box.recipe.members)
                if (drag.moved.has(m.marcherId))
                    traveled.set(m.marcherId, change.delta);

    // Rule 2. Every mark the drag reached, re-fitted at its own count
    const refits = [...recipes]
        .sort((a, b) => recipeCount(a) - recipeCount(b))
        .flatMap((recipe) => refitMark(recipe, drag, traveled, ride) ?? []);

    // Rule 3. A shape that still doesn't read as its verdict at the playhead is saved there
    const saves = playheadSaves(recipes, refits, verdicts, drag);
    return { refits, saves, verdicts, traveled };
}

/** What judging a drag reads, worked out once (`readingOf`) */
interface DragReading {
    readonly beat: number;
    readonly landings: ReadonlyMap<number, Landing>;
    /** Each dragged marcher's new spot */
    readonly moved: ReadonlyMap<number, XY>;
    readonly before: (id: number, count: number) => XY | undefined;
    /** Whether the drag moved `id` at `count`: it stands on its new spot there */
    readonly reached: (id: number, count: number) => boolean;
    /** Where `id` stood at the playhead before the edit */
    readonly atPlayhead: (id: number) => XY | undefined;
    /** Where `id` stood at `count` before the edit, read once for a marcher the drag reached */
    readonly was: (id: number, count: number) => XY | undefined;
    /** The shape is in force at the playhead: its own mark there, or carried there */
    readonly inForce: (box: PlacedBox) => boolean;
    readonly kinds: readonly AnyToolKind[];
}

function readingOf({
    beat,
    landings,
    before,
    kinds,
}: Pick<DragReading, "beat" | "landings" | "before" | "kinds">): DragReading {
    const reached = (id: number, count: number) => {
        const landing = landings.get(id);
        return (
            !!landing &&
            landing.at <= count + EPS &&
            count <= landing.until + EPS
        );
    };
    // Where each marcher stood at the playhead before the edit, read once
    const stood = new Map<number, XY | undefined>();
    const atPlayhead = (id: number) => {
        if (!stood.has(id)) stood.set(id, before(id, beat));
        return stood.get(id);
    };
    return {
        beat,
        landings,
        moved: new Map(
            [...landings].map(([id, landing]) => [id, landing.to] as const),
        ),
        before,
        reached,
        atPlayhead,
        // A marcher the drag reached at a count stood still from its landing through the
        // playhead: where it stood at the playhead is where it stood there
        was: (id, count) =>
            reached(id, count) ? atPlayhead(id) : before(id, count),
        inForce: (box) =>
            box.carried === true || sameCount(recipeCount(box.recipe), beat),
        kinds,
    };
}

/** Rule 2 for one mark: the mark as re-fitted, or null when the drag didn't reach it or changes nothing */
function refitMark(
    recipe: PlacedRecipe,
    drag: DragReading,
    traveled: ReadonlyMap<number, XY>,
    ride: MarkRide,
): MarkRefit | null {
    const { reached, landings, before, kinds } = drag;
    // Only a shape's marks: an ungroup mark or an order mark lists marchers, but has no spots
    if (isUngrouped(recipe) || !placedOf(recipe, kinds)) return null;
    const count = recipeCount(recipe);
    const hit = recipe.members.filter((m) => reached(m.marcherId, count));
    if (hit.length === 0) return null;
    const spotOf = new Map(recipe.members.map((m) => [m.marcherId, m]));
    // Who stands where now. Only the marchers the drag moved here are re-fitted: the rest keep
    // their listing, on their own spot or off it
    const stands = whoStands(
        recipe.members,
        (id) => {
            if (reached(id, count)) return landings.get(id)!.to;
            const spot = spotOf.get(id)!;
            const p = before(id, count);
            return p !== undefined && onSpot(p, spot) ? spot : undefined;
        },
        true,
    );
    const on = new Set(
        stands.listed.flatMap((m, j) => (stands.on[j] ? [m.marcherId] : [])),
    );
    // (a) Pulled out: on none of the mark's spots now, and not because its shape moved
    const gone = new Set(
        hit
            .filter((m) => !on.has(m.marcherId) && !traveled.has(m.marcherId))
            .map((m) => m.marcherId),
    );
    const left = [...gone];
    const kept = left.length > 0 ? withoutMembers(recipe, left) : recipe;
    // (b) Moved with its marchers
    const delta = ridesBy(recipe, gone, drag, traveled, ride);
    if (delta) {
        const out = movedBox(
            {
                recipe: kept,
                ...placedOf(kept, kinds)!,
                endBeat: count,
                open: [],
            },
            delta,
        );
        return {
            recipe,
            after: { ...kept, params: out.params, members: out.members },
            delta,
            left,
            relisted: [],
        };
    }
    // (c) Traded spots: listed where they stand
    const relisted = (stands.relisted ?? []).filter(
        (m) =>
            !gone.has(m.marcherId) && spotOf.get(m.marcherId)!.slot !== m.slot,
    );
    if (left.length === 0 && relisted.length === 0) return null;
    const relistedOf = new Map(relisted.map((m) => [m.marcherId, m]));
    return {
        recipe,
        after: {
            ...kept,
            members: kept.members
                .map((m) => relistedOf.get(m.marcherId) ?? m)
                .sort((a, b) => a.slot - b.slot),
        },
        delta: null,
        left,
        relisted,
    };
}

/**
 * Rule 2(b): how far `recipe` moves with its marchers, or null when it stays. It moves when more
 * of those standing in it (all of them, with `ride` "all") traveled with their shape, the same
 * way, than stayed; `gone` are the members leaving it.
 */
function ridesBy(
    recipe: PlacedRecipe,
    gone: ReadonlySet<number>,
    { reached, was, moved }: DragReading,
    traveled: ReadonlyMap<number, XY>,
    ride: MarkRide,
): XY | null {
    const count = recipeCount(recipe);
    const present = recipe.members.filter((m) => {
        if (gone.has(m.marcherId)) return false;
        const p = was(m.marcherId, count);
        return p !== undefined && onSpot(p, m);
    });
    const riders = present.filter((m) => {
        const delta = traveled.get(m.marcherId);
        return (
            delta !== undefined &&
            reached(m.marcherId, count) &&
            onSpot(minus(moved.get(m.marcherId)!, m), delta)
        );
    });
    const stayers = present.length - riders.length;
    const delta =
        riders.length > 0 ? traveled.get(riders[0]!.marcherId)! : null;
    return delta !== null &&
        !onSpot(delta, ORIGIN) &&
        (ride === "all" ? stayers === 0 : riders.length > stayers) &&
        riders.every((m) => onSpot(traveled.get(m.marcherId)!, delta))
        ? delta
        : null;
}

/** Rule 3: the shapes that don't read as their verdicts at the playhead once `refits` are written */
function playheadSaves(
    recipes: readonly PlacedRecipe[],
    refits: readonly MarkRefit[],
    verdicts: DragJudgement["verdicts"],
    { beat, reached, moved, atPlayhead, inForce, kinds }: DragReading,
): PlayheadSave[] {
    const refitted = new Map(refits.map((r) => [r.recipe.id, r.after]));
    const out = recipes
        .map((r) => refitted.get(r.id) ?? r)
        .filter((r) => r.members.length > 0);
    const shownAfter = boxesAt({
        recipes: out,
        beat,
        positionOf: (id) =>
            reached(id, beat) ? moved.get(id) : atPlayhead(id),
        kinds,
    }).filter(inForce);
    const saves: PlayheadSave[] = [];
    for (const { box, change } of verdicts) {
        if (change.type === "none") continue;
        const now = shownAfter.find(
            (b) => b.recipe.shapeKey === box.recipe.shapeKey,
        );
        if (readsAs(box, change, now, moved)) continue;
        saves.push({
            box,
            change,
            own:
                sameCount(recipeCount(box.recipe), beat) &&
                out.some((r) => r.id === box.recipe.id),
        });
    }
    return saves;
}

/**
 * Rule 3's check: whether the shape read at the playhead after the edit (`now`) shows the verdict
 * `change` on `box` (the shape there before). Moved: every dragged member that stood in it stands
 * in it. Pulled out: the pulled are gone, and every dragged member still listed stands on a spot.
 */
function readsAs(
    box: PlacedBox,
    change: Exclude<MembershipChange, { type: "none" }>,
    now: PlacedBox | undefined,
    moved: ReadonlyMap<number, XY>,
): boolean {
    const listed = new Set(now?.recipe.members.map((m) => m.marcherId));
    const off = new Set(now?.open.map((o) => o.marcherId));
    const away = new Set(box.open.map((o) => o.marcherId));
    const dragged = box.recipe.members.filter(
        (m) => moved.has(m.marcherId) && !away.has(m.marcherId),
    );
    if (change.type === "move")
        return (
            !!now &&
            dragged.every(
                (m) => listed.has(m.marcherId) && !off.has(m.marcherId),
            )
        );
    return (
        change.left.every((id) => !listed.has(id)) &&
        dragged.every((m) => !listed.has(m.marcherId) || !off.has(m.marcherId))
    );
}

/**
 * The last count a marcher stands still through from `beat` on, from its spans before the edit
 * (the resolver's `spanInfos`): the end of the hold (a span with no move) at `beat`, running on
 * through any hold right after it; `beat` itself when it is moving there.
 */
export function standsUntil(
    spans: readonly { start: number; end: number; kind: string }[],
    beat: number,
): number {
    // The span at `beat`: the last one starting at or before it
    let i = -1;
    for (let k = 0; k < spans.length; k++) {
        if (spans[k]!.start <= beat + EPS) i = k;
        else break;
    }
    if (i === -1 || spans[i]!.kind !== "hold") return beat;
    let end = spans[i]!.end;
    while (
        spans[i + 1]?.kind === "hold" &&
        Math.abs(spans[i + 1]!.start - end) < EPS
    )
        end = spans[++i]!.end;
    return Math.max(end, beat);
}
