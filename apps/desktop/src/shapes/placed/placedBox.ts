import { canLayOut, type Distribution } from "../distribute/distribution";
import {
    UNGROUPED_RECIPE_KIND,
    type ShapeRecipeMember,
    type StoredShapeRecipe,
} from "@/db-functions/shapeRecipes";
import { assignSlots, type AssignMarcher } from "../assign";
import { boxNumbersReadable, type BoxParams } from "../box/boxGeometry";
import { boxTool } from "../box/boxTool";
import { groupTool } from "../group/groupTool";
import type { AnyToolKind, ToolEnv } from "../tool/toolKind";
import { SHAPE_TOOLS } from "../tool/shapeTools";
import type { ShapeContext, XY } from "../types";
import { pivotPoint } from "../frame/frame";
import { pivotOf } from "../frame/pivot";
import { closedOf } from "../distribute/modes";
import { recipeCount } from "./recipeCount";

/**
 * Placed shapes (docs/timeline/research/shapes/07-placed-boxes.md): a shape's recipe, read back.
 * The box came first, so the names say box; a placed shape of any kind the shape tool draws works
 * the same way (#397), through its tool kind, which the recipe's kind and version name.
 *
 * A shape is shown from the count it was placed at (its mark), and at every later moment while at
 * least one of its members stands on its spot (ADR 0006 revision of 2026-11-22, §9.1). Its members
 * are the marchers listed on its spots, whether or not they stand there: a member off its spot is
 * an open spot, which the field draws as a ring with its status (`openSpotStatus`). Dragging a
 * member off its spot at the count takes it out, leaving a hole, and moving every member the same
 * way moves the shape. Everything here is pure.
 */

export type PlacedRecipe = Omit<StoredShapeRecipe, "members"> & {
    readonly members: readonly ShapeRecipeMember[];
    /**
     * The mark's own listing, when `members` lists them where they stand at a count the mark is
     * only carried onto (`boxesAt`, ADR 0006 §9.3). A save that lands on the mark itself keeps it
     * (`ontoOwnListing`).
     */
    readonly ownMembers?: readonly ShapeRecipeMember[];
};

/** A recipe's params as stored: the shape, plus how many spots it has (members + holes) */
export type StoredParams<P = unknown> = P & { readonly spots?: number };

/** A placed shape: its recipe, its tool kind and its params (`P` for a known kind) */
export interface PlacedBox<P = unknown> {
    readonly recipe: PlacedRecipe;
    /** The tool kind that draws and edits it */
    readonly kind: AnyToolKind;
    readonly params: P;
    /** Spots in the shape, holes included */
    readonly spots: number;
    /** The beat the shape was placed at: its count (`recipeCount`) */
    readonly endBeat: number;
    /**
     * Its spots with no member on them at the beat it was read at (§9.1): members listed but
     * standing elsewhere, and spots whose marcher a later shape has taken since (`taken`, shown
     * "empty"). Taken ones are no longer in `recipe.members`, which lists who is in the shape there:
     * at a count the shape is only carried onto, each on the spot it stands on (`boxesAt`).
     */
    readonly open: readonly OpenSpot[];
    /**
     * Read at a count it's only carried onto, as its shape's mark in force there (the latest of its
     * `shapeKey`): any member standing on a spot fills it (§9.3)
     */
    readonly carried?: boolean;
}

/** A spot of a placed shape with no member on it: an open ring on the field */
export interface OpenSpot extends ShapeRecipeMember {
    /** Its marcher is in a later shape now (or ungrouped since): the spot is empty */
    readonly taken: boolean;
    /**
     * The marcher's own spot in the mark, when the ring stands on another (a carried shape whose
     * members moved round, §9.3): its status is worked out there (`openSpotStatus`)
     */
    readonly own?: XY;
}

/** The members of `box` standing on their spots where it was read: all but its open spots */
export function membersHere(box: PlacedBox): ShapeRecipeMember[] {
    if (box.open.length === 0) return [...box.recipe.members];
    const away = new Set(box.open.map((o) => o.marcherId));
    return box.recipe.members.filter((m) => !away.has(m.marcherId));
}

/** Whether `placed` is a box, for what only a box has (its file count) */
export const isPlacedBox = (
    placed: PlacedBox,
): placed is PlacedBox<BoxParams> => placed.kind === boxTool;

/**
 * The kinds a recipe can be read back as: every kind the shape tool draws, presets as their kind,
 * and groups (#603), which are made from the selection rather than drawn
 */
