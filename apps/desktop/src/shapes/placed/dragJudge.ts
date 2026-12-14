import type { ShapeRecipeMember } from "@/db-functions/shapeRecipes";
import type { AnyToolKind } from "../tool/toolKind";
import type { XY } from "../types";
import {
    PLACED_KINDS,
    boxesAt,
    isUngrouped,
    membersHere,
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
 *    A mark its shape has since replaced gets no verdict. At the shape's own count only marchers
 *    moved together trade spots: one dragged onto the spot of a member the drag didn't move is
 *    pulled out, as it always was there. A marcher Basic didn't move (locked on the page) is
 *    judged where it was asked to go: when the rest move the shape, it leaves it.
 * 2. **Every mark the drag reached is re-fitted at its own count**, in this order: (a) a marcher
 *    the playhead's verdict pulled out of the shape (or a dragged marcher in no shape there) that
 *    now stands on none of the mark's spots leaves it, its spot kept as a hole; (b) in a mark of a
 *    shape the verdict moved, if more than half of the marchers standing in it are that shape's
 *    members and traveled with it (`MARK_MOVES_WITH`), the mark moves with them, frame, holes
 *    and turn kept, and the members Basic didn't move leave it; (c) otherwise dragged marchers
 *    that now stand on each other's spots are listed there. Nobody else is ever taken off a list
 *    or given another spot, and a mark of a shape the drag didn't move never moves.
 * 3. **If the playhead still doesn't show the verdict, it is saved there**, as a new mark of the
 *    shape with each member where it stands and no turn copied: the result is checked, never
 *    predicted.
 *
 * A dragged marcher **lands** at the count its new spot starts at (the playhead, its hold's start
 * when the whole hold moved, or 0 for its starting spot) and stands there **until** it next moves
 * (the end of its standing span at that count before the edit, `standsUntil`). A mark is
 * **reached** when it lists a dragged marcher and its count is inside that span. Everything here
 * is pure; the writer is `boxMembershipEdit`.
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
    /** With a move: the members Basic didn't move, who leave the moved shape */
    readonly refused: readonly number[];
    /** The shape's own mark is at the playhead: the save goes over it */
    readonly own: boolean;
}

/** Rule 1's verdict on one shape */
export interface DragVerdict {
    /** The shape in force at the playhead, as read there before the edit */
    readonly box: PlacedBox;
    readonly change: MembershipChange;
    /** With a move: its members Basic didn't move (locked), who leave it */
    readonly refused: readonly number[];
}

