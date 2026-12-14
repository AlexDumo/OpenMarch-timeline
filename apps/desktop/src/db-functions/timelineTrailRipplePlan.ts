/**
 * Ripple into the next form, pathways step 9 (spec Appendix L.10, RP-3 to RP-5): the plan, pure.
 * The Follow tool's drawing and the write (`timelineTrailRipple`) both use it, so what is shown is
 * what plays once written.
 */
import {
    alongEnds,
    alongPoint,
    makeAlongTrail,
    makeTrail,
    pointsPath,
    type FtlTrail,
    type XY,
} from "@openmarch/core";
import { text, type TimelineText } from "@/timeline/timelineText";
import type { KindLoop } from "@/shapes/geometry/loop";
import {
    formWay,
    leavingOnWay,
    type FormPoint,
} from "@/shapes/geometry/formWay";
import type { RoutePointInput } from "./timelineRoutes";

/** The refusals' texts of step 9, translated where they are shown */
export const rippleRefusal = {
    /** RP-2: the members' end spots don't stand in a line, curve or arc */
    notAForm: () => text.t("timeline.refusals.trail.notAForm"),
    /** RP-2: the end spots close into a loop (a circle, a box outline: steps 10 and 11) */
    formLoop: () => text.t("timeline.refusals.trail.formLoop"),
    /** RP-2: the end spots fold back close to themselves (a sharp V, or rows through a box) */
    formFold: () => text.t("timeline.refusals.trail.formFold"),
    /** RP-2: the end spots lie on the line where it stands, so it would walk back through itself */
    formOverlap: () => text.t("timeline.refusals.trail.formOverlap"),
};

const dist = (a: XY, b: XY): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The true median: the middle value, or the mean of the two middle ones */
const median = (xs: readonly number[]): number => {
    const s = [...xs].sort((a, b) => a - b);
    const k = s.length >> 1;
    if (s.length === 0) return 0;
    return s.length % 2 ? s[k]! : (s[k - 1]! + s[k]!) / 2;
};

/** The distance from `p` to the segment `a`–`b` */
function toSegment(p: XY, a: XY, b: XY): number {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t =
        len2 > 0
            ? Math.max(
                  0,
                  Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2),
              )
            : 0;
    return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t));
}

/**
 * RP-2: why the next form can't be rippled into, or null. `spots` are the form's spots in its
 * order, one end to the other; `starts` where the line stands. With `s` the form's usual step
 * (the median of its neighbor gaps):
 *
 * - **not a form**: a step more than 2.5 times the usual one (a zigzag through scattered spots);
 * - **a loop**: the two ends within 1.5 `s` of each other and within half the form's length (the
 *   sum of its gaps), so a three-spot L or half circle isn't one (a circle, a box outline;
 *   step 10 follows outlines);
 * - **a fold**: two spots three or more apart in the order within 1.5 `s` (an order snaking
 *   through a box, or a V sharper than about 47°; step 11 snakes);
 * - **overlap**: two or more spots within a quarter `s` of the line where it stands (the form slid
 *   along the line, or the line itself): the line would walk back through itself.
 */
export function rippleFormProblem(
    spots: readonly XY[],
    starts: readonly XY[],
    { placed = false }: { placed?: boolean } = {},
): TimelineText | null {
    const n = spots.length;
    if (n < 2) return null;
    const steps = spots.slice(1).map((p, i) => dist(p, spots[i]!));
    const s = median(steps);
    // Spots stacked on one place (most of them) are no form, placed or not
    if (!(s > 0)) return rippleRefusal.notAForm();
    // A placed shape's spots are a form whatever they look like (the designer owns geometry,
    // bean council P10): its own line is walked, so a loop, a fold or a gap is no problem. Only
    // the line walking back through itself is
    if (!placed) {
        if (Math.max(...steps) > 2.5 * s) return rippleRefusal.notAForm();
        const ends = dist(spots[0]!, spots[n - 1]!);
        const length = steps.reduce((a, b) => a + b, 0);
        if (n >= 3 && ends < 1.5 * s && ends < length / 2)
            return rippleRefusal.formLoop();
        for (let i = 0; i < n; i++)
            for (let j = i + 3; j < n; j++)
                if (dist(spots[i]!, spots[j]!) < 1.5 * s)
                    return rippleRefusal.formFold();
    }
    const onLine = spots.filter((p) =>
        starts.length === 1
            ? dist(p, starts[0]!) < s / 4
            : starts
                  .slice(1)
                  .some((b, i) => toSegment(p, starts[i]!, b) < s / 4),
    ).length;
    return onLine >= 2 ? rippleRefusal.formOverlap() : null;
}

