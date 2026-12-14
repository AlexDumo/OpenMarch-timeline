/**
 * **Onto a shape** (bean council P10, #1208 K16 and K22), the data. Ripple in onto a placed shape
 * (`timelineTrailRipple.ts`) writes a follow-the-leader trail whose members end along the way
 * (R-13″, `path_params.ends = "along"`): its route holds the connector the designer drew, then the
 * shape's **own line** from the spot the line enters on to the leader's spot (`formWay`: a circle's
 * true arcs, a box's corners, a curve's bends), so each member walks the shape's line to its spot,
 * never a chord. Playback reads only the trail and the end spots, never the shape (ADR 0012 §8).
 *
 * The trail's route is linked to the shape's mark where the move ends, as a walk round a shape is
 * (`shapeWalkUpkeep.ts`): a `timeline_route_sources` row of kind `recipe` with
 * `data = {v: 1, shapeKey, role: "onto", onto}`. `onto` says which part of the route is the shape's
 * and how it's walked: the slot entered on (`from`), the leader's (`to`), which way round (`way`),
 * how many of the route's points are the connector drawn before it (`drawn`), and the form it was
 * written onto (`kind`, `n` spots, `closed`). Its role is its own, so nothing that reads walks or a
 * turn's riders (roles `walk`, `blend`) ever takes it for one.
 *
 * **The trail follows the shape** (K22): after every edit (never in undo or redo replay),
 * `keepOntoTrailsTrueInTransaction` works each link's shape part out again from the mark as it
 * stands (`deriveOnto`): when an edit made the shape bigger, turned or moved it, the route's shape
 * part is written again from it, in the edit's undo step, the connector kept as drawn. The members'
 * end spots are the shape upkeep's, as they are without a link, so the line lands on the changed
 * shape. How a link ends (D4; nothing is shown, the walk upkeep's report lists it):
 *
 * - **Another form** where the move ends (another kind, more or fewer spots, a loop made open or
 *   the other way round; the bean's `anotherForm`, P8), or the line **dealt out of trail order** on
 *   it (two members swapped, Who goes where: walking the way from the entrance, someone on the
 *   shape comes before the one ahead of them in the line, or past the leader's spot): the trail
 *   goes (Remove trail), so each member walks straight to its end spot, as a walker does when its
 *   end mark is another form. Members off the shape there (dragged off) are left out of that, so
 *   the rest stay linked. A
 *   walk carried onto its end mark needs the same layout too (P8 blends one mark into the other);
 *   a line onto a shape is worked out from the end mark alone, so a box made bigger, or any shape
 *   turned, flipped or moved, keeps its trail.
 * - The shape's mark there deleted or ungrouped, the move's end moved off it, the trail removed, or
 *   the shape's part of the route drawn over by hand: the link row goes, and the trail plays on as
 *   it is. A connector edited by hand keeps the link (its points before the shape's part).
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type { RouteGeometry } from "@openmarch/core";
import * as schema from "@om-electron/database/migrations/schema";
import { isUngrouped, placedOf } from "@/shapes/placed/placedBox";
import type { KindLoop } from "@/shapes/geometry/loop";
import { loopSpot } from "@/shapes/geometry/loopWalk";
import {
    formSpots,
    formWay,
    placeOnWay,
    type FormPoint,
} from "@/shapes/geometry/formWay";
import type { DbConnection, DbTransaction } from "./types";
import { sameBeat, type StoredShapeRecipe } from "./shapeRecipes";
import { shapeMarksEditedIn } from "./shapeMarksEdited";
import {
    marksOf,
    onSpot,
    type EndedWalkLink,
    type MarksByShape,
    type WalkEndReason,
} from "./shapeWalkUpkeep";
import { pointsToStore } from "./timelineGroupRoutes";
import { removeTrailInTransaction } from "./timelineTrails";
import { TimelineWriteError } from "./timelineErrors";
import { writeRouteGeometryInTransaction } from "./timelineRouteGeometry";
import type { RoutePointInput } from "./timelineRoutes";

/**
 * The `role` of a line rippled onto a shape's link: its own, never a walk's (`walk`) or a turn's
 * rider's (`blend`), so their readers never take it for theirs
 */
export const SHAPE_ONTO_ROLE = "onto";

