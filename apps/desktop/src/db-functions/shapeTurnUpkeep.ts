import { and, asc, eq, inArray, max, sql } from "drizzle-orm";
import {
    createResolver,
    validateDestination,
    validateRouteGeometry,
    type RouteFrame,
    type RouteGeometry,
    type XY,
} from "@openmarch/core";
import * as schema from "@om-electron/database/migrations/schema";
import { readTimelineTables } from "@/timeline/timelineRows";
import { withDrawnTurn } from "@/shapes/frame/drawnTurn";
import {
    riderRun,
    sameCount,
    sameSlotMembers,
    shareOfTurn,
    turnFrameBetween,
    type RiderPart,
    type TurnMark,
} from "@/shapes/placed/turnPairs";
import type { DbConnection, DbTransaction } from "./types";
import {
    hasShapeRecipes,
    ORDER_MARK_KINDS,
    UNGROUPED_RECIPE_KIND,
} from "./shapeRecipes";
import { shapeMarksEditedIn, shapeMarksInsertedIn } from "./shapeMarksEdited";
import {
    deleteRouteSourcesInTransaction,
    isRiderLinkSql,
    markLaneModelInTransaction,
    slotKey,
} from "./timelineLanes";
import { writeRouteGeometryInTransaction } from "./timelineRouteGeometry";
import { assertNoTimelineCommitViolationsInTransaction } from "./timelineChanges";
import { updateTimelineSlotDestinationInTransaction } from "./timelineTransitionsInTransaction";
import { walkSlotsOf } from "./shapeWalkUpkeep";

/**
 * **Keeping turning shapes true after an edit** (#355, bean council D1 and D5). When the move
 * between two marks of one shape turns, each member that rides it walks its own lane, on its own
 * route `{from: A, to: B, points: [], frame}` (R-21), with a `recipe` link to the shape
 * (`timeline_route_sources`, `data = {v: 1, shapeKey, role: "blend"}`). Who rides and the frame
 * come from the marks (`shapes/placed/turnPairs.ts`); the spots stay where they are stored, so
 * playback reads only spots and routes, never a recipe (ADR 0012 §8).
 *
 * `transactionWithHistory` runs this after the recipe upkeep (`keepShapeRecipesTrueInTransaction`)
 * and before the last layers pass, so what it writes is in the edit's undo step. It never runs in
 * undo or redo replay, which restores what the edit wrote.
 *
 * **Which turns.** Every turning pair of a shape whose marks the edit changed (every recipe writer
 * notes them: `shapeMarksEdited.ts`). And of a shape listing a marcher whose moves the edit changed
 * (read from `timeline_change_log`), the pairs that already have a rider's link: an edit to moves
 * keeps a turn true, as its marks and its riders' moves now say, but never starts one (D5: "only an
 * edit to a mark"). Nothing starts turning on open, and nothing is written for a show with no
 * turned pair of marks of one shape: parity is structural.
 *
 * **What it writes**, per shape: a route, lane and link for each move a rider rides; the route
 * rewritten where its frame changed; and for a lane that no longer rides (a mark deleted, a kind or
 * layout changed, the turn back to zero, the member gone off its slot) the lane, route and link
 * removed, so it walks straight. Ungrouping keeps the turn (owner taste call 4): a lane next to an
 * ungrouped mark of the shape loses only its link, and plays on as it did. A link whose route a
 * path tool has since redrawn (no frame) is only dropped. A stop between two of a shape's rides
 * (a cut's, a page split's) that a change to the marks left off the turn's walk moves onto it;
 * one the edit set there by hand is the member's own, and it walks straight (`riderRun`).
 *
 * **The report** lists every rider's link the edit ended: those this pass ended, and those the
 * edit's own writes took away and the pass didn't lay again (`readTurnLinksBefore` snapshots them
 * before the edit runs).
 *
 * **A mark inserted between two** of a shape's marks keeps the turn its own edit drew (none for a
 * nudge on a held page), and the later mark keeps the rest of the turn between them
 * (`shareOfTurn`), before the pairs are read.
 */

/** Why a rider's link ended */
export type EndedTurnReason =
    /** Its lane stays and plays on as it did: ungrouped (taste call 4), or a path replaced the turn */
    | "unlinked"
    /** Its lane, route and link went: the member walks straight */
    | "removed"
    /** Its turn can't be stored (E-R1): its lane, route and link went, and the member walks straight */
    | "invalid";

/** A rider's link an edit ended, by its own writes or in the upkeep after them */
export interface EndedTurnLink {
    readonly shapeKey: number;
    /** Who walked the link's lane, or null when its lane was already gone */
    readonly marcherId: number | null;
    readonly reason: EndedTurnReason;
}

/**
 * What the upkeep did. `transactionWithHistory` hands it to every `onShapeTurnReport` listener
 * once the edit commits.
 */
export interface ShapeTurnReport {
    /** The shape keys it laid out again */
    readonly shapes: readonly number[];
    /** Routes it wrote or rewrote */
    readonly written: number;
    /** Lanes it took away, so their members walk straight */
    readonly removed: number;
    /** Links it ended while keeping the lane (ungrouped) or because a path replaced the frame */
    readonly unlinked: number;
    /**
     * Every link the edit ended, with whose it was and why: those the pass ended, and those the
     * edit's own writes took away (a rider's row cleared or rebuilt, its marcher or page deleted)
     * that the pass didn't lay again
     */
    readonly ended: readonly EndedTurnLink[];
}