export const PLACED_KINDS: readonly AnyToolKind[] = [
    ...SHAPE_TOOLS.flatMap((entry) => (entry.kind.preset ? [] : [entry.kind])),
    groupTool,
];

/** How close a marcher must stand to its spot to be on it, in field units */
const ON_SPOT = 0.01;

/**
 * The kind of a recipe that marks marchers **ungrouped** from its move on (`ungroupShape`): a
 * shape ungrouped on its own page becomes one, and one ungrouped on a later page it's carried onto
 * ends there with one. It draws nothing and claims its members from its move's end, so no earlier
 * shape over them is shown from there on, and a shape placed later takes them again. Older builds
 * don't know the kind and skip it.
 */
export const UNGROUPED_KIND = UNGROUPED_RECIPE_KIND;

/** Whether `recipe` marks its members ungrouped rather than describing a shape */
export const isUngrouped = (recipe: Pick<PlacedRecipe, "kind">): boolean =>
    recipe.kind === UNGROUPED_KIND;

/** Whether a marcher at `a` stands on spot `b` (within `ON_SPOT`) */
export const onSpot = (a: XY, b: XY): boolean =>
    Math.abs(a.x - b.x) <= ON_SPOT && Math.abs(a.y - b.y) <= ON_SPOT;
const same = onSpot;

/**
 * The shape a recipe describes, or null for a kind (or version) none of `kinds` draws, or a
 * spread generator this app doesn't have, such as one from a newer app
 */
export function placedOf(
    recipe: Pick<PlacedRecipe, "id" | "kind" | "kindVersion" | "params"> & {
        readonly members: readonly unknown[];
    },
    kinds: readonly AnyToolKind[] = PLACED_KINDS,
): { kind: AnyToolKind; params: unknown; spots: number } | null {
    const kind = kinds.find(
        (k) =>
            k.shape.id === recipe.kind &&
            k.shape.version === recipe.kindVersion,
    );
    if (!kind) return null;
    const stored = recipe.params as StoredParams<{ center?: XY }> | null;
    if (!stored || typeof stored !== "object") return null;
    const { spots, ...params } = stored;
    // Every shape's frame has a center, which recipes store (ADR 0006), unless the kind's frame
    // follows from its own numbers (a Line's points), which it checks
    if (kind.readable ? !kind.readable(params) : !stored.center) return null;
    // A spread from a generator this app doesn't have can't be laid out again
    if (!canLayOut(params)) return null;
    // Nor can a box whose numbers were edited into something else (B4)
    if (kind === boxTool && !boxNumbersReadable(params)) {
        console.warn(
            `Placed shape ${recipe.id} isn't shown: its file count or intervals aren't numbers`,
        );
        return null;
    }
    return {
        kind,
        params,
        spots: Math.max(spots ?? 0, recipe.members.length),
    };
}

/**
 * The placed shapes to show at `beat` (ADR 0006 revision of 2026-11-22, §9.1): each placed at or
 * before it, with at least one member on its spot. A marcher is in one shape at a time, the latest
 * placed that lists it, whether or not it stands there; one ungrouped since (`UNGROUPED_KIND`) is
 * in none. Every listed spot is kept: members on theirs, the rest as open spots (`PlacedBox.open`),
 * those a later shape took marked `taken` and left out of the members. At a count the shape is
 * only carried onto, a member standing on another member's spot fills it, and the shape read back
 * lists each member where it stands (`whoStands`, §9.3), so the first edit there keeps everyone
 * where they are.
 *
 * @param positionOf where a marcher stands at `beat`
 * @param kinds the kinds recipes are read back as: every kind the shape tool draws
 */