export interface DragJudgement {
    readonly refits: readonly MarkRefit[];
    readonly saves: readonly PlayheadSave[];
    /** Rule 1: each shape in force at the playhead as read there, and what the drag does to it */
    readonly verdicts: readonly DragVerdict[];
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
 * @param refused where Basic was asked to move marchers it didn't move (locked on the page)
 * @param before where a marcher stood at a count before the edit
 * @param ride rule 2(b), `MARK_MOVES_WITH` unless a test picks the other option
 */
export function judgeDrag({
    recipes,
    beat,
    landings,
    refused = new Map(),
    before,
    ride = MARK_MOVES_WITH,
    kinds = PLACED_KINDS,
}: {
    recipes: readonly PlacedRecipe[];
    beat: number;
    landings: ReadonlyMap<number, Landing>;
    refused?: ReadonlyMap<number, XY>;
    before: (marcherId: number, count: number) => XY | undefined;
    ride?: MarkRide;
    kinds?: readonly AnyToolKind[];
}): DragJudgement {
    const drag = readingOf({ beat, landings, refused, before, kinds });

    // Rule 1. One verdict per shape, on the shape in force at the playhead as it reads there
    const verdicts = boxesAt({
        recipes,
        beat,
        positionOf: drag.atPlayhead,
        kinds,
    })
        .filter(drag.inForce)
        .map((box) => verdictOn(box, drag));
    const judged = judgedShapes(verdicts, drag);

    // Rule 2. Every mark the drag reached, re-fitted at its own count
    const refits = [...recipes]
        .sort((a, b) => recipeCount(a) - recipeCount(b))
        .flatMap((recipe) => refitMark(recipe, drag, judged, ride) ?? []);

    // Rule 3. A shape that still doesn't read as its verdict at the playhead is saved there
    const saves = playheadSaves(recipes, refits, verdicts, drag);
    const traveled = new Map<number, XY>();
    for (const shape of judged.moving.values())
        for (const id of shape.members) traveled.set(id, shape.delta);
    return { refits, saves, verdicts, traveled };
}

/**
 * Rule 1 on one shape. At its own count, a spot is filled only by its member or by a member moved
 * with it: the spots of members the drag didn't move are kept for them. Basic's refused moves
 * count when more than half of the members standing in the shape moved and the shape moves whole
 * with them (the refused members then leave it); otherwise the shape is judged on the moves
 * written, so members Basic didn't move stay in it.
 */
function verdictOn(box: PlacedBox, drag: DragReading): DragVerdict {
    const reserved =
        box.carried === true
            ? undefined
            : new Set(
                  box.recipe.members
                      .map((m) => m.marcherId)
                      .filter((id) => !drag.moved.has(id)),
              );
    const asked = box.recipe.members.filter((m) =>
        drag.refused.has(m.marcherId),
    );
    const standing = membersHere(box);
    const movers = standing.filter((m) => drag.moved.has(m.marcherId)).length;
    if (asked.length > 0 && movers * 2 > standing.length) {
        const change = membershipAfter(
            box,
            new Map([...drag.moved, ...drag.refused]),
            true,
        );
        if (change.type === "move")
            return {
                box,
                change,
                refused: asked.map((m) => m.marcherId),
            };
    }
    return {
        box,
        change: membershipAfter(box, drag.moved, true, reserved),
        refused: [],
    };
}

/** A shape the playhead's verdict moved whole (rule 1), as rule 2(b) reads it */
interface MovingShape {
    readonly delta: XY;
    /** Its members standing in it at the playhead, all of whom the drag moved: they traveled with it */
    readonly members: ReadonlySet<number>;
    /** Its members Basic didn't move: they leave every mark of it that moves */
    readonly refused: ReadonlySet<number>;
}

/** What rule 2 needs from the verdicts: who each shape's verdict pulled out, and the shapes it moved */
interface JudgedShapes {
    /** Whether `id` was pulled out of the shape `recipe` is a mark of (rule 2(a)) */
    readonly pulled: (recipe: PlacedRecipe, id: number) => boolean;
    /** The shapes moved whole, by `shapeKey` */
    readonly moving: ReadonlyMap<number, MovingShape>;
}

function judgedShapes(
    verdicts: readonly DragVerdict[],
    drag: DragReading,
): JudgedShapes {
    // Each judged shape's members at the playhead, and who its verdict pulled out
    const judgedIn = new Map<
        number,
        { members: ReadonlySet<number>; left: ReadonlySet<number> }
    >();
    const moving = new Map<number, MovingShape>();
    const inShape = new Set<number>();
    const anyPulled = new Set<number>();
    for (const { box, change, refused } of verdicts) {
        for (const m of box.recipe.members) inShape.add(m.marcherId);
        const left = change.type === "leave" ? change.left : [];
        for (const id of left) anyPulled.add(id);
        judgedIn.set(box.recipe.shapeKey, {
            members: new Set(box.recipe.members.map((m) => m.marcherId)),
            left: new Set(left),
        });
        const away = new Set(box.open.map((o) => o.marcherId));
        if (change.type === "move")
            moving.set(box.recipe.shapeKey, {
                delta: change.delta,
                members: new Set(
                    box.recipe.members
                        .map((m) => m.marcherId)
                        .filter((id) => drag.moved.has(id) && !away.has(id)),
                ),
                refused: new Set(refused),
            });
    }
    return {
        // A member of a shape judged at the playhead: if its verdict pulled it out. Any other (its
        // shape isn't in force there, or a later shape took it): if a verdict pulled it out of a
        // shape, or it is a dragged marcher in no shape at the playhead
        pulled: (recipe, id) => {
            const own = judgedIn.get(recipe.shapeKey);
            if (own?.members.has(id)) return own.left.has(id);
            return (
                anyPulled.has(id) || (drag.moved.has(id) && !inShape.has(id))
            );
        },
        moving,
    };
}

/** What judging a drag reads, worked out once (`readingOf`) */
interface DragReading {
    readonly beat: number;
    readonly landings: ReadonlyMap<number, Landing>;
    /** Each dragged marcher's new spot */
    readonly moved: ReadonlyMap<number, XY>;
    /** Where Basic was asked to move marchers it didn't move */
    readonly refused: ReadonlyMap<number, XY>;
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
    refused,
    before,
    kinds,
}: Pick<
    DragReading,
    "beat" | "landings" | "refused" | "before" | "kinds"
>): DragReading {
    const reached = (id: number, count: number) => {
        const landing = landings.get(id);
        return (
            !!landing &&
            landing.at <= count + EPS &&
            count <= landing.until + EPS
        );
    };
    const once = (read: (id: number) => XY | undefined) => {
        const seen = new Map<number, XY | undefined>();
        return (id: number) => {
            if (!seen.has(id)) seen.set(id, read(id));
            return seen.get(id);
        };
    };
    // Where each marcher stood at the playhead, and at its landing, before the edit
    const atPlayhead = once((id) => before(id, beat));
    const atLanding = once((id) => before(id, landings.get(id)!.at));
    return {
        beat,
        landings,
        moved: new Map(
            [...landings].map(([id, landing]) => [id, landing.to] as const),
        ),
        refused,
        before,
        reached,
        atPlayhead,
        // A marcher the drag reached at a count stood still there from its landing: where it
        // stood at its landing is where it stood there
        was: (id, count) =>
            reached(id, count) ? atLanding(id) : before(id, count),
        inForce: (box) =>
            box.carried === true || sameCount(recipeCount(box.recipe), beat),
        kinds,
    };
}

