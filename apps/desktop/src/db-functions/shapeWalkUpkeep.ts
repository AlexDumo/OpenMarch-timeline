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
 * A link whose walk can't be worked out any more ends: the link row goes and the route stays as it
 * is, so playback doesn't change (D4). The shape's mark gone, ungrouped or no loop any more, the
 * member not in it or taken by another shape, a path drawn or written over it, the part before it
 * unlinked. Nothing is shown; the upkeep returns `linksEnded`. Moving end spots with the start shape, members joining
 * and leaving, and the label are the link's next step (P6).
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
    createResolver,
    exactEnd,
    retimeExactPath,
    splitExactPath,
    TICKS_PER_BEAT,
    type ExactPath,
    type Resolver,
} from "@openmarch/core";
import * as schema from "@om-electron/database/migrations/schema";
import { readTimelineTables } from "@/timeline/timelineRows";
import { isUngrouped, placedOf } from "@/shapes/placed/placedBox";
import type { KindLoop } from "@/shapes/geometry/loop";
import {
    isWalkCount,
    loopSpot,
    loopSpots,
    loopWalkPath,
    walkEndSlot,
} from "@/shapes/geometry/loopWalk";
import type { DbConnection, DbTransaction } from "./types";
import {
    ORDER_MARK_KINDS,
    readShapeMarks,
    sameBeat,
    type StoredShapeRecipe,
} from "./shapeRecipes";
import { writeExactPathInTransaction } from "./timelineRouteGeometry";
import { sweepOrphanRoutesInTransaction } from "./timelineLanes";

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
    const { v, shapeKey, role, spots, part } = parsed as Record<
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

export const linkData = (
    shapeKey: number,
    spots: number,
    part?: WalkPart,
): string =>
    JSON.stringify({
        v: 1,
        shapeKey,
        role: SHAPE_WALK_ROLE,
        spots,
        ...(part ? { part } : {}),
    } satisfies ShapeWalkLink);

/**
 * How close a marcher must stand to a spot to be on it, in field units: a placed shape's rule
 * (`placedBox.ts`), so a walk starts from the spot the field shows the member on
 */
export const ON_SPOT = 0.01;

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
    /** The shape there has no loop (a filled form, an open line) or no such walk */
    | "noLoop"
    /** A later part of a walk cut in two whose part before isn't linked any more */
    | "partBeforeGone";

/** A link that ended, for tests (nothing is shown, D4) */
export interface WalkLinkEnded {
    readonly routeId: number;
    readonly shapeKey: number;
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
      }
    | { readonly ended: WalkEndReason };

/** The mark of a shape in force at `beat`: its latest at or before it */
export const markInForce = (
    marks: readonly StoredShapeRecipe[],
    beat: number,
): StoredShapeRecipe | undefined =>
    [...marks].reverse().find((m) => m.beat <= beat + 1e-9);

/** The kind's loop for `mark`, or null when it has none (or isn't a kind this app reads) */
export function loopOf(mark: StoredShapeRecipe): KindLoop | null {
    const box = placedOf(mark);
    return box?.kind.loop?.(box.params, box.spots) ?? null;
}

/**
 * The slot member `marcherId` starts a walk from at `start`, in `mark` with loop `loop`: its
 * listed slot at the mark's own count; on a count the shape only carries, the spot it stands on
 * there (a carried shape's members may stand on each other's spots after a walk), else its listed
 * slot. Null when it isn't listed.
 */
export function startSlot(
    mark: StoredShapeRecipe,
    loop: KindLoop,
    marcherId: number,
    start: number,
    positionAt: PositionAt,
): number | null {
    const listed = mark.members.find((m) => m.marcherId === marcherId);
    if (!listed) return null;
    if (sameBeat(mark.beat, start)) return listed.slot;
    const [x, y] = positionAt(marcherId, start);
    for (let slot = 0; slot < loopSpots(loop); slot++) {
        const at = loopSpot(loop, slot);
        if (
            at &&
            Math.abs(at.x - x) <= ON_SPOT &&
            Math.abs(at.y - y) <= ON_SPOT
        )
            return slot;
    }
    return listed.slot;
}

/**
 * The walk a link says (see the module comment), from the rows alone. `claimed(m, after, upTo)`
 * says whether another shape lists marcher `m` at a count in `(after, upTo]`.
 */