export function boxesAt({
    recipes,
    beat,
    positionOf,
    kinds = PLACED_KINDS,
}: {
    recipes: readonly PlacedRecipe[];
    beat: number;
    positionOf: (marcherId: number) => XY | undefined;
    kinds?: readonly AnyToolKind[];
}): PlacedBox[] {
    const candidates: (Candidate | Ungrouped)[] = [];
    for (const recipe of recipes) {
        const endBeat = recipeCount(recipe);
        if (endBeat > beat + 1e-9) continue;
        if (recipe.members.length === 0) continue;
        // Ungrouped stays ungrouped wherever its members go next, until a later shape takes them
        if (isUngrouped(recipe)) {
            candidates.push({ recipe, endBeat, ungrouped: true });
            continue;
        }
        const box = placedOf(recipe, kinds);
        if (box) candidates.push({ recipe, ...box, endBeat });
    }
    candidates.sort((a, b) => b.endBeat - a.endBeat);
    // Each shape's mark in force at `beat`: its latest at or before it. An earlier mark of the same
    // shape keeps the own-spot rule, so it never comes back as a shape of its own (§9.3)
    const inForce = new Map<number, number>();
    for (const c of candidates)
        if (!inForce.has(c.recipe.shapeKey))
            inForce.set(c.recipe.shapeKey, c.endBeat);
    const claimed = new Set<number>();
    const out: PlacedBox[] = [];
    for (const box of candidates) {
        // The latest shape or mark listing a marcher has it, standing on its spot or not
        if ("ungrouped" in box) {
            for (const m of box.recipe.members) claimed.add(m.marcherId);
            continue;
        }
        // Each listed spot in order: a member's index in `members`, or a spot a later shape took
        const listing: (number | OpenSpot)[] = [];
        const members: ShapeRecipeMember[] = [];
        for (const m of box.recipe.members) {
            if (claimed.has(m.marcherId)) {
                listing.push({ ...m, taken: true });
                continue;
            }
            listing.push(members.length);
            members.push(m);
        }
        for (const m of members) claimed.add(m.marcherId);
        const carried =
            box.endBeat < beat - 1e-9 &&
            box.endBeat >= inForce.get(box.recipe.shapeKey)! - 1e-9;
        const spots = whoStands(members, positionOf, carried);
        if (spots.here === 0) continue;
        // A ring's member's own spot, when re-listing put the ring elsewhere
        const ownOf = spots.relisted
            ? new Map(members.map((m) => [m.marcherId, m]))
            : null;
        const open: OpenSpot[] = listing
            .map((entry) =>
                typeof entry === "number"
                    ? spots.on[entry]!
                        ? null
                        : openOn(spots.listed[entry]!, ownOf)
                    : entry,
            )
            .filter((o): o is OpenSpot => o !== null);
        out.push({
            ...box,
            recipe: spots.relisted
                ? {
                      ...box.recipe,
                      members: spots.relisted,
                      // Those a later shape took aren't in it here, nor in its listing as edited
                      ownMembers: members,
                  }
                : members.length === box.recipe.members.length
                  ? box.recipe
                  : { ...box.recipe, members },
            open,
            ...(carried && { carried }),
        });
    }
    return out;
}

/** The open ring on `spot`, for whoever is listed on it; its status from that marcher's own spot */
function openOn(
    spot: ShapeRecipeMember,
    ownOf: ReadonlyMap<number, ShapeRecipeMember> | null,
): OpenSpot {
    const mine = ownOf?.get(spot.marcherId);
    return mine && mine.slot !== spot.slot
        ? { ...spot, taken: false, own: { x: mine.x, y: mine.y } }
        : { ...spot, taken: false };
}

/** A cell of `ON_SPOT`-wide buckets holding `p`, for finding spots near a point without a scan */
const cellOf = (p: XY): [number, number] => [
    Math.floor(p.x / (2 * ON_SPOT)),
    Math.floor(p.y / (2 * ON_SPOT)),
];

/** Indices of `spots` (those in `among`) by bucket cell */
function spotCells(
    spots: readonly XY[],
    among: readonly number[],
): Map<string, number[]> {
    const cells = new Map<string, number[]>();
    for (const j of among) {
        const [cx, cy] = cellOf(spots[j]!);
        const key = `${cx},${cy}`;
        const list = cells.get(key);
        if (list) list.push(j);
        else cells.set(key, [j]);
    }
    return cells;
}

/** The lowest index in `cells` near `p` (within `ON_SPOT`) for which `free` holds, if any */
function nearestFree(
    cells: ReadonlyMap<string, readonly number[]>,
    spots: readonly XY[],
    p: XY,
    free: (j: number) => boolean,
): number | undefined {
    const [cx, cy] = cellOf(p);
    let best: number | undefined;
    for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++)
            for (const j of cells.get(`${cx + dx},${cy + dy}`) ?? [])
                if (
                    (best === undefined || j < best) &&
                    free(j) &&
                    same(p, spots[j]!)
                )
                    best = j;
    return best;
}

/**
 * `members` (an edit's targets for a carried shape's members) as the mark it saves onto lists them:
 * each on its slot in the mark's own listing (`PlacedRecipe.ownMembers`), where `members` puts that
 * slot. A save that falls back onto the earlier mark (a Held shape, #485) changes only its shape,
 * never who stands where in it. `members` as given when there's no own listing or it can't be kept
 * (another set of members, a new lattice).
 */