/**
 * Who stands where in `recipe` at its count after the drag. Only the marchers the drag moved
 * there are re-fitted: the rest keep their listing, on their own spot or off it. At the playhead,
 * the shape's own count, only marchers moved together trade spots (rule 1).
 */
function standsNow(
    recipe: PlacedRecipe,
    { reached, landings, before, beat }: DragReading,
) {
    const count = recipeCount(recipe);
    const spotOf = new Map(recipe.members.map((m) => [m.marcherId, m]));
    return whoStands(
        recipe.members,
        (id) => {
            if (reached(id, count)) return landings.get(id)!.to;
            const spot = spotOf.get(id)!;
            const p = before(id, count);
            return p !== undefined && onSpot(p, spot) ? spot : undefined;
        },
        true,
        sameCount(count, beat)
            ? new Set(
                  recipe.members
                      .map((m) => m.marcherId)
                      .filter((id) => !reached(id, count)),
              )
            : undefined,
    );
}

/** Rule 2 for one mark: the mark as re-fitted, or null when the drag didn't reach it or changes nothing */
function refitMark(
    recipe: PlacedRecipe,
    drag: DragReading,
    judged: JudgedShapes,
    ride: MarkRide,
): MarkRefit | null {
    const { reached, kinds } = drag;
    // Only a shape's marks: an ungroup mark or an order mark lists marchers, but has no spots
    if (isUngrouped(recipe) || !placedOf(recipe, kinds)) return null;
    const count = recipeCount(recipe);
    const hit = recipe.members.filter((m) => reached(m.marcherId, count));
    if (hit.length === 0) return null;
    const spotOf = new Map(recipe.members.map((m) => [m.marcherId, m]));
    const stands = standsNow(recipe, drag);
    const on = new Set(
        stands.listed.flatMap((m, j) => (stands.on[j] ? [m.marcherId] : [])),
    );
    // (a) Pulled out by the verdict, and on none of the mark's spots now
    const gone = new Set(
        hit
            .filter(
                (m) =>
                    !on.has(m.marcherId) && judged.pulled(recipe, m.marcherId),
            )
            .map((m) => m.marcherId),
    );
    // (b) Moved with its marchers, without the members Basic didn't move
    const delta = ridesBy(recipe, gone, drag, judged, ride);
    if (delta) {
        const refused = judged.moving.get(recipe.shapeKey)!.refused;
        for (const m of recipe.members)
            if (refused.has(m.marcherId)) gone.add(m.marcherId);
    }
    const left = [...gone];
    const kept = left.length > 0 ? withoutMembers(recipe, left) : recipe;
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
 * Rule 2(b): how far `recipe` moves with its marchers, or null when it stays. Only a mark of a
 * shape the verdict moved whole moves, and only when more of those standing in it (all of them,
 * with `ride` "all") are that shape's members who traveled with it than stayed; `gone` are the
 * members leaving it, and the members Basic didn't move count for neither.
 */
function ridesBy(
    recipe: PlacedRecipe,
    gone: ReadonlySet<number>,
    { reached, was, moved }: DragReading,
    { moving }: JudgedShapes,
    ride: MarkRide,
): XY | null {
    const shape = moving.get(recipe.shapeKey);
    if (!shape || onSpot(shape.delta, ORIGIN)) return null;
    const count = recipeCount(recipe);
    const present = recipe.members.filter((m) => {
        if (gone.has(m.marcherId) || shape.refused.has(m.marcherId))
            return false;
        const p = was(m.marcherId, count);
        return p !== undefined && onSpot(p, m);
    });
    const riders = present.filter(
        (m) =>
            shape.members.has(m.marcherId) &&
            reached(m.marcherId, count) &&
            onSpot(minus(moved.get(m.marcherId)!, m), shape.delta),
    ).length;
    const stayers = present.length - riders;
    return riders > 0 && (ride === "all" ? stayers === 0 : riders > stayers)
        ? shape.delta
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
    for (const { box, change, refused } of verdicts) {
        if (change.type === "none") continue;
        const now = shownAfter.find(
            (b) => b.recipe.shapeKey === box.recipe.shapeKey,
        );
        if (readsAs(box, change, refused, now, moved)) continue;
        saves.push({
            box,
            change,
            refused,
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
 * in it, and the members Basic didn't move (`refused`) are out of it. Pulled out: the pulled are
 * gone, and every dragged member still listed stands on a spot.
 */
function readsAs(
    box: PlacedBox,
    change: Exclude<MembershipChange, { type: "none" }>,
    refused: readonly number[],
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
            ) &&
            refused.every((id) => !listed.has(id))
        );
    return (
        change.left.every((id) => !listed.has(id)) &&
        dragged.every((m) => !listed.has(m.marcherId) || !off.has(m.marcherId))
    );
}

/** A marcher's span as `standsUntil` reads it: the resolver's `SpanInfo`, a hold or a move */
export interface StandingSpan {
    readonly start: number;
    readonly end: number;
    readonly kind: string;
}

/**
 * The last count a marcher stands still through from `beat` on, from its spans before the edit
 * (the resolver's `spanInfos`): the end of the hold (a span with no move) at `beat`, running on
 * through any hold right after it; `beat` itself when it is moving there. A judged drag reads it
 * from each marcher's landing, so a move on a higher layer between the landing and the playhead
 * ends the reach where it starts.
 */
export function standsUntil(
    spans: readonly StandingSpan[],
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