/** What an onto link says (`ShapeOntoLink.onto`) */
export interface OntoPart {
    /** The shape's slot the line enters on (the tail's spot) and the leader's */
    readonly from: number;
    readonly to: number;
    /** Round the shape in its slot order (1) or against it (−1) */
    readonly way: 1 | -1;
    /** How many of the route's points are the connector drawn before the shape's part */
    readonly drawn: number;
    /** The form it was written onto: its mark's kind, its spot count, and whether it's a loop */
    readonly kind: string;
    readonly n: number;
    readonly closed: boolean;
}

/** An onto link (`timeline_route_sources.data` of kind `recipe`) */
export interface ShapeOntoLink {
    readonly v: 1;
    /** The shape the line ripples onto: its marks' `shape_key` */
    readonly shapeKey: number;
    readonly role: typeof SHAPE_ONTO_ROLE;
    readonly onto: OntoPart;
}

const isInt = (x: unknown): x is number => Number.isInteger(x);

/** A link's data read as an onto link's, or null when it's another link or unreadable */
export function ontoLinkOf(data: string | null): ShapeOntoLink | null {
    if (data === null) return null;
    let parsed: unknown;
    try {
        parsed = JSON.parse(data);
    } catch {
        return null;
    }
    if (!parsed || typeof parsed !== "object") return null;
    const { v, shapeKey, role, onto } = parsed as Record<string, unknown>;
    if (v !== 1 || role !== SHAPE_ONTO_ROLE || !isInt(shapeKey)) return null;
    if (!onto || typeof onto !== "object") return null;
    const o = onto as Record<string, unknown>;
    if (
        !isInt(o.from) ||
        !isInt(o.to) ||
        (o.way !== 1 && o.way !== -1) ||
        !isInt(o.drawn) ||
        o.drawn < 0 ||
        !isInt(o.n) ||
        o.n < 2 ||
        typeof o.kind !== "string" ||
        typeof o.closed !== "boolean"
    )
        return null;
    return {
        v: 1,
        shapeKey,
        role: SHAPE_ONTO_ROLE,
        onto: {
            from: o.from,
            to: o.to,
            way: o.way,
            drawn: o.drawn,
            kind: o.kind,
            n: o.n,
            closed: o.closed,
        },
    };
}

/** An onto link's data as stored */
export const ontoLinkData = (shapeKey: number, onto: OntoPart): string =>
    JSON.stringify({
        v: 1,
        shapeKey,
        role: SHAPE_ONTO_ROLE,
        onto,
    } satisfies ShapeOntoLink);

/** Where-clause for the onto links */
const isOntoLink = () =>
    and(
        eq(schema.timeline_route_sources.kind, "recipe"),
        sql`json_extract(${schema.timeline_route_sources.data}, '$.role') = ${SHAPE_ONTO_ROLE}`,
        sql`json_extract(${schema.timeline_route_sources.data}, '$.onto') IS NOT NULL`,
    );

/** Whether the show has any onto link: one cheap read, so an edit of a show without is free */
export async function hasOntoLinks(
    db: DbConnection | DbTransaction,
): Promise<boolean> {
    const row = await db
        .select({ id: schema.timeline_route_sources.id })
        .from(schema.timeline_route_sources)
        .where(isOntoLink())
        .limit(1)
        .get();
    return row !== undefined;
}

/**
 * The shape each of `routeIds` is linked onto (its onto link's `shapeKey`), by route id: the trails
 * the path bar names "Follows Circle (page 15)"
 */
export async function ontoShapesOf(
    db: DbConnection | DbTransaction,
    routeIds: readonly number[],
): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    if (routeIds.length === 0) return out;
    const S = schema.timeline_route_sources;
    const rows = await db
        .select({ routeId: S.route_id, data: S.data })
        .from(S)
        .where(and(isOntoLink(), inArray(S.route_id, [...new Set(routeIds)])))
        .orderBy(S.id)
        .all();
    for (const row of rows) {
        const link = ontoLinkOf(row.data);
        if (link && !out.has(row.routeId)) out.set(row.routeId, link.shapeKey);
    }
    return out;
}

/** One onto link as it stands in the rows */
export interface OntoSite {
    readonly linkId: number;
    readonly routeId: number;
    readonly link: ShapeOntoLink;
    readonly geometry: RouteGeometry;
    /** The follow-the-leader trail on the route, null when the route is no trail's now */
    readonly trail: {
        readonly transitionId: number;
        readonly start: number;
        readonly end: number;
        /** Whether its members end along the way (R-13″) */
        readonly along: boolean;
    } | null;
    /**
     * The trail's line in trail order, the tail first (its founding rows by slot, R-13′; Reverse
     * leader turns it round), each member with its end spot: who plays where, so a re-deal on the
     * shape is read as it plays. Empty with no trail
     */
    readonly line: readonly OntoMember[];
}