const reportListeners = new Set<(report: ShapeTurnReport) => void>();

/**
 * Calls `listener` with the upkeep's report after each edit that commits with one (an edit that
 * laid or ended a turn). Returns the unsubscribe.
 */
export function onShapeTurnReport(
    listener: (report: ShapeTurnReport) => void,
): () => void {
    reportListeners.add(listener);
    return () => reportListeners.delete(listener);
}

/**
 * Hands `report` to the listeners: `transactionWithHistory` calls it after the commit. A listener
 * that throws is logged and the others still hear it, as with `emitTimelineChange`.
 */
export function notifyShapeTurnReport(report: ShapeTurnReport | null): void {
    if (!report || (report.written === 0 && report.ended.length === 0)) return;
    for (const listener of Array.from(reportListeners)) {
        try {
            listener(report);
        } catch (error) {
            console.error("A shape turn report listener failed", error);
        }
    }
}

/** The link's `data` (spec J.1 `recipe`) */
interface BlendLinkData {
    v: 1;
    shapeKey: number;
    role: "blend";
}

/** A blend link as stored, with its lane and route */
interface BlendLink {
    readonly linkId: number;
    readonly routeId: number;
    readonly shapeKey: number;
    readonly laneId: number | null;
    readonly transitionId: number | null;
    readonly slot: number | null;
    /** The counts of the move the lane is on */
    readonly start: number | null;
    readonly end: number | null;
    readonly geometry: string;
    readonly exact: string | null;
}

const recipes = schema.timeline_shape_recipes;
const members = schema.timeline_shape_recipe_marchers;
const S = schema.timeline_route_sources;

/** The route a rider walks: its ends as they play, no points, and its part of the turn */
const riderGeometry = (from: XY, to: XY, frame: RouteFrame): RouteGeometry => ({
    v: 1,
    from: [from[0], from[1]],
    to: [to[0], to[1]],
    points: [],
    frame,
});

/** Whether a stored route is still a rider's: a frame and nothing drawn */
function isRiderRoute(geometry: string, exact: string | null): boolean {
    if (exact !== null) return false;
    const g = JSON.parse(geometry) as RouteGeometry;
    return (
        g.frame !== undefined &&
        g.points.length === 0 &&
        g.toBulge === undefined
    );
}

/**
 * The marchers whose moves the edit changed, from the change log: a row of theirs written,
 * re-timed or deleted, their home moved, or a transition, spot, lane or route under one of their
 * rows changed
 */
async function marchersWithChangedMoves(tx: DbTransaction): Promise<number[]> {
    const rows = (await tx.all(sql`
        WITH changed AS (
            SELECT tbl, row_id, "before" AS b, "after" AS a FROM timeline_change_log
        ),
        transitions AS (
            SELECT row_id AS id FROM changed WHERE tbl IN ('transitions', 'slot_destinations')
            UNION SELECT json_extract(b, '$.transition') FROM changed
                   WHERE tbl IN ('lanes', 'assignments') AND b IS NOT NULL
            UNION SELECT json_extract(a, '$.transition') FROM changed
                   WHERE tbl IN ('lanes', 'assignments') AND a IS NOT NULL
            UNION SELECT l.transition_id FROM timeline_lanes l
                   JOIN changed c ON c.tbl = 'routes' AND c.row_id = l.route_id
        )
        SELECT json_extract(b, '$.marcher') AS marcher FROM changed
         WHERE tbl = 'assignments' AND b IS NOT NULL
        UNION SELECT json_extract(a, '$.marcher') FROM changed
         WHERE tbl = 'assignments' AND a IS NOT NULL
        UNION SELECT row_id FROM changed WHERE tbl = 'marchers'
        UNION SELECT a.marcher_id FROM timeline_assignments a
         WHERE a.transition_id IN (SELECT id FROM transitions)
    `)) as unknown[];
    return rows
        .map((row) =>
            Number(
                Array.isArray(row)
                    ? row[0]
                    : (row as { marcher: number }).marcher,
            ),
        )
        .filter((id) => Number.isInteger(id));
}

/** A move's end spot, as the change log stores it */
export interface LoggedSpot {
    readonly transition: number;
    readonly slot: number;
    readonly x: number;
    readonly y: number;
}

/**
 * The moves whose end spot an edit wrote, by slot (`slotKey`), from its changes to spots: a spot
 * moved, or a new one that isn't where a spot the edit took away or moved stood (a rebuilt row
 * keeps its stops). A spot moved to where a spot of the same move the edit took away stood is a
 * slot moved down when a marcher left (slot compaction), not a stop written.
 *
 * A rebuilt row's old spot can go either way: deleted with its row, or written over when the
 * marchers left behind on its move move down into its slot. A walk cut out of a group's move does
 * the second (#1796): the members' pieces get new rows ending where the group's move ended, while
 * the group's slots they held take other marchers' spots. Those pieces' stops are the old move's,
 * not set by hand, so a turn the move rides still rides through them.
 */