// ---------------------------------------------------------------------------
// Pure: the deal and the trail
// ---------------------------------------------------------------------------

/** The next form (RP-2): the members' end spots in the form's own order, one end to the other */
export interface RippleForm {
    /** Who stands on each spot now, in the form's order */
    readonly ids: readonly number[];
    /** The spots, in the same order */
    readonly spots: readonly XY[];
    /**
     * The placed shape the spots are, when they are exactly one shape's members on its spots where
     * the move ends and it has a line to walk (bean council P10): the line walks the shape's own
     * line onto it and is linked to its mark. The form's order is then the shape's slot order.
     * Absent or null for spots that are no placed shape: the line walks from spot to spot (R-13′).
     */
    readonly shape?: RippleShape | null;
}

/** A placed shape the next form is (`RippleForm.shape`) */
export interface RippleShape {
    /** The shape: its marks' `shape_key` */
    readonly shapeKey: number;
    /** Its mark's kind where the move ends, and how many spots it has */
    readonly kind: string;
    readonly n: number;
    /**
     * A loop (a circle, a box in Outline, a closed line, arc or curve), entered at any of its spots;
     * else an open line, curve or arc, entered at either end
     */
    readonly closed: boolean;
    /** Its own line from slot 0's spot (`ToolKind.loop` or `ToolKind.openLine`) */
    readonly line: KindLoop;
    /** The shape's slot of each of the form's spots, in the form's order */
    readonly slots: readonly number[];
}

/** Where a ripple onto a placed shape walks it (`RipplePlan.onto`): what its link says */
export interface RippleOnto {
    /** The shape's slot the line enters on (the tail's) and the one the leader ends on */
    readonly from: number;
    readonly to: number;
    /** Round the shape in its slot order (1) or against it (−1) */
    readonly way: 1 | -1;
    /** The way along the shape: the entrance's spot, then each leg to the leader's (`formWay`) */
    readonly form: readonly FormPoint[];
    /**
     * The route's points as written: the connector's drawn points (`drawn` of them, one drawn on
     * the entrance left out), then `form`
     */
    readonly route: readonly RoutePointInput[];
    readonly drawn: number;
}

/** What a ripple does (AP-T12), worked out before anything is written */
export interface RipplePlan {
    /** The trail as the resolver walks it: the line-up, the connector, then the next form */
    trail: FtlTrail;
    /** Each member's start along the trail (`startDist`), tail first */
    startDist: number[];
    /** Each member's end along the trail (`endDist`, R-13′) */
    endDist: number[];
    /** The spot each member of the line takes, tail first: the form from the entrance (RP-3) */
    spots: XY[];
    /** Whose spot each member of the line takes, tail first (who stands there now) */
    takes: number[];
    /** The marcher whose spot is the entrance now (the form's end the line enters, RP-4) */
    entrance: number;
    /** The connector's length: the leader's start, through the drawn points, to the entrance */
    connector: number;
    /**
     * Where the leader reaches the form, as a share of the move (0 to 1, RP-5); null when the
     * leader doesn't move
     */
    arrival: number | null;
    /**
     * Onto a placed shape (bean council P10): the way along it, written after the connector's
     * points with the members' ends along the way (R-13″), and what the link says. Absent for a
     * form that's no placed shape.
     */
    onto?: RippleOnto;
    /**
     * Onto a placed shape, R-13″'s ends: where each leaves the way (`turn`) and how far it then
     * walks straight to its spot (`straight`, none when its spot is on the way). Absent otherwise.
     */
    along?: { turn: XY[]; straight: number[] };
}

/**
 * RP-4: the end of `form` the line enters, as the marcher standing on it now. `enter`, when it is
 * one of the form's two ends, wins (a finish on its spot); else the end nearer `at` (where the
 * drawing arrives), ties to the form's first.
 */
export function rippleEntrance(
    form: RippleForm,
    at: XY,
    enter?: number | null,
): number {
    const first = form.ids[0]!;
    const last = form.ids[form.ids.length - 1]!;
    if (enter === first || enter === last) return enter;
    const toLast = dist(at, form.spots[form.spots.length - 1]!);
    return toLast < dist(at, form.spots[0]!) ? last : first;
}

/**
 * AP-T12's deal and trail for the line `starts` (tail first, the leader last) into `form`, with
 * the drawn `points` (the connector's corners, in walking order from the leader; none for a
 * straight connector). `enter` picks the entrance (RP-4) when it is one of the form's ends.
 *
 * The trail is the resolver's own (`makeTrail`, R-9′): the line-up, `W = walk(leader's start,
 * points, entrance)` with the route's `from` the leader's start and `to` the entrance, then the
 * line through the dealt spots (R-13′, `pointsPath`). So the drawing is what plays once written.
 */