/** One member of a trail onto a shape: its end spot, null when its slot has none */
export interface OntoMember {
    readonly marcherId: number;
    readonly at: readonly [number, number] | null;
}

/** Every onto link, with its route and trail (`OntoSite`) */
export async function readOntoSites(
    db: DbConnection | DbTransaction,
): Promise<OntoSite[]> {
    const S = schema.timeline_route_sources;
    const R = schema.timeline_routes;
    const T = schema.timeline_transitions;
    const rows = await db
        .select({
            linkId: S.id,
            routeId: S.route_id,
            data: S.data,
            geometry: R.geometry,
            transitionId: T.id,
            style: T.path_style,
            params: T.path_params,
            start: T.start_beat,
            end: T.end_beat,
        })
        .from(S)
        .innerJoin(R, eq(R.id, S.route_id))
        .leftJoin(T, eq(T.route_id, S.route_id))
        .where(isOntoLink())
        .orderBy(S.id)
        .all();
    const sites: OntoSite[] = [];
    const seen = new Set<number>();
    const reversed = new Set<number>();
    for (const row of rows) {
        if (seen.has(row.linkId)) continue;
        seen.add(row.linkId);
        const link = ontoLinkOf(row.data);
        if (!link) continue;
        const params =
            row.params === null
                ? {}
                : (JSON.parse(row.params) as {
                      ends?: string;
                      reverse?: boolean;
                  });
        const trail =
            row.transitionId !== null &&
            row.style === "follow_the_leader" &&
            row.start !== null &&
            row.end !== null
                ? {
                      transitionId: row.transitionId,
                      start: row.start,
                      end: row.end,
                      along: params.ends === "along",
                  }
                : null;
        sites.push({
            linkId: row.linkId,
            routeId: row.routeId,
            link,
            geometry: JSON.parse(row.geometry) as RouteGeometry,
            trail,
            line: [],
        });
        if (trail && params.reverse === true) reversed.add(trail.transitionId);
    }
    const lines = await trailLinesOf(db, sites, reversed);
    return sites.map((site) =>
        site.trail
            ? { ...site, line: lines.get(site.trail.transitionId) ?? [] }
            : site,
    );
}

/**
 * Each trail's line among `sites`, by transition id (`OntoSite.line`): its founding rows (those
 * starting where it starts) by slot, as the resolver orders a trail (R-13′), the other way round
 * for those in `reversed` (R-12′), each with its slot's end spot
 */
async function trailLinesOf(
    db: DbConnection | DbTransaction,
    sites: readonly OntoSite[],
    reversed: ReadonlySet<number>,
): Promise<Map<number, OntoMember[]>> {
    const startOf = new Map(
        sites.flatMap((s) =>
            s.trail ? [[s.trail.transitionId, s.trail.start] as const] : [],
        ),
    );
    const out = new Map<number, OntoMember[]>();
    if (startOf.size === 0) return out;
    const A = schema.timeline_assignments;
    const D = schema.timeline_slot_destinations;
    const rows = await db
        .select({
            transitionId: A.transition_id,
            marcherId: A.marcher_id,
            start: A.start_beat,
            x: D.x,
            y: D.y,
        })
        .from(A)
        .leftJoin(
            D,
            and(
                eq(D.transition_id, A.transition_id),
                eq(D.slot_index, A.slot_index),
            ),
        )
        .where(inArray(A.transition_id, [...startOf.keys()]))
        .orderBy(A.slot_index, A.marcher_id)
        .all();
    for (const row of rows) {
        if (row.start !== startOf.get(row.transitionId)) continue;
        const line = out.get(row.transitionId) ?? [];
        if (line.some((m) => m.marcherId === row.marcherId)) continue;
        line.push({
            marcherId: row.marcherId,
            at: row.x === null || row.y === null ? null : [row.x, row.y],
        });
        out.set(row.transitionId, line);
    }
    for (const id of reversed) out.get(id)?.reverse();
    return out;
}

/** A placed shape's own line where a line ripples onto it: the loop, else the open line */
export interface ShapeForm {
    readonly line: KindLoop;
    readonly closed: boolean;
    readonly n: number;
    readonly kind: string;
}