export function stopsWrittenAmong(
    changes: readonly {
        readonly before: LoggedSpot | null;
        readonly after: LoggedSpot | null;
    }[],
): Set<string> {
    const gone = changes.flatMap(({ before, after }) =>
        before && !after ? [before] : [],
    );
    const left = changes.flatMap(({ before, after }) =>
        before && (!after || before.x !== after.x || before.y !== after.y)
            ? [before]
            : [],
    );
    const at = (spot: LoggedSpot) => (g: LoggedSpot) =>
        g.x === spot.x && g.y === spot.y;
    const written = new Set<string>();
    for (const { before, after } of changes) {
        if (!after) continue;
        const moved = before
            ? (before.x !== after.x || before.y !== after.y) &&
              !gone.some(
                  (g) => at(after)(g) && g.transition === after.transition,
              )
            : !left.some(at(after));
        if (moved) written.add(slotKey(after.transition, after.slot));
    }
    return written;
}

/**
 * The moves whose end spot the edit wrote (`stopsWrittenAmong`), from the change log, up to its
 * row `upTo` when given (what the edit itself wrote, not the upkeeps after it). A stop off the
 * turn's walk that the edit wrote is the member's own.
 */
async function stopsWrittenIn(
    tx: DbTransaction,
    upTo: number | null = null,
): Promise<Set<string>> {
    const rows = (await tx.all(sql`
        SELECT "before" AS b, "after" AS a FROM timeline_change_log
         WHERE tbl = 'slot_destinations'
           AND (${upTo} IS NULL OR seq <= ${upTo})
    `)) as unknown[];
    return stopsWrittenAmong(
        rows.map((row) => {
            const [b, a] = Array.isArray(row)
                ? row
                : [(row as { b: unknown }).b, (row as { a: unknown }).a];
            const parse = (v: unknown) =>
                typeof v === "string" ? (JSON.parse(v) as LoggedSpot) : null;
            return { before: parse(b), after: parse(a) };
        }),
    );
}

/** The shape keys whose marks list any of `marcherIds` */
async function shapesListing(
    tx: DbTransaction,
    marcherIds: readonly number[],
): Promise<number[]> {
    if (marcherIds.length === 0) return [];
    const rows = await tx
        .selectDistinct({ key: recipes.shape_key })
        .from(recipes)
        .innerJoin(members, eq(members.recipe_id, recipes.id))
        .where(inArray(members.marcher_id, [...new Set(marcherIds)]))
        .all();
    return rows.map((r) => r.key);
}

/** Every mark of the shapes `keys` (not order marks), by shape, in count order */
async function marksOf(
    tx: DbConnection | DbTransaction,
    keys: readonly number[],
): Promise<Map<number, TurnMark[]>> {
    const out = new Map<number, TurnMark[]>();
    if (keys.length === 0) return out;
    const rows = await tx
        .select()
        .from(recipes)
        .where(inArray(recipes.shape_key, [...keys]))
        .orderBy(asc(recipes.beat), asc(recipes.id))
        .all();
    const listed = rows.length
        ? await tx
              .select({
                  recipe: members.recipe_id,
                  marcherId: members.marcher_id,
                  slot: members.slot,
              })
              .from(members)
              .where(
                  inArray(
                      members.recipe_id,
                      rows.map((r) => r.id),
                  ),
              )
              .all()
        : [];
    for (const row of rows) {
        if (ORDER_MARK_KINDS.has(row.kind)) continue;
        const mark: TurnMark = {
            id: row.id,
            beat: row.beat,
            shapeKey: row.shape_key,
            kind: row.kind,
            kindVersion: row.kind_version,
            params: JSON.parse(row.params) as unknown,
            members: listed
                .filter((m) => m.recipe === row.id)
                .map((m) => ({ marcherId: m.marcherId, slot: m.slot })),
        };
        const list = out.get(row.shape_key);
        if (list) list.push(mark);
        else out.set(row.shape_key, [mark]);
    }
    return out;
}

/** The blend links of the shapes `keys`, each with its lane (if any) and route */
async function blendLinksOf(
    tx: DbConnection | DbTransaction,
    keys: readonly number[],
): Promise<BlendLink[]> {
    if (keys.length === 0) return [];
    const L = schema.timeline_lanes;
    const R = schema.timeline_routes;
    const T = schema.timeline_transitions;
    const key = sql<number>`json_extract(${S.data}, '$.shapeKey')`;
    const rows = await tx
        .select({
            linkId: S.id,
            routeId: S.route_id,
            shapeKey: key,
            laneId: L.id,
            transitionId: L.transition_id,
            slot: L.slot_index,
            start: T.start_beat,
            end: T.end_beat,
            geometry: R.geometry,
            exact: R.exact_path,
        })
        .from(S)
        .innerJoin(R, eq(R.id, S.route_id))
        .leftJoin(L, eq(L.route_id, S.route_id))
        .leftJoin(T, eq(T.id, L.transition_id))
        .where(
            and(
                eq(S.kind, "recipe"),
                isRiderLinkSql(S.data),
                inArray(key, [...keys]),
            ),
        )
        .orderBy(asc(S.id))
        .all();
    return rows.map((r) => ({ ...r, shapeKey: Number(r.shapeKey) }));
}