export function deriveWalk(
    site: Pick<WalkSite, "link" | "lane" | "marcherId">,
    marks: MarksByShape,
    claimed: (marcherId: number, after: number, upTo: number) => boolean,
    positionAt: PositionAt,
    walkStart: number | null = site.lane?.start ?? null,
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
    const loop = loopOf(mark);
    if (!loop || !isWalkCount(loopSpots(loop), link.spots))
        return { ended: "noLoop" };
    const slot = startSlot(mark, loop, marcherId, walkStart, positionAt);
    if (slot === null) return { ended: "notMember" };
    const ticks = Math.round((lane.end - lane.start) * TICKS_PER_BEAT);
    const whole = loopWalkPath(loop, slot, link.spots, link.part?.of ?? ticks);
    const path = whole && (link.part ? partOf(whole, link.part, ticks) : whole);
    if (!path) return { ended: "noLoop" };
    const endSlot = walkEndSlot(loopSpots(loop), slot, link.spots);
    const end = loopSpot(loop, endSlot)!;
    return { path, endSlot, endAt: [end.x, end.y] };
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
 * lane as a drawn path (`basicRows.ts`): a Basic edit of its row ends the walk
 * (`dropWalkLanesInTransaction`), as a turning shape's rider lane is the shape's (#355).
 */
export const isWalkRouteSql = (routeId: SQL): SQL =>
    sql`EXISTS (SELECT 1 FROM timeline_route_sources ws WHERE ws.route_id = ${routeId} AND ws.kind = 'recipe' AND json_extract(ws.data, '$.role') = ${SHAPE_WALK_ROLE})`;

/**
 * **A Basic edit of a walker's row ends its walk** (#1208): the own lanes of `slots` that walk
 * round a shape go, with their routes and links, so the rows walk straight to wherever the edit
 * puts them. Walking round the shape again lays a new walk after it. Other lanes are left alone.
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

/**
 * Works out the walks of `sites` (`deriveWalk`), reading what they need once: their shapes' marks,
 * who another shape took, and, only for a walk starting on a count its shape only carries, where
 * the members stand (one resolver for them all).
 */
export async function deriveSites(
    db: DbConnection | DbTransaction,
    sites: readonly Pick<WalkSite, "link" | "lane" | "marcherId">[],
    everyone: readonly Pick<WalkSite, "link" | "lane" | "marcherId">[] = sites,
): Promise<Derived[]> {
    if (sites.length === 0) return [];
    const marks = await marksOf(
        db,
        sites.map((s) => s.link.shapeKey),
    );
    // Where each walk starts: a later part of a cut walk, at its first part's start
    const starts = sites.map((site) => walkStartOfSite(site, everyone));
    // Who another shape took, asked ahead (deriveWalk is synchronous)
    const takenKeys = new Set<string>();
    const ask = claimedBy(db);
    for (const [i, site] of sites.entries()) {
        const start = starts[i];
        if (!site.lane || site.marcherId === null || start == null) continue;
        const mark = markInForce(marks.get(site.link.shapeKey) ?? [], start);
        if (!mark || sameBeat(mark.beat, site.lane.start)) continue;
        if (
            await ask(site.link.shapeKey)(
                site.marcherId,
                mark.beat,
                site.lane.start,
            )
        )
            takenKeys.add(`${site.marcherId}:${mark.beat}:${site.lane.start}`);
    }
    let resolver: Resolver | undefined;
    const positions = new Map<string, [number, number]>();
    const needed: { marcherId: number; beat: number }[] = [];
    for (const [i, site] of sites.entries()) {
        const start = starts[i];
        if (!site.lane || site.marcherId === null || start == null) continue;
        const mark = markInForce(marks.get(site.link.shapeKey) ?? [], start);
        if (mark && !sameBeat(mark.beat, start))
            needed.push({ marcherId: site.marcherId, beat: start });
    }
    if (needed.length > 0) {
        resolver = createResolver((await readTimelineTables(db)).snapshot);
        for (const { marcherId, beat } of needed)
            positions.set(
                `${marcherId}:${beat}`,
                resolver.positionAt(marcherId, beat) as [number, number],
            );
    }
    const positionAt: PositionAt = (marcherId, beat) =>
        positions.get(`${marcherId}:${beat}`) ??
        (resolver!.positionAt(marcherId, beat) as [number, number]);
    const derived = sites.map((site, i) =>
        deriveWalk(
            site,
            marks,
            (m, after, upTo) => takenKeys.has(`${m}:${after}:${upTo}`),
            positionAt,
            starts[i] ?? null,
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
            data: linkData(link.shapeKey, link.spots, { ...part, to: at }),
        });
        await tx
            .update(S)
            .set({
                data: linkData(link.shapeKey, link.spots, {
                    ...part,
                    from: at,
                }),
            })
            .where(eq(S.id, row.id));
    }
}

/** The stored exact paths of `routeIds`, as stored */
async function storedPaths(
    db: DbConnection | DbTransaction,
    routeIds: readonly number[],
): Promise<Map<number, string | null>> {
    const R = schema.timeline_routes;
    const out = new Map<number, string | null>();
    if (routeIds.length === 0) return out;
    const rows = await db
        .select({ id: R.id, exact: R.exact_path })
        .from(R)
        .where(inArray(R.id, [...new Set(routeIds)]))
        .all();
    for (const row of rows) out.set(row.id, row.exact);
    return out;
}

/** Whether the path stored as `raw` is `path` */
const samePath = (raw: string | null | undefined, path: ExactPath): boolean => {
    if (raw == null) return false;
    const written = JSON.stringify(path);
    return raw === written || JSON.stringify(JSON.parse(raw)) === written;
};

// ---------------------------------------------------------------------------
// The invariant: walks are true
// ---------------------------------------------------------------------------

/** A link whose stored path isn't the walk it says, or doesn't play as one */
export interface UntrueWalk {
    readonly routeId: number;
    readonly marcherId: number | null;
    /**
     * What's wrong: the walk it says can't be worked out, the stored path isn't it, or (with the
     * playback check) the path doesn't start where its walker stands at its start (`offStart`) or
     * doesn't end on its end spot (`offEnd`), so playback bends its ends onto them (EP-F)
     */
    readonly problem: WalkEndReason | "stale" | "offStart" | "offEnd";
}

/** How far a walk's path may be off its walker's spots and still play as stored */
const ON_ITS_SPOTS = 1e-6;

/**
 * **Walks are true** (D3): every walk link's stored path is the walk it says, worked out again
 * from the rows. Empty when they all are; the history fuzzer checks it after every edit, undo and
 * redo.
 *
 * With `playback`, each stored path is checked against how it plays too: it starts where its
 * walker stands at its move's start (the resolver's) and ends on its row's end spot. Only checked
 * on request: a member dragged off its spot, or a walk's end spot moved by an Expert edit, plays
 * a bent walk until the link's next step (P6) decides what follows the shape.
 */
export async function walksAreTrue(
    db: DbConnection | DbTransaction,
    { playback = false }: { playback?: boolean } = {},
): Promise<UntrueWalk[]> {
    const sites = await readWalkSites(db);
    const derived = await deriveSites(db, sites);
    const stored = await storedPaths(
        db,
        sites.map((s) => s.routeId),
    );
    const out: UntrueWalk[] = [];
    const played: { site: WalkSite; path: ExactPath }[] = [];
    sites.forEach((site, i) => {
        const d = derived[i]!;
        if ("ended" in d)
            out.push({
                routeId: site.routeId,
                marcherId: site.marcherId,
                problem: d.ended,
            });
        else if (!samePath(stored.get(site.routeId), d.path))
            out.push({
                routeId: site.routeId,
                marcherId: site.marcherId,
                problem: "stale",
            });
        else played.push({ site, path: d.path });
    });
    if (playback && played.length > 0)
        out.push(...(await offTheirSpots(db, played)));
    return out;
}

/** The walks of `played` whose paths don't start where their walkers stand, or end off their end spots */
async function offTheirSpots(
    db: DbConnection | DbTransaction,
    played: readonly { site: WalkSite; path: ExactPath }[],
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
        Math.hypot(a[0]! - x, a[1]! - y) > ON_ITS_SPOTS;
    const out: UntrueWalk[] = [];
    for (const { site, path } of played) {
        const lane = site.lane!;
        const [x, y] = resolver.positionAt(site.marcherId!, lane.start);
        const end = endOf.get(`${lane.transitionId}:${lane.slot}`);
        const problem = off(path.from, x, y)
            ? "offStart"
            : !end || off(exactEnd(path), end.x, end.y)
              ? "offEnd"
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
    /** The links that ended (D4); nothing is shown */
    readonly linksEnded: readonly WalkLinkEnded[];
}

const NOTHING_KEPT: WalkUpkeep = { rewritten: [], linksEnded: [] };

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
 * The shapes whose marks the edit in undo group `group` wrote (`timeline_shape_recipes` or who
 * they list), or `"all"` when it can't say which. Until the turning shapes' tx-scoped set lands
 * (P4's `shapeMarksEditedIn(tx)` in `shapeMarksEdited.ts`, which this becomes), it reads the
 * edit's undo statements: any mark written counts as every shape's, coarser but never missing a
 * writer.
 */
async function shapesEditedIn(
    tx: DbTransaction,
    group: number,
): Promise<ReadonlySet<number> | "all"> {
    const rows = (await tx.all(
        sql`SELECT 1 AS hit FROM history_undo WHERE history_group = ${group} AND (
            "sql" LIKE 'UPDATE "timeline_shape_recipe%' OR
            "sql" LIKE 'INSERT INTO "timeline_shape_recipe%' OR
            "sql" LIKE 'DELETE FROM "timeline_shape_recipe%') LIMIT 1`,
    )) as unknown[];
    return rows.length > 0 ? "all" : new Set();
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

/**
 * **Keeps every walk round a shape true after an edit** (D3, see the module comment): for each
 * link whose shape's marks the edit wrote, or whose member, lane, route or move it changed, the
 * walk is worked out again and its path written when it differs; a link whose walk can't be worked
 * out ends (D4), its route kept as it is. `transactionWithHistory` runs it after the shape recipe
 * upkeep, so what it writes is in the edit's undo step; never in undo or redo replay. A show with
 * no walks pays one read.
 *
 * @param group the edit's undo group, to read which shapes' marks it wrote
 */
export async function keepLinkedWalksTrueInTransaction(
    tx: DbTransaction,
    group: number,
): Promise<WalkUpkeep> {
    if (!(await hasShapeWalks(tx))) return NOTHING_KEPT;
    const sites = await readWalkSites(tx);
    const shapes = await shapesEditedIn(tx, group);
    const affected =
        shapes === "all"
            ? sites
            : await (async () => {
                  const changed = await readWalkChanges(tx);
                  const listed = await membersOf(tx, shapes);
                  return sites.filter(
                      (s) =>
                          shapes.has(s.link.shapeKey) ||
                          changed.routes.has(s.routeId) ||
                          (s.lane !== null &&
                              changed.transitions.has(s.lane.transitionId)) ||
                          (s.marcherId !== null &&
                              (changed.marchers.has(s.marcherId) ||
                                  listed.has(s.marcherId))),
                  );
              })();
    // A walk cut in two is worked out whole: every part of one with a part affected, and a part
    // whose part before the edit unlinked (a path drawn over it) ends
    const broken = sites.filter(
        (s) =>
            (s.link.part?.from ?? 0) > 0 && walkStartOfSite(s, sites) === null,
    );
    const whole = sites.filter(
        (s) =>
            affected.includes(s) ||
            broken.includes(s) ||
            affected.some((a) => sameCutWalk(a, s)),
    );
    if (whole.length === 0) return NOTHING_KEPT;
    const derived = await deriveSites(tx, whole, sites);
    const stored = await storedPaths(
        tx,
        whole.map((s) => s.routeId),
    );
    const rewritten: number[] = [];
    const linksEnded: WalkLinkEnded[] = [];
    const S = schema.timeline_route_sources;
    for (let i = 0; i < whole.length; i++) {
        const site = whole[i]!;
        const d = derived[i]!;
        if ("ended" in d) {
            await tx.delete(S).where(eq(S.id, site.linkId));
            linksEnded.push({
                routeId: site.routeId,
                shapeKey: site.link.shapeKey,
                marcherId: site.marcherId,
                reason: d.ended,
            });
            continue;
        }
        if (samePath(stored.get(site.routeId), d.path)) continue;
        await writeExactPathInTransaction(tx, site.routeId, d.path);
        rewritten.push(site.routeId);
    }
    return { rewritten, linksEnded };
}