export function planRipple(
    starts: readonly XY[],
    form: RippleForm,
    points: readonly RoutePointInput[],
    enter?: number | null,
): RipplePlan {
    const m = starts.length;
    if (form.ids.length !== m)
        throw new Error("a ripple deals one spot to each member of the line");
    if (form.shape) {
        const onto = planOnto(starts, form, form.shape, points, enter);
        if (onto) return onto;
    }
    const leader = starts[m - 1]!;
    const arrive = points.at(-1)?.at ?? leader;
    const entrance = rippleEntrance(form, arrive, enter);
    const fromFirst = entrance === form.ids[0];
    const takes = fromFirst ? [...form.ids] : [...form.ids].reverse();
    const spots = (fromFirst ? [...form.spots] : [...form.spots].reverse()).map(
        (p): XY => [p[0], p[1]],
    );
    const path = pointsPath(spots);
    const trail = makeTrail(starts, [], path, {
        from: [leader[0], leader[1]],
        to: spots[0]!,
        points: points.map((p) => ({
            at: [p.at[0], p.at[1]],
            ...(p.tension === undefined ? {} : { tension: p.tension }),
            ...(p.bulge === undefined ? {} : { bulge: p.bulge }),
        })),
    });
    const startDist = starts.map((_, q) => trail.cum[q]!);
    const endDist = spots.map((_, q) => trail.destOffset + path.stops![q]!);
    const lead = endDist[m - 1]! - startDist[m - 1]!;
    return {
        trail,
        startDist,
        endDist,
        spots,
        takes,
        entrance,
        connector: trail.destOffset - startDist[m - 1]!,
        arrival:
            lead > 0
                ? Math.min(1, (trail.destOffset - startDist[m - 1]!) / lead)
                : null,
    };
}

/**
 * Onto a placed shape (bean council P10, K16, K22): the entrance's index in `form` and which way
 * round the line deals from it. An open line is entered at either end, as any form is (RP-4). A
 * loop is entered at the spot `enter` stands on when it's one of the form's (a finish on it), else
 * at the spot nearest `at` (where the drawing arrives), ties to the first; and dealt the way round
 * that carries on the way the line arrives, from `at` to the entrance, more nearly: the way the
 * shape's own line leaves the entrance in slot order or against it (`leavingOnWay`), whoever
 * stands next, so two members on a loop with empty spots go the way the drawing heads. Arriving
 * head on, it goes in slot order.
 */
export function ontoEntrance(
    form: RippleForm,
    shape: RippleShape,
    at: XY,
    enter?: number | null,
): { index: number; way: 1 | -1 } {
    const m = form.ids.length;
    if (!shape.closed) {
        const index =
            rippleEntrance(form, at, enter) === form.ids[0] ? 0 : m - 1;
        return { index, way: index === 0 ? 1 : -1 };
    }
    let index = enter == null ? -1 : form.ids.indexOf(enter);
    if (index < 0) {
        index = 0;
        form.spots.forEach((p, i) => {
            if (dist(p, at) < dist(form.spots[index]!, at)) index = i;
        });
    }
    const here = form.spots[index]!;
    const heading = [here[0] - at[0], here[1] - at[1]] as const;
    const toward = (way: 1 | -1) => {
        const d = leavingOnWay(shape.line, true, shape.slots[index]!, way);
        const length = d ? Math.hypot(d.x, d.y) : 0;
        return d && length > 0
            ? (heading[0] * d.x + heading[1] * d.y) / length
            : 0;
    };
    return { index, way: toward(-1) > toward(1) + 1e-9 ? -1 : 1 };
}

/**
 * Ripple in onto the placed shape `shape` (bean council P10): the line enters at the entrance
 * (`ontoEntrance`) and the shape's spots are dealt from it the way it goes round, in trail order,
 * the tail on the entrance and the leader furthest on. The way is the resolver's along-way
 * (R-13″, `makeAlongTrail`): the line-up, the connector's drawn points, then the shape's own line
 * from the entrance to the leader's spot (`formWay`), so each member's end, its spot projected on
 * the way, is its spot: nobody walks a chord. Null when the shape's line can't be walked that way.
 */