/** A turning pair of marks of one shape */
interface TurnPair {
    readonly key: number;
    readonly a: TurnMark;
    readonly b: TurnMark;
    readonly frame: RouteFrame;
}

/** A turning pair's name in a {@link ShapeTurnState}: its shape and its marks' counts */
const pairId = (pair: TurnPair) => `${pair.key}@${pair.a.beat}-${pair.b.beat}`;

/** The pairs of consecutive marks of each shape whose move turns */
function turningPairs(marks: ReadonlyMap<number, TurnMark[]>): TurnPair[] {
    const pairs: TurnPair[] = [];
    for (const [key, list] of marks)
        for (let i = 1; i < list.length; i++) {
            const a = list[i - 1]!;
            const b = list[i]!;
            if (sameCount(a.beat, b.beat)) continue;
            const frame = turnFrameBetween(a, b);
            if (frame) pairs.push({ key, a, b, frame });
        }
    return pairs;
}

/**
 * D5: each mark the edit inserted between two marks of its shape keeps the turn its edit drew, and
 * the mark after keeps the rest of the turn between them. Updates `marks` to match what it writes.
 */
async function shareTurnsWithInsertedMarks(
    tx: DbTransaction,
    marks: Map<number, TurnMark[]>,
): Promise<void> {
    for (const inserted of shapeMarksInsertedIn(tx).values()) {
        const list = marks.get(inserted.shapeKey);
        if (!list) continue;
        const i = list.findIndex((m) => m.id === inserted.id);
        if (i <= 0 || i >= list.length - 1) continue;
        const before = list[i - 1]!;
        const mid = list[i]!;
        const after = list[i + 1]!;
        if (before.kind !== mid.kind || mid.kind !== after.kind) continue;
        const shares = shareOfTurn(before, mid, after);
        if (!shares) continue;
        for (const [k, mark, turn] of [
            [i, mid, shares.mid],
            [i + 1, after, shares.after],
        ] as const) {
            const params = withDrawnTurn(mark.params, turn);
            if (params === mark.params) continue;
            await tx
                .update(recipes)
                .set({ params: JSON.stringify(params) })
                .where(eq(recipes.id, mark.id))
                .run();
            list[k] = { ...mark, params };
        }
    }
}

/** Whether link `link`'s lane is on a move between the marks of `pair` */
const linkIn = (
    link: Pick<BlendLink, "shapeKey" | "start" | "end">,
    pair: TurnPair,
): boolean =>
    link.shapeKey === pair.key &&
    link.start !== null &&
    link.end !== null &&
    link.start >= pair.a.beat - 1e-9 &&
    link.end <= pair.b.beat + 1e-9;

/** What a pass writes: the riders to lay or lay again, and the links that no longer ride */
interface TurnPlan {
    readonly keys: readonly number[];
    readonly lay: readonly {
        readonly key: number;
        readonly part: RiderPart;
        readonly geometry: RouteGeometry;
        /** The rider's link, when it has one to rewrite */
        readonly link: BlendLink | undefined;
    }[];
    /** Stops between two of a shape's rides carried onto the turn's walk */
    readonly stops: readonly {
        readonly transitionId: number;
        readonly slot: number;
        readonly point: XY;
    }[];
    readonly end: readonly {
        readonly link: BlendLink;
        /** `unlinked` ends the link only (ungrouped, taste call 4, or a path tool drew over it) */
        readonly reason: EndedTurnReason;
        readonly marcherId: number | null;
    }[];
}

/**
 * Plans a pass over the shapes `keys` (see the module comment): every turning pair of a shape in
 * `edited`, and of the others only the pairs that already have a rider's link, so an edit to moves
 * keeps a turn true but never starts one. `links` are the shapes' blend links. The fuzzer's
 * `turning` adds pairs that had riders before the edit, for those riders only.
 */