export function ontoOwnListing<M extends ShapeRecipeMember>(
    members: readonly M[],
    own: readonly ShapeRecipeMember[] | undefined,
): readonly ShapeRecipeMember[] {
    if (!own || own.length !== members.length) return members;
    const bySlot = new Map(members.map((m) => [m.slot, m]));
    const ownOf = new Map(own.map((m) => [m.marcherId, m]));
    const out: ShapeRecipeMember[] = [];
    for (const m of members) {
        const mine = ownOf.get(m.marcherId);
        const there = mine && bySlot.get(mine.slot);
        if (!mine || !there) return members;
        out.push({
            marcherId: m.marcherId,
            slot: mine.slot,
            x: there.x,
            y: there.y,
        });
    }
    return out;
}

/**
 * A split's pieces (`pieces`, each its members) of a shape listed as `listed` at a count it's
 * carried onto, as the mark it saves onto lists them: each member on the piece and spot its own
 * spot (`own`, `PlacedRecipe.ownMembers`) went to, which is where the member `listed` on that spot
 * went. A split that falls back onto the earlier mark (a Held shape, #485) cuts it where it was
 * cut, but never changes who stands where in it. `pieces` as given when there's no own listing or
 * it can't be kept (another set of members).
 */
export function piecesOntoOwnListing(
    pieces: readonly (readonly ShapeRecipeMember[])[],
    listed: readonly ShapeRecipeMember[] | undefined,
    own: readonly ShapeRecipeMember[] | undefined,
): readonly (readonly ShapeRecipeMember[])[] {
    if (!own || !listed) return pieces;
    const listedSlot = new Map(listed.map((m) => [m.marcherId, m.slot]));
    // Where each of the shape's spots went: a piece, and its spot there
    const went = new Map<number, { piece: number; spot: ShapeRecipeMember }>();
    for (const [piece, members] of pieces.entries())
        for (const spot of members) {
            const slot = listedSlot.get(spot.marcherId);
            if (slot === undefined || went.has(slot)) return pieces;
            went.set(slot, { piece, spot });
        }
    if (went.size !== own.length) return pieces;
    const out = pieces.map((): ShapeRecipeMember[] => []);
    for (const m of own) {
        const there = went.get(m.slot);
        if (!there) return pieces;
        const { slot, x, y } = there.spot;
        out[there.piece]!.push({ marcherId: m.marcherId, slot, x, y });
    }
    return out;
}

/**
 * Who fills a shape's listed spots (`spots`, its members not taken by a later shape) at a moment.
 *
 * At the shape's own count a spot is filled only by the member listed on it. At a count the shape
 * is only carried onto (`carried`), a spot is filled by **any** member standing on it (ADR 0006
 * §9.3): members who swapped spots by hand since, or slid round the shape, still fill it, so the
 * shape stays whole. Each such member is then listed on the spot it stands on, and the members
 * standing on none are listed on the spots left open, their own first, so a ring names who is
 * missing. When every member stands on its own spot or on none, nothing is re-listed and `listed`
 * is `spots` itself.
 *
 * @param reserved members whose spots only they fill, even while they are away from them
 * @returns `listed`: by spot (in `spots` order), the member listed on it; `on`: by spot, whether
 *   it's filled; `here`: how many are filled; `relisted`: each member on its spot in `listed`, in
 *   `spots` order, or null when nobody was re-listed
 */