/**
 * The line a line rippling onto mark `mark` walks (`ToolKind.loop`, else `ToolKind.openLine`), or
 * null when the shape has none: a filled form, rows, an ungroup mark, a kind this app can't read
 */
export function shapeFormOf(mark: StoredShapeRecipe): ShapeForm | null {
    if (isUngrouped(mark)) return null;
    const box = placedOf(mark);
    if (!box) return null;
    const loop = box.kind.loop?.(box.params, box.spots) ?? null;
    const line = loop ?? box.kind.openLine?.(box.params, box.spots) ?? null;
    if (!line) return null;
    const closed = loop !== null;
    return {
        line,
        closed,
        n: formSpots(line, closed),
        kind: mark.kind,
    };
}

/** Why an onto link ends (D4): the walk links' reasons, as their report lists them */
export type OntoEndReason = Extract<
    WalkEndReason,
    "notOwnPath" | "noShape" | "ungrouped" | "anotherForm"
>;

/** What an onto link says the shape's part of its route is, worked out from the rows */
export type OntoDerived =
    | { readonly form: readonly FormPoint[] }
    | { readonly ended: OntoEndReason };

/**
 * The shape's part of the route `site`'s link says, from the rows alone: the way along the shape's
 * mark where the trail's move ends, from the link's slot to the leader's (`formWay`), or why
 * there's none (see the module comment)
 */
export function deriveOnto(site: OntoSite, marks: MarksByShape): OntoDerived {
    const { link, trail } = site;
    if (!trail || !trail.along) return { ended: "notOwnPath" };
    const here = (marks.get(link.shapeKey) ?? []).filter((m) =>
        sameBeat(m.beat, trail.end),
    );
    const mark = here.find((m) => !isUngrouped(m));
    if (!mark) return { ended: here.length > 0 ? "ungrouped" : "noShape" };
    const form = shapeFormOf(mark);
    const o = link.onto;
    if (
        !form ||
        form.kind !== o.kind ||
        form.closed !== o.closed ||
        form.n !== o.n ||
        !dealtInTrailOrder(site, mark, form)
    )
        return { ended: "anotherForm" };
    const way = formWay(form.line, form.closed, o.from, o.to, o.way);
    return way ? { form: way } : { ended: "anotherForm" };
}

/**
 * Whether `site`'s line still stands on `form` (its mark `mark`) in trail order: walking the way its
 * link says from the entrance, each member on one of the shape's spots comes further on than the
 * one behind it in the line, and none comes past the leader's slot. Then each ends on its own spot
 * along the trail, as written. Members on none of its spots (dragged off) are left out, so the rest
 * stay linked. A re-deal out of that order (two swapped, Who goes where) would bunch them up at the
 * trail's end (review R1 of P10b): another form for the trail.
 */
function dealtInTrailOrder(
    site: OntoSite,
    mark: StoredShapeRecipe,
    form: ShapeForm,
): boolean {
    const { from, to, way } = site.link.onto;
    const { line, closed } = form;
    const end = placeOnWay(line, closed, from, way, to);
    if (end === null) return false;
    const listed = new Map(mark.members.map((m) => [m.marcherId, m.slot]));
    let behind = -1;
    for (const { marcherId, at } of site.line) {
        const slot = slotStoodOn(line, at, listed.get(marcherId));
        if (slot === null) continue;
        const place = placeOnWay(line, closed, from, way, slot);
        if (place === null || place <= behind || place > end) return false;
        behind = place;
    }
    return true;
}

/**
 * The slot of `line` whose spot `at` stands on (`onSpot`), the member's listed slot `listed` first
 * (spots stacked on one place); null when none, or no spot is given
 */
function slotStoodOn(
    line: KindLoop,
    at: readonly [number, number] | null,
    listed: number | undefined,
): number | null {
    if (!at) return null;
    if (listed !== undefined && onSpot(at, loopSpot(line, listed)))
        return listed;
    if (onSpot(at, line.start)) return 0;
    const leg = line.legs.find((l) => l.slot !== undefined && onSpot(at, l.at));
    return leg?.slot ?? null;
}

/** How far two points of the way may be apart and be one, in field units */
const SAME_POINT = 1e-9;

/** How far two bends may differ and be one */
const SAME_BULGE = 1e-12;