// One plan, read in order
// eslint-disable-next-line max-lines-per-function
async function planTurns(
    tx: DbConnection | DbTransaction,
    keys: readonly number[],
    edited: ReadonlySet<number>,
    marks: ReadonlyMap<number, TurnMark[]>,
    links: readonly BlendLink[],
    turning: ReadonlyMap<string, ReadonlySet<number>> = new Map(),
    written: ReadonlySet<string> = new Set(),
): Promise<TurnPlan> {
    const whole = (pair: TurnPair) =>
        edited.has(pair.key) || links.some((link) => linkIn(link, pair));
    const pairs = turningPairs(marks).filter(
        (pair) => whole(pair) || turning.has(pairId(pair)),
    );
    if (pairs.length === 0 && links.length === 0)
        return { keys, lay: [], stops: [], end: [] };

    // Who rides what: the moves as they stand after the edit
    const { snapshot } = await readTimelineTables(tx);
    const resolver = createResolver(snapshot);
    const ours = new Map<string, BlendLink>();
    for (const link of links)
        if (link.transitionId !== null && link.slot !== null)
            ours.set(slotKey(link.transitionId, link.slot), link);
    const laned = new Set(
        Object.values(snapshot.lanes ?? {}).map((lane) =>
            slotKey(lane.transition, lane.slot),
        ),
    );
    const marchers = new Set(resolver.marcherIds());
    // A walk's end spot is the walk's (written as it's walked again, or moved with it), not a stop
    // the member set: a turn after the walk rides on from wherever it ends
    const walked = written.size > 0 ? await walkSlotsOf(tx) : new Set<string>();
    const want = new Map<string, { key: number; part: RiderPart }>();
    for (const pair of pairs) {
        const only = whole(pair) ? undefined : turning.get(pairId(pair));
        for (const marcherId of sameSlotMembers(pair.a, pair.b)) {
            if (!marchers.has(marcherId) || (only && !only.has(marcherId)))
                continue;
            const run = riderRun({
                marcherId,
                from: pair.a.beat,
                to: pair.b.beat,
                frame: pair.frame,
                spans: resolver.spanInfos(marcherId),
                transition: (id) => {
                    const t = snapshot.transitions[id];
                    return t
                        ? {
                              start: t.start,
                              end: t.end,
                              followsLeader: t.style === "follow_the_leader",
                          }
                        : undefined;
                },
                // A slot with a lane that isn't this shape's rider (a drawn path, a group path, an
                // exact path, another shape's turn)
                blocked: (transitionId, slot) => {
                    const k = slotKey(transitionId, slot);
                    if (!laned.has(k)) return false;
                    const link = ours.get(k);
                    return (
                        !link ||
                        link.shapeKey !== pair.key ||
                        !isRiderRoute(link.geometry, link.exact)
                    );
                },
                at: (beat) => resolver.positionAt(marcherId, beat),
                linked: (transitionId, slot) =>
                    ours.get(slotKey(transitionId, slot))?.shapeKey ===
                    pair.key,
                wrote: (transitionId, slot) => {
                    const k = slotKey(transitionId, slot);
                    return written.has(k) && !walked.has(k);
                },
            });
            for (const part of run ?? []) {
                const k = slotKey(part.transitionId, part.slot);
                if (!want.has(k)) want.set(k, { key: pair.key, part });
            }
        }
    }
    const walker = new Map(
        snapshot.assignments.map((a) => [
            slotKey(a.transition, a.slot),
            a.marcher,
        ]),
    );
    return {
        keys,
        ...layAndEnd(want, links, ours, marks, walker),
    };
}

/**
 * The routes to lay for the rides `want` (by slot), the stops they carry, and the links of `links`
 * that no longer ride, with why. A member whose ride wouldn't be valid (a route E-R1 refuses, a
 * carried stop off the field) doesn't ride at all, and its links end as `invalid`.
 */
function layAndEnd(
    want: ReadonlyMap<string, { key: number; part: RiderPart }>,
    links: readonly BlendLink[],
    ours: ReadonlyMap<string, BlendLink>,
    marks: ReadonlyMap<number, TurnMark[]>,
    walker: ReadonlyMap<string, number>,
): Pick<TurnPlan, "lay" | "stops" | "end"> {
    const geometryOf = new Map<string, RouteGeometry>();
    const badRides = new Set<string>();
    const ride = (key: number, part: RiderPart) => `${key}:${part.marcherId}`;
    for (const [k, { key, part }] of want) {
        const geometry = riderGeometry(part.from, part.to, part.frame);
        geometryOf.set(k, geometry);
        if (
            !validateRouteGeometry(geometry).ok ||
            (part.stop !== undefined && !validateDestination(part.stop).ok)
        )
            badRides.add(ride(key, part));
    }
    const invalid = new Set(
        [...want]
            .filter(([, { key, part }]) => badRides.has(ride(key, part)))
            .map(([k]) => k),
    );
    const lay: TurnPlan["lay"][number][] = [];
    const stops: TurnPlan["stops"][number][] = [];
    for (const [k, { key, part }] of want) {
        if (invalid.has(k)) continue;
        if (part.stop)
            stops.push({
                transitionId: part.transitionId,
                slot: part.slot,
                point: part.stop,
            });
        const geometry = geometryOf.get(k)!;
        const link = ours.get(k);
        const mine = link && link.shapeKey === key ? link : undefined;
        if (mine && mine.geometry === JSON.stringify(geometry)) continue;
        lay.push({ key, part, geometry, link: mine });
    }
    const end: TurnPlan["end"][number][] = [];
    for (const link of links) {
        const k =
            link.transitionId !== null && link.slot !== null
                ? slotKey(link.transitionId, link.slot)
                : null;
        const still = k !== null ? want.get(k) : undefined;
        const rides = still !== undefined && still.key === link.shapeKey;
        if (rides && !invalid.has(k!)) continue;
        const stays =
            link.laneId !== null &&
            (!isRiderRoute(link.geometry, link.exact) ||
                ungroupedAround(link, marks));
        end.push({
            link,
            reason: rides ? "invalid" : stays ? "unlinked" : "removed",
            marcherId: k !== null ? (walker.get(k) ?? null) : null,
        });
    }
    return { lay, stops, end };
}