export function whoStands(
    spots: readonly ShapeRecipeMember[],
    positionOf: (marcherId: number) => XY | undefined,
    carried: boolean,
    reserved?: ReadonlySet<number>,
): {
    listed: readonly ShapeRecipeMember[];
    on: readonly boolean[];
    here: number;
    relisted: readonly ShapeRecipeMember[] | null;
} {
    const at = spots.map((m) => positionOf(m.marcherId));
    const on = spots.map((m, i) => at[i] !== undefined && same(at[i]!, m));
    // Who stands on each spot, by index in `spots`; -1 when no one does
    const by = on.map((filled, i) => (filled ? i : -1));
    let moved = false;
    if (carried) {
        // A member off its own spot can only stand on another such member's spot: one whose
        // member stands on it is filled already
        const off = by.flatMap((who, i) => (who === -1 ? [i] : []));
        const open = reserved
            ? off.filter((i) => !reserved.has(spots[i]!.marcherId))
            : off;
        const cells = open.length > 0 ? spotCells(spots, open) : null;
        for (const i of off) {
            const p = at[i];
            if (p === undefined || !cells) continue;
            const spot = nearestFree(cells, spots, p, (j) => by[j] === -1);
            if (spot === undefined) continue;
            by[spot] = i;
            moved = true;
        }
    }
    const here = by.filter((who) => who !== -1).length;
    if (!moved) return { listed: spots, on, here, relisted: null };
    // The members on no spot, listed on the open ones: their own first, then in order
    const stands = new Set(by.filter((who) => who !== -1));
    const awayOn = by.map((who, j) => (who === -1 && !stands.has(j) ? j : -1));
    const placed = new Set(awayOn.filter((who) => who !== -1));
    const rest = spots
        .map((_, i) => i)
        .filter((i) => !stands.has(i) && !placed.has(i));
    for (let j = 0; j < by.length; j++)
        if (by[j] === -1 && awayOn[j] === -1) awayOn[j] = rest.shift()!;
    const listed = spots.map((spot, j) => {
        const who = spots[by[j] !== -1 ? by[j]! : awayOn[j]!]!;
        return who === spot ? spot : { ...spot, marcherId: who.marcherId };
    });
    const spotOf = new Map(listed.map((m) => [m.marcherId, m]));
    return {
        listed,
        on: by.map((who) => who !== -1),
        here,
        relisted: spots.map((m) => spotOf.get(m.marcherId)!),
    };
}

/** A shape `boxesAt` weighs, before its open spots are known */
type Candidate = Omit<PlacedBox, "open">;

/** An ungrouped mark among the shapes `boxesAt` weighs: it claims its members and shows nothing */
interface Ungrouped {
    readonly recipe: PlacedRecipe;
    readonly endBeat: number;
    readonly ungrouped: true;
}

export type MembershipChange =
    | { readonly type: "none" }
    /** Every member moved the same way: the box moves with them */
    | { readonly type: "move"; readonly delta: XY }
    /**
     * These members moved off their spots and leave the box. `relisted`, when the others moved
     * onto each other's spots at a count the box is carried onto: every member on the spot it
     * stands on after the edit, those leaving included (`withoutMembers` takes them out)
     */
    | {
          readonly type: "leave";
          readonly left: readonly number[];
          readonly relisted?: readonly ShapeRecipeMember[];
      };

/**
 * What moving marchers to `moved` does to `box`. At a count `box` is only `carried` onto, a member
 * moved onto another member's spot fills it (`boxesAt`, ADR 0006 §9.3), so members swapped by hand
 * stay in the shape: only those left on no spot leave. `reserved` (with `carried`): members whose
 * spots nobody else may fill, as at a shape's own count, where only members moved together trade.
 *
 * The shape moves when every member standing in it moved the same way; a member who is away is
 * judged by none of that, dragged along or not, and stays listed for its spot.
 */
export function membershipAfter(
    box: PlacedBox,
    moved: ReadonlyMap<number, XY>,
    carried = false,
    reserved?: ReadonlySet<number>,
): MembershipChange {
    const off = box.recipe.members.filter((m) => {
        const to = moved.get(m.marcherId);
        return to !== undefined && !same(to, m);
    });
    if (off.length === 0) return { type: "none" };
    // Every member on its spot moved, the same way: the shape moves, its open spots with it
    const here = membersHere(box);
    const offIds = new Set(off.map((m) => m.marcherId));
    if (here.length > 0 && here.every((m) => offIds.has(m.marcherId))) {
        const first = here[0]!;
        const to = moved.get(first.marcherId)!;
        const delta = { x: to.x - first.x, y: to.y - first.y };
        const together = here.every((m) => {
            const p = moved.get(m.marcherId)!;
            return same({ x: p.x - m.x, y: p.y - m.y }, delta);
        });
        if (together) return { type: "move", delta };
    }
    if (carried) {
        // Where everyone stands after it: the moved where they go, the rest where they were
        const hereAt = new Map(here.map((m) => [m.marcherId, m]));
        const after = whoStands(
            box.recipe.members,
            (id) => moved.get(id) ?? hereAt.get(id),
            true,
            reserved,
        );
        const stands = new Set(
            after.listed.flatMap((m, j) => (after.on[j] ? [m.marcherId] : [])),
        );
        const left = off.filter((m) => !stands.has(m.marcherId));
        if (left.length === 0) return { type: "none" };
        return {
            type: "leave",
            left: left.map((m) => m.marcherId),
            ...(after.relisted && { relisted: after.relisted }),
        };
    }
    return { type: "leave", left: off.map((m) => m.marcherId) };
}