function planOnto(
    starts: readonly XY[],
    form: RippleForm,
    shape: RippleShape,
    points: readonly RoutePointInput[],
    enter?: number | null,
): RipplePlan | null {
    const m = starts.length;
    const leader = starts[m - 1]!;
    const arrive = points.at(-1)?.at ?? leader;
    const { index, way } = ontoEntrance(form, shape, arrive, enter);
    const order = Array.from({ length: m }, (_, q) =>
        shape.closed ? (((index + q * way) % m) + m) % m : index + q * way,
    );
    const from = shape.slots[order[0]!]!;
    const to = shape.slots[order[m - 1]!]!;
    const along = formWay(shape.line, shape.closed, from, to, way);
    if (!along) return null;
    const takes = order.map((k) => form.ids[k]!);
    const spots = order.map((k): XY => [form.spots[k]![0], form.spots[k]![1]]);
    // A connector drawn right up to the entrance ends on the shape's line: its last point goes,
    // its bend kept on the leg into the entrance
    const last = points.at(-1);
    const onEntrance =
        last && dist(last.at, along[0]!.at) < 1e-9 ? last : undefined;
    const connector = onEntrance ? points.slice(0, -1) : points;
    const entrance: FormPoint = onEntrance?.bulge
        ? { at: along[0]!.at, bulge: onEntrance.bulge }
        : along[0]!;
    const formPoints = [entrance, ...along.slice(1)];
    const route: RoutePointInput[] = [
        ...connector,
        ...formPoints.map(
            (p): RoutePointInput => ({
                at: [p.at[0], p.at[1]],
                ...(p.bulge === undefined ? {} : { bulge: p.bulge }),
            }),
        ),
    ];
    const trail = makeAlongTrail(starts, {
        from: [leader[0], leader[1]],
        to: formPoints.at(-1)!.at,
        points: route.map((p) => ({
            at: [p.at[0], p.at[1]],
            ...(p.tension === undefined ? {} : { tension: p.tension }),
            ...(p.bulge === undefined ? {} : { bulge: p.bulge }),
        })),
    });
    const startDist = starts.map((_, q) => trail.cum[q]!);
    const { endDist, turn, straight } = alongEnds(trail, spots, startDist);
    const lead = endDist[m - 1]! - startDist[m - 1]!;
    const reach = Math.max(0, endDist[0]! - startDist[m - 1]!);
    return {
        trail,
        startDist,
        endDist,
        spots,
        takes,
        entrance: takes[0]!,
        connector: reach,
        arrival: lead > 0 ? Math.min(1, reach / lead) : null,
        onto: {
            from,
            to,
            way,
            form: formPoints,
            route,
            drawn: connector.length,
        },
        along: { turn, straight },
    };
}

/** Samples per spot the drawing shows a shape's own line with (`rippleOntoLine`) */
const ONTO_SAMPLES_PER_SPOT = 16;

/**
 * Onto a placed shape: the way along it the line walks, from the entrance to the leader's spot, as
 * a polyline fine enough to draw a circle's arcs round (the drawing's line through the dealt spots,
 * in place of R-13′'s chords). Null for a plan that isn't onto a shape.
 */
export function rippleOntoLine(plan: RipplePlan): XY[] | null {
    if (!plan.onto) return null;
    const m = plan.spots.length;
    const a = plan.endDist[0]!;
    const b = plan.endDist[m - 1]!;
    const n = Math.min(512, Math.max(2, ONTO_SAMPLES_PER_SPOT * m));
    return Array.from({ length: n + 1 }, (_, i) =>
        plan.trail.at(a + ((b - a) * i) / n),
    );
}

/**
 * The route points a ripple writes (AP-T12): the connector's drawn `points`, and onto a placed
 * shape the way along it after them (`RippleOnto.route`)
 */
export const rippleRoutePoints = (
    plan: RipplePlan,
    points: readonly RoutePointInput[],
): RoutePointInput[] => (plan.onto ? [...plan.onto.route] : [...points]);

/**
 * Where each member of the line (tail first) is at progress `p` of the move (0 to 1): R-10 on the
 * plan's trail, each at its own constant speed, ends exact; onto a placed shape R-13″'s, along the
 * way and then straight to its spot. For the drawing's ▶ Preview.
 */
export function ripplePreview(plan: RipplePlan, p: number): XY[] {
    return plan.spots.map((spot, q) => {
        if (p <= 0) return plan.trail.at(plan.startDist[q]!);
        if (p >= 1) return spot;
        const a = plan.startDist[q]!;
        if (plan.along)
            return alongPoint(
                plan.trail,
                a,
                plan.endDist[q]!,
                plan.along.turn[q]!,
                plan.along.straight[q]!,
                spot,
                p,
            );
        return plan.trail.at(a + (plan.endDist[q]! - a) * p);
    });
}

/**
 * RP-5's readout: the count the leader reaches the form on, from the move's start, to the nearest
 * half count. Null when it doesn't move.
 */
export function rippleArrivalCount(
    plan: RipplePlan,
    counts: number,
): number | null {
    if (plan.arrival === null || !(counts > 0)) return null;
    return Math.round(plan.arrival * counts * 2) / 2;
}