/** Writes plan `plan` */
async function applyTurns(
    tx: DbTransaction,
    plan: TurnPlan,
): Promise<ShapeTurnReport> {
    const L = schema.timeline_lanes;
    const R = schema.timeline_routes;
    for (const { transitionId, slot, point } of plan.stops)
        await updateTimelineSlotDestinationInTransaction({
            tx,
            transitionId,
            slotIndex: slot,
            point,
        });
    let added = false;
    for (const { key, part, geometry, link } of plan.lay) {
        if (link) {
            await writeRouteGeometryInTransaction(tx, link.routeId, geometry);
            continue;
        }
        const route = (await tx
            .insert(R)
            .values({ geometry: JSON.stringify(geometry) })
            .returning({ id: R.id })
            .get())!;
        await tx.insert(L).values({
            transition_id: part.transitionId,
            slot_index: part.slot,
            route_id: route.id,
            offset_x: null,
            offset_y: null,
        });
        const data: BlendLinkData = { v: 1, shapeKey: key, role: "blend" };
        await tx.insert(S).values({
            route_id: route.id,
            kind: "recipe",
            data: JSON.stringify(data),
        });
        added = true;
    }
    if (added) await markLaneModelInTransaction(tx);
    let removed = 0;
    let unlinked = 0;
    for (const { link, reason } of plan.end) {
        if (reason === "unlinked") {
            await tx.delete(S).where(eq(S.id, link.linkId));
            unlinked++;
            continue;
        }
        await tx.delete(L).where(eq(L.route_id, link.routeId));
        await deleteRouteSourcesInTransaction(tx, [link.routeId]);
        await tx.delete(R).where(eq(R.id, link.routeId));
        removed++;
    }
    return {
        shapes: plan.keys,
        written: plan.lay.length,
        removed,
        unlinked,
        ended: plan.end.map(({ link, reason, marcherId }) => ({
            shapeKey: link.shapeKey,
            marcherId,
            reason,
        })),
    };
}

/** Whether the show has any shape mark */
async function anyShapeMark(tx: DbConnection | DbTransaction) {
    if (!(await hasShapeRecipes(tx))) return false;
    const row = await tx
        .select({ id: recipes.id })
        .from(recipes)
        .limit(1)
        .get();
    return row !== undefined;
}

/** A rider's link as an edit found it: whose, and over which counts */
export interface TurnLinkBefore {
    readonly linkId: number;
    readonly routeId: number;
    readonly shapeKey: number;
    readonly marcherId: number | null;
    readonly start: number | null;
    readonly end: number | null;
}

/** Every rider's link, with who walks its lane and over which counts */
async function turnLinksNow(
    tx: DbConnection | DbTransaction,
): Promise<TurnLinkBefore[]> {
    const L = schema.timeline_lanes;
    const T = schema.timeline_transitions;
    const A = schema.timeline_assignments;
    const rows = await tx
        .select({
            linkId: S.id,
            routeId: S.route_id,
            shapeKey: sql<number>`json_extract(${S.data}, '$.shapeKey')`,
            marcherId: sql<
                number | null
            >`(SELECT min(${A.marcher_id}) FROM ${A} WHERE ${A.transition_id} = ${L.transition_id} AND ${A.slot_index} = ${L.slot_index})`,
            start: T.start_beat,
            end: T.end_beat,
        })
        .from(S)
        .leftJoin(L, eq(L.route_id, S.route_id))
        .leftJoin(T, eq(T.id, L.transition_id))
        .where(and(eq(S.kind, "recipe"), isRiderLinkSql(S.data)))
        .all();
    return rows.map((r) => ({
        ...r,
        shapeKey: Number(r.shapeKey),
        marcherId: r.marcherId === null ? null : Number(r.marcherId),
    }));
}

/**
 * The riders' links before an edit, for its report (`transactionWithHistory` reads them before
 * the edit runs), or null in a show with no shape marks
 */
export async function readTurnLinksBefore(
    tx: DbTransaction,
): Promise<TurnLinkBefore[] | null> {
    if (!(await anyShapeMark(tx))) return null;
    return turnLinksNow(tx);
}

/**
 * The links of `before` that the edit's own writes took away and the pass didn't lay again for the
 * same member and counts, and didn't end itself (`endedIds`): `unlinked` when the lane stays,
 * `removed` when it went
 */
async function linksTheEditEnded(
    tx: DbTransaction,
    before: readonly TurnLinkBefore[],
    endedIds: ReadonlySet<number>,
): Promise<(EndedTurnLink & { readonly linkId: number })[]> {
    const now = await turnLinksNow(tx);
    const kept = new Set(now.map((link) => link.linkId));
    const endedByPass = endedIds;
    const gone = before.filter(
        (link) =>
            !kept.has(link.linkId) &&
            !endedByPass.has(link.linkId) &&
            !now.some(
                (n) =>
                    n.shapeKey === link.shapeKey &&
                    n.marcherId === link.marcherId &&
                    (link.start === null ||
                        link.end === null ||
                        n.start === null ||
                        n.end === null ||
                        (n.start < link.end && n.end > link.start)),
            ),
    );
    if (gone.length === 0) return [];
    const L = schema.timeline_lanes;
    const laned = new Set(
        (
            await tx
                .select({ route: L.route_id })
                .from(L)
                .where(
                    inArray(
                        L.route_id,
                        gone.map((link) => link.routeId),
                    ),
                )
                .all()
        ).map((row) => row.route),
    );
    return gone.map((link) => ({
        linkId: link.linkId,
        shapeKey: link.shapeKey,
        marcherId: link.marcherId,
        reason: laned.has(link.routeId) ? "unlinked" : "removed",
    }));
}