/** What a shape's recipe saves */
export interface BoxRecipe<P = unknown> {
    readonly params: StoredParams<P>;
    readonly spots: number;
    readonly members: readonly ShapeRecipeMember[];
}

/** `box` moved by `delta`, members and all: its frame's center moves, through its kind */
export function movedBox(box: PlacedBox, delta: XY): BoxRecipe {
    const frame = box.kind.frameOf(box.params, box.spots);
    const moved = box.kind.withFrame(box.params, box.spots, {
        ...frame,
        center: { x: frame.center.x + delta.x, y: frame.center.y + delta.y },
    }) as object;
    return {
        params: { ...moved, spots: box.spots },
        spots: box.spots,
        members: box.recipe.members.map((m) => ({
            ...m,
            x: m.x + delta.x,
            y: m.y + delta.y,
        })),
    };
}

/** The recipe without the marchers in `left`: their spots stay, as holes */
export function withoutMembers(
    recipe: PlacedRecipe,
    left: readonly number[],
): PlacedRecipe {
    const gone = new Set(left);
    const spots =
        (recipe.params as StoredParams | null)?.spots ?? recipe.members.length;
    return {
        ...recipe,
        params: { ...(recipe.params as object), spots },
        members: recipe.members.filter((m) => !gone.has(m.marcherId)),
    };
}

/** `params`' spots for `marchers` in a shape of `kind`, who goes where by Nearest */
function placeOn<P>(
    kind: AnyToolKind,
    params: P,
    marchers: readonly AssignMarcher[],
    ctx: ShapeContext,
): BoxRecipe<P> {
    const n = marchers.length;
    const slots = kind.shape.generate(params, n, ctx);
    const assignment = assignSlots({
        kind: kind.shape,
        params,
        slots,
        marchers,
        mode: "nearest",
        ctx,
    });
    return {
        params: { ...params, spots: n },
        spots: n,
        members: marchers.map((m, i) => {
            const slot = assignment[i]!;
            return {
                marcherId: m.id,
                slot,
                x: slots[slot]!.x,
                y: slots[slot]!.y,
            };
        }),
    };
}

/**
 * Whether `box` can **Close up**: a closed kind with holes, some members left (spec #385, ADR 0006
 * 2026-10-14 revision). An open kind (a line, an arc) keeps its holes.
 */
export const canCloseUp = (box: PlacedBox): boolean =>
    closedOf(box.kind, box.params, box.spots) !== undefined &&
    box.recipe.members.length > 0 &&
    box.recipe.members.length < box.spots;

/**
 * The params `box` closes up to for `n` members (fewer than its spots), in its mode and settings
 * (spec #385, "Close up"): Files takes its layout's version for the new count, or Short back
 * standing in (which the chip notes); Outline spreads round again; a spread keeps the count it was
 * laid out for, so it relaxes into the gap rather than reshuffles. The pivot stays where it was
 * with every spot filled. Null for an open kind or no holes.
 */
export function closedUpParams(
    box: PlacedBox,
    n: number,
    env: ToolEnv,
): unknown {
    const { kind, params, spots } = box;
    const closed = closedOf(kind, params, spots);
    if (!closed || n <= 0 || n >= spots) return null;
    const d = closed.distribution(params, spots);
    const kept: Distribution =
        d.mode === "spread" ? { ...d, count: d.count ?? spots } : d;
    const next = closed.withDistribution(params, n, kept, env);
    // Grown from the pivot as it stood with all its spots, whatever the kind does with a count
    const key = env.pivot ?? pivotOf(params);
    const was = pivotPoint(kind.frameOf(params, spots), key);
    const frame = kind.frameOf(next, n);
    const now = pivotPoint(frame, key);
    const moved = kind.withFrame(next, n, {
        ...frame,
        center: {
            x: frame.center.x + was.x - now.x,
            y: frame.center.y + was.y - now.y,
        },
    });
    return kind.settle ? kind.settle(moved, n, env) : moved;
}

/**
 * **Close up**: `marchers` (the shape's members after some left) laid out again in the shape as
 * {@link closedUpParams} has it, by least travel. Null when the shape can't close up.
 */
export function closeUp(
    box: PlacedBox,
    marchers: readonly AssignMarcher[],
    env: ToolEnv,
    ctx: ShapeContext,
): BoxRecipe | null {
    const params = closedUpParams(box, marchers.length, env);
    return params === null ? null : placeOn(box.kind, params, marchers, ctx);
}