/**
 * Whether the route's points `stored` are the way `form`: the same points in the same places with
 * the same bends, the first's bend aside (it's the connector's last leg, into the entrance)
 */
function sameForm(
    stored: readonly { at: readonly number[]; bulge?: number }[],
    form: readonly FormPoint[],
): boolean {
    if (stored.length !== form.length) return false;
    return form.every((p, i) => {
        const q = stored[i]!;
        return (
            Math.hypot(p.at[0] - q.at[0]!, p.at[1] - q.at[1]!) <= SAME_POINT &&
            (i === 0 || Math.abs((p.bulge ?? 0) - (q.bulge ?? 0)) <= SAME_BULGE)
        );
    });
}

/** An onto link whose stored route isn't what it says (`ontoTrailsAreTrue`) */
export interface UntrueOnto {
    readonly routeId: number;
    readonly problem: OntoEndReason | "stale";
}

/**
 * **Onto trails are true**: every onto link's route holds, after its `drawn` connector points, the
 * way along the shape it says, worked out again from the rows (`deriveOnto`). Empty when they all
 * do; the history fuzzer checks it after every edit, undo and redo.
 */
export async function ontoTrailsAreTrue(
    db: DbConnection | DbTransaction,
): Promise<UntrueOnto[]> {
    const sites = await readOntoSites(db);
    if (sites.length === 0) return [];
    const marks = await marksOf(
        db,
        sites.map((s) => s.link.shapeKey),
    );
    const out: UntrueOnto[] = [];
    for (const site of sites) {
        const d = deriveOnto(site, marks);
        if ("ended" in d) out.push({ routeId: site.routeId, problem: d.ended });
        else if (
            !sameForm(site.geometry.points.slice(site.link.onto.drawn), d.form)
        )
            out.push({ routeId: site.routeId, problem: "stale" });
    }
    return out;
}

/** What `keepOntoTrailsTrueInTransaction` did */
export interface OntoUpkeep {
    /** The trail routes whose shape part it wrote again */
    readonly rewritten: readonly number[];
    /** The trails it took away, so their members walk straight (their routes) */
    readonly removed: readonly number[];
    /** Every link it ended, with why (nothing is shown) */
    readonly ended: readonly EndedWalkLink[];
}

const NOTHING: OntoUpkeep = { rewritten: [], removed: [], ended: [] };

/**
 * Whether the onto upkeep wrote anything a turn rides from (`report`): a trail it took away, whose
 * members now walk straight, so a turning shape's riders may be laid on that move
 * (`keepShapeTurnsTrueAfterWalksInTransaction`)
 */
export const ontoUpkeepWrote = (report: OntoUpkeep): boolean =>
    report.removed.length > 0;

/** The line of a trail's move: who's in it, by id */
async function lineOf(
    tx: DbTransaction,
    transitionId: number | undefined,
): Promise<number[]> {
    if (transitionId === undefined) return [];
    const A = schema.timeline_assignments;
    const rows = await tx
        .selectDistinct({ id: A.marcher_id })
        .from(A)
        .where(eq(A.transition_id, transitionId))
        .orderBy(A.marcher_id)
        .all();
    return rows.map((r) => r.id);
}

/**
 * **Keeps every line rippled onto a shape on the shape's own line** (K22; see the module comment),
 * after an edit, in its undo step: for each onto link whose route doesn't hold the way it says now,
 *
 * - the shape's marks were edited: the shape's part is written again from the mark as it stands,
 *   the connector kept as drawn (its points' ids kept, the shape part's kept place by place);
 * - else the route was edited by hand: when it still ends on the way the link says, only its
 *   connector changed, and the link counts the connector's points again; when not, the shape's part
 *   was drawn over, and the link ends with the route playing as it is;
 * - a link whose way can't be worked out ends (`deriveOnto`): onto another form the trail goes, so
 *   its members walk straight to their end spots; otherwise only the link row goes.
 *
 * `transactionWithHistory` runs it after the walk upkeep; never in undo or redo replay. A show with
 * no onto links pays one read.
 */