/**
 * What the turn pass did so far in an edit, which runs it twice (`transactionWithHistory`): the
 * last change-log row before the first pass (what the edit itself wrote), and the links it
 * reported ended
 */
interface PassesSoFar {
    editUpTo: number | null;
    readonly ended: Set<number>;
}

const passes = new WeakMap<DbTransaction, PassesSoFar>();

const passesIn = (tx: DbTransaction): PassesSoFar => {
    let done = passes.get(tx);
    if (!done) {
        done = { editUpTo: null, ended: new Set() };
        passes.set(tx, done);
    }
    return done;
};

/**
 * Keeps every turning move true after an edit (see the module comment). Returns what it did, or
 * null when no shape needed it.
 */
export async function keepShapeTurnsTrueInTransaction(
    tx: DbTransaction,
    /** The riders' links before the edit (`readTurnLinksBefore`), to report those it took away */
    before: readonly TurnLinkBefore[] | null = null,
): Promise<ShapeTurnReport | null> {
    return await reportedPass(tx, before, false);
}

/**
 * **The turn pass again, after the walk upkeep** (`transactionWithHistory`; bean council D3,
 * #1208). The walk upkeep runs after the turns, and what it writes is what turns ride from: a
 * walk's end spots moved with it, and the walk's own end mark saved again as the shape it goes
 * round now (`followEndMarksInTransaction`). So when it wrote anything the pass runs once more,
 * from the rows as they now stand, and its report joins `first`'s.
 *
 * Inserted marks already took their share of a turn in the first pass, so they aren't shared
 * again, and only the stops the edit itself wrote are its own: not those the first pass carried
 * onto turns, nor the end spots the walks moved. It runs once: it writes
 * only riders' routes, lanes and links and the stops between two of a turn's rides, none of which
 * a walk reads (a walk's move has a lane of its own, which no turn rides, and it starts from its
 * shape's spots), so the walks stay true and nothing asks for a third pass.
 */
export async function keepShapeTurnsTrueAfterWalksInTransaction(
    tx: DbTransaction,
    first: ShapeTurnReport | null,
    before: readonly TurnLinkBefore[] | null = null,
): Promise<ShapeTurnReport | null> {
    const again = await reportedPass(tx, before, true);
    if (!first || !again) return first ?? again;
    return {
        shapes: [...new Set([...first.shapes, ...again.shapes])],
        written: first.written + again.written,
        removed: first.removed + again.removed,
        unlinked: first.unlinked + again.unlinked,
        ended: [...first.ended, ...again.ended],
    };
}

/** One turn pass, reported (see `keepShapeTurnsTrueInTransaction`); `again` after the walks */
async function reportedPass(
    tx: DbTransaction,
    before: readonly TurnLinkBefore[] | null,
    again: boolean,
): Promise<ShapeTurnReport | null> {
    const done = passesIn(tx);
    const pass = await keepTurnsTrue(tx, again);
    for (const id of pass?.endedIds ?? []) done.ended.add(id);
    if (!before?.length) return pass?.report ?? null;
    // A link the pass ended with no walker on its lane is whoever walked it before the edit
    // (the commit check refuses a rider's route nobody walks, so this is only a backstop)
    const walkedBy = new Map(
        before.map((link) => [link.linkId, link.marcherId]),
    );
    const report = pass && {
        ...pass.report,
        ended: pass.report.ended.map((link, i) =>
            link.marcherId !== null
                ? link
                : {
                      ...link,
                      marcherId: walkedBy.get(pass.endedIds[i]!) ?? null,
                  },
        ),
    };
    // Each link the edit's writes took away, once over both passes
    const ended = (await linksTheEditEnded(tx, before, done.ended)).map(
        ({ linkId, ...link }) => {
            done.ended.add(linkId);
            return link;
        },
    );
    if (ended.length === 0) return report;
    return report
        ? { ...report, ended: [...report.ended, ...ended] }
        : {
              shapes: [],
              written: 0,
              removed: 0,
              unlinked: 0,
              ended,
          };
}

/**
 * The pass itself (see `keepShapeTurnsTrueInTransaction`), with the ids of the links it ended.
 * `again`: run again after the walks, where inserted marks aren't shared again and only the stops
 * the edit wrote before the first pass are its own.
 */
async function keepTurnsTrue(
    tx: DbTransaction,
    again: boolean,
): Promise<{ report: ShapeTurnReport; endedIds: number[] } | null> {
    // A show with no shape marks reads nothing more
    if (!(await anyShapeMark(tx))) return null;
    const done = passesIn(tx);
    if (!again) {
        const log = schema.timeline_change_log;
        const last = await tx
            .select({ seq: max(log.seq) })
            .from(log)
            .get();
        done.editUpTo = last?.seq ?? null;
    }
    const edited = shapeMarksEditedIn(tx);
    const changed = await marchersWithChangedMoves(tx);
    const keys = [
        ...new Set([...edited, ...(await shapesListing(tx, changed))]),
    ];
    if (keys.length === 0) return null;
    const links = await blendLinksOf(tx, keys);
    const linked = new Set(links.map((link) => link.shapeKey));
    const scope = keys.filter((key) => edited.has(key) || linked.has(key));
    if (scope.length === 0) return null;
    // The pass resolves the moves, which only a complete edit can be (a slot with no spot, a row
    // past its slot count): an edit that breaks them is refused here as the commit would refuse it
    await assertNoTimelineCommitViolationsInTransaction(tx);
    const marks = await marksOf(tx, scope);
    if (!again) await shareTurnsWithInsertedMarks(tx, marks);
    const plan = await planTurns(
        tx,
        scope,
        edited,
        marks,
        links,
        undefined,
        await stopsWrittenIn(tx, again ? done.editUpTo : null),
    );
    return {
        report: await applyTurns(tx, plan),
        endedIds: plan.end.map(({ link }) => link.linkId),
    };
}

/** The shape marks and turns as they stand, to compare with after an edit (the fuzzer's) */
export interface ShapeTurnState {
    /** The turning pairs that have a rider's link, each with the members whose links they are */
    readonly turning: ReadonlyMap<string, ReadonlySet<number>>;
    /** Each shape's marks */
    readonly marks: ReadonlyMap<number, readonly TurnMark[]>;
}

/** Every shape with a mark or a rider's link, and their marks and links */
async function everyTurn(db: DbConnection | DbTransaction) {
    const marked = await db
        .selectDistinct({ key: recipes.shape_key })
        .from(recipes)
        .all();
    const linked = await db
        .selectDistinct({
            key: sql<number>`json_extract(${S.data}, '$.shapeKey')`,
        })
        .from(S)
        .where(and(eq(S.kind, "recipe"), isRiderLinkSql(S.data)))
        .all();
    const keys = [...new Set([...marked, ...linked].map((k) => Number(k.key)))];
    return {
        keys,
        marks: await marksOf(db, keys),
        links: await blendLinksOf(db, keys),
    };
}

/** The shape marks and turns of the show (see {@link ShapeTurnState}). Writes nothing. */
export async function shapeTurnState(
    db: DbConnection | DbTransaction,
): Promise<ShapeTurnState> {
    if (!(await anyShapeMark(db)))
        return { turning: new Map(), marks: new Map() };
    const { marks } = await everyTurn(db);
    const links = await turnLinksNow(db);
    const turning = new Map<string, Set<number>>();
    for (const pair of turningPairs(marks))
        for (const link of links) {
            if (!linkIn(link, pair) || link.marcherId === null) continue;
            const riders = turning.get(pairId(pair));
            if (riders) riders.add(link.marcherId);
            else turning.set(pairId(pair), new Set([link.marcherId]));
        }
    return { turning, marks };
}

/**
 * "Turns are true" (the history fuzzer's invariant): what a pass over every shape would change,
 * which is nothing when each turn's riders, routes and links are as its marks and riders' moves
 * say. Given `before`, the state before an edit, the pass also lays every pair of a shape whose
 * marks the edit changed (not counting members deleted with their marchers), and lays again each
 * member that rode a pair before it, so a turn whose riders' links all went is caught. A member an
 * edit to moves made able to ride still needn't start (D5). Writes nothing.
 */
export async function shapeTurnsOutOfTrue(
    db: DbConnection | DbTransaction,
    before?: ShapeTurnState,
): Promise<{ lay: number; end: number }> {
    if (!(await anyShapeMark(db))) return { lay: 0, end: 0 };
    const { keys, marks, links } = await everyTurn(db);
    // A member deleted with its marcher isn't an edit to the marks (D5: it starts no turn)
    const alive = new Set(
        (
            await db
                .select({ id: schema.marchers.id })
                .from(schema.marchers)
                .all()
        ).map((m) => m.id),
    );
    const asEdited = (list: readonly TurnMark[] | undefined) =>
        list &&
        JSON.stringify(
            list.map((mark) => ({
                ...mark,
                members: mark.members.filter((m) => alive.has(m.marcherId)),
            })),
        );
    const edited = new Set(
        before
            ? keys.filter(
                  (key) =>
                      asEdited(before.marks.get(key)) !==
                      asEdited(marks.get(key)),
              )
            : [],
    );
    const plan = await planTurns(
        db,
        keys,
        edited,
        marks,
        links,
        before?.turning,
    );
    return {
        lay: plan.lay.length + plan.stops.length,
        end: plan.end.length,
    };
}

/**
 * Ungrouping keeps the turn (owner taste call 4, D4): whether the shape has an ungrouped mark at
 * either end of the move the link's lane is on, as an Ungroup on the shape's page leaves
 */
function ungroupedAround(
    link: BlendLink,
    marks: ReadonlyMap<number, TurnMark[]>,
): boolean {
    if (link.start === null || link.end === null) return false;
    const list = marks.get(link.shapeKey) ?? [];
    const before = [...list]
        .reverse()
        .find((m) => m.beat <= link.start! + 1e-9);
    const after = list.find((m) => m.beat >= link.end! - 1e-9);
    return (
        before?.kind === UNGROUPED_RECIPE_KIND ||
        after?.kind === UNGROUPED_RECIPE_KIND
    );
}