export async function keepOntoTrailsTrueInTransaction(
    tx: DbTransaction,
): Promise<OntoUpkeep> {
    if (!(await hasOntoLinks(tx))) return NOTHING;
    const sites = await readOntoSites(tx);
    const marks = await marksOf(
        tx,
        sites.map((s) => s.link.shapeKey),
    );
    const edited = shapeMarksEditedIn(tx);
    const S = schema.timeline_route_sources;
    const rewritten: number[] = [];
    const removed: number[] = [];
    const ended: EndedWalkLink[] = [];
    const end = async (site: OntoSite, reason: OntoEndReason) => {
        const line = await lineOf(tx, site.trail?.transitionId);
        if (reason === "anotherForm" && site.trail) {
            // The members walk straight to their end spots (Remove trail); its link goes with it
            await removeTrailInTransaction({ tx, routeId: site.routeId });
            removed.push(site.routeId);
        }
        await tx.delete(S).where(eq(S.id, site.linkId));
        for (const marcherId of line.length > 0 ? line : [null])
            ended.push({ shapeKey: site.link.shapeKey, marcherId, reason });
    };
    for (const site of sites) {
        const d = deriveOnto(site, marks);
        if ("ended" in d) {
            await end(site, d.ended);
            continue;
        }
        const { onto } = site.link;
        const points = site.geometry.points;
        if (sameForm(points.slice(onto.drawn), d.form)) continue;
        if (edited.has(site.link.shapeKey)) {
            // A route the writer refuses as rewritten (its arc rules) keeps playing as drawn: the
            // designer's edit of the shape stands, the link ends
            try {
                await rewriteShapePart(tx, site, d.form);
                rewritten.push(site.routeId);
            } catch (error) {
                if (!(error instanceof TimelineWriteError)) throw error;
                await end(site, "notOwnPath");
            }
            continue;
        }
        // Edited by hand: only the connector, when the route still ends on the shape's way
        const drawn = points.length - d.form.length;
        if (drawn >= 0 && sameForm(points.slice(drawn), d.form))
            await tx
                .update(S)
                .set({
                    data: ontoLinkData(site.link.shapeKey, { ...onto, drawn }),
                })
                .where(eq(S.id, site.linkId));
        else await end(site, "notOwnPath");
    }
    return rewritten.length === 0 && ended.length === 0
        ? NOTHING
        : { rewritten, removed, ended };
}

/**
 * Writes the shape's part of `site`'s route again as `form`: the connector's points as they are,
 * the entrance with the connector's last leg's bend, then the way along the shape, each point
 * keeping the id of the one in its place before; the route running to its new last point (R-13″)
 */
async function rewriteShapePart(
    tx: DbTransaction,
    site: OntoSite,
    form: readonly FormPoint[],
): Promise<void> {
    const { geometry } = site;
    const { drawn } = site.link.onto;
    const connector = geometry.points.slice(0, drawn);
    const before = geometry.points.slice(drawn);
    const entranceBulge = before[0]?.bulge;
    const points: RoutePointInput[] = [
        ...connector.map((p) => ({
            id: p.id,
            at: [p.at[0], p.at[1]] as [number, number],
            ...(p.tension === undefined ? {} : { tension: p.tension }),
            ...(p.bulge === undefined ? {} : { bulge: p.bulge }),
        })),
        ...form.map((p, i): RoutePointInput => {
            const bulge = i === 0 ? entranceBulge : p.bulge;
            const id = before[i]?.id;
            return {
                ...(id === undefined ? {} : { id }),
                at: [p.at[0], p.at[1]],
                ...(bulge === undefined ? {} : { bulge }),
            };
        }),
    ];
    const stored = pointsToStore(points, geometry);
    const last = stored.at(-1)!;
    const { toBulge: _none, ...rest } = geometry;
    await writeRouteGeometryInTransaction(tx, site.routeId, {
        ...rest,
        to: [last.at[0], last.at[1]],
        points: stored,
    });
}

/**
 * **Unlink from shape** on lines rippled onto a shape (D6): the onto links of `routeIds` go, the
 * trails playing on as they are. Returns the links that ended.
 */
export async function unlinkOntoTrailsInTransaction(
    tx: DbTransaction,
    routeIds: readonly number[],
): Promise<EndedWalkLink[]> {
    const ids = new Set(routeIds);
    if (ids.size === 0) return [];
    const S = schema.timeline_route_sources;
    const out: EndedWalkLink[] = [];
    for (const site of await readOntoSites(tx)) {
        if (!ids.has(site.routeId)) continue;
        await tx.delete(S).where(eq(S.id, site.linkId));
        for (const marcherId of await lineOf(tx, site.trail?.transitionId))
            out.push({
                shapeKey: site.link.shapeKey,
                marcherId,
                reason: "unlinked",
            });
    }
    return out;
}
