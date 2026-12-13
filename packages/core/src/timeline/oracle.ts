// cspell:ignore lerp NONFOUNDING
/**
 * Reference oracle: an uncached, spec-literal implementation of section 8
 * (R-1 to R-14) with the section 8.9 diagnostics. Ported from
 * `docs/timeline/ref/oracle.mjs`.
 *
 * FOR TESTS AND SMALL SHOWS ONLY. It is deliberately naive and recursive:
 * an origin is computed by evaluating the previous span, so a long chain of
 * spans recurses that deep, and nothing is cached across calls except the
 * structural memos (flattening and FTL entries), which are pure. Production
 * code uses the cached resolver instead. Exposed from the package root only
 * as `createTimelineOracleForTesting`.
 */
import {
    adjustDiagnostics,
    classifySpan,
    clamp01,
    ftlDestPath,
    ftlDestination,
    destinationsOf,
    flatten,
    groupSchedule,
    lerp,
    makeTrail,
    makeAlongTrail,
    alongEnds,
    alongPoint,
    resolveAdjust,
    walkedPoint,
    type LaneWalk,
} from "./geom";
import { exactWalker } from "./exactPath";
import type {
    AssignmentRow,
    Beat,
    Diagnostic,
    FlatSpan,
    FtlEntryInfo,
    FtlTrail,
    OrderSource,
    RouteFrame,
    SpanInfo,
    SpanKind,
    TimelineSnapshot,
    TransitionRow,
    XY,
} from "./types";

// ---------------------------------------------------------------------------
// R-21 frames, written independently of `frame.ts`: the frame's linear part as one 2×2 matrix
// built by plain matrix products, and pull through the general 2×2 inverse.
// ---------------------------------------------------------------------------

/** A 2×2 matrix `[a, b, c, d]` acting as `[a b; c d]`. */
type M2 = readonly [number, number, number, number];

const mul2 = (X: M2, Y: M2): M2 => [
    X[0] * Y[0] + X[1] * Y[2],
    X[0] * Y[1] + X[1] * Y[3],
    X[2] * Y[0] + X[3] * Y[2],
    X[2] * Y[1] + X[3] * Y[3],
];
const rot2 = (a: number): M2 => [
    Math.cos(a),
    -Math.sin(a),
    Math.sin(a),
    Math.cos(a),
];
const apply2 = (X: M2, v: XY): XY => [
    X[0] * v[0] + X[1] * v[1],
    X[2] * v[0] + X[3] * v[1],
];

/** R-21: the frame's linear part at progress `p`: R(turn·p)·R(axis)·S(p)·R(−axis). */
function frameMatrix(f: RouteFrame, p: number): M2 {
    const k = f.scale ?? [1, 1];
    const axis = f.axis ?? 0;
    const S: M2 = [1 + (k[0] - 1) * p, 0, 0, 1 + (k[1] - 1) * p];
    return mul2(rot2(f.turn * p), mul2(rot2(axis), mul2(S, rot2(-axis))));
}

/** R-21: `push(p, x)`; `x` itself for `p <= 0`. */
function oraclePush(f: RouteFrame, p: number, x: XY): XY {
    if (p <= 0) return x;
    const v = apply2(frameMatrix(f, p), [x[0] - f.at[0], x[1] - f.at[1]]);
    return [
        f.at[0] + (f.to[0] - f.at[0]) * p + v[0],
        f.at[1] + (f.to[1] - f.at[1]) * p + v[1],
    ];
}

/** R-21: `pull(y)`, solving `push(1, x) = y` for `x` by the 2×2 inverse. */
function oraclePull(f: RouteFrame, y: XY): XY {
    const [a, b, c, d] = frameMatrix(f, 1);
    const det = a * d - b * c;
    const inv: M2 = [d / det, -b / det, -c / det, a / det];
    const v = apply2(inv, [y[0] - f.to[0], y[1] - f.to[1]]);
    return [f.at[0] + v[0], f.at[1] + v[1]];
}

/** A flattened span tagged with its marcher and its index in that marcher's list. */
export interface OracleSpan extends FlatSpan<AssignmentRow> {
    m: number;
    k: number;
}

/** The oracle's internal FTL entry: {@link FtlEntryInfo} plus the trail and a target map. */
export interface OracleFtlEntry {
    members: number[];
    source: OrderSource;
    trail: FtlTrail;
    startDist: number[];
    endDist: number[];
    target: Map<number, XY>;
    /** R-13″: set when the ends are along the way */
    along?: { turn: XY[]; straight: number[] };
    /** R-21: the trail route's frame, and the members' targets pulled into the start pose */
    frame?: { frame: RouteFrame; target: Map<number, XY> };
}

export interface Oracle {
    /** R-2: the marcher's spans, the same objects on every call. */
    spans(marcherId: number): OracleSpan[];
    /** R-3 */
    kind(span: OracleSpan): SpanKind;
    /** Position at beat `b`, evaluated with `span` (R-5 to R-12). */
    evalSpan(span: OracleSpan, b: Beat): XY;
    /** R-9, R-12, in the public shape of spec 10.1. */
    ftlEntry(transitionId: number): FtlEntryInfo;
    /** The full internal entry, including the trail. */
    ftlEntryRaw(transitionId: number): OracleFtlEntry;
    positionAt(marcherId: number, beat: Beat): XY;
    /** Spans in the public shape of spec 10.1. */
    spanInfos(marcherId: number): SpanInfo[];
    /** Section 8.9, for the whole show. */
    diagnostics(): Diagnostic[];
}

export function createOracle(db: TimelineSnapshot): Oracle {
    const T = (id: number): TransitionRow => {
        const t = db.transitions[id];
        if (!t) throw new Error(`transition ${id} not found`);
        return t;
    };
    const spanCache = new Map<number, OracleSpan[]>(); // structural memo only: flatten is pure
    const spans = (m: number): OracleSpan[] => {
        let s = spanCache.get(m);
        if (!s) {
            s = flatten(db.assignments.filter((r) => r.marcher === m)).map(
                (sp, k) => ({ ...sp, m, k }),
            );
            spanCache.set(m, s);
        }
        return s;
    };
    const home = (m: number): XY => {
        const x = db.marchers.find((mm) => mm.id === m);
        if (!x) throw new Error(`marcher ${m} not found`);
        return x.home;
    };

    // R-3
    const kind = (sp: OracleSpan): SpanKind =>
        classifySpan(sp, spans(sp.m), (id) => T(id).start);

    // R-4
    const oMemo = new Map<OracleSpan, XY>();
    const origin = (sp: OracleSpan): XY => {
        let o = oMemo.get(sp);
        if (!o) {
            o =
                sp.k === 0
                    ? home(sp.m)
                    : evalSpan(spans(sp.m)[sp.k - 1]!, sp.start);
            oMemo.set(sp, o);
        }
        return o;
    };

    function evalSpan(sp: OracleSpan, b: Beat): XY {
        if (!sp.row) return origin(sp); // R-6
        const t = T(sp.row.transition);
        if (t.style === "follow_the_leader" && kind(sp) === "founding") {
            // R-10
            const e = ftlEntryRaw(t.id);
            const q = e.members.indexOf(sp.m);
            const p = clamp01((b - t.start) / (t.end - t.start));
            if (p <= 0) return origin(sp); // endpoints exact (8.10)
            if (p >= 1) return e.target.get(sp.m)!;
            const inner: XY = e.along
                ? alongPoint(
                      e.trail,
                      e.startDist[q]!,
                      e.endDist[q]!,
                      e.along.turn[q]!,
                      e.along.straight[q]!,
                      (e.frame?.target ?? e.target).get(sp.m)!,
                      p,
                  )
                : e.trail.at(
                      e.startDist[q]! + (e.endDist[q]! - e.startDist[q]!) * p,
                  );
            // R-21: a trail route's frame carries the trail along
            return e.frame ? oraclePush(e.frame.frame, p, inner) : inner;
        }
        const p = clamp01((b - sp.start) / (t.end - sp.start)); // R-5
        const o = origin(sp);
        if (t.style === "follow_the_leader") {
            // R-11
            return lerp(o, ftlEntryRaw(t.id).target.get(sp.m)!, p);
        }
        const dst = destinationsOf(t)[sp.row.slot]!;
        const lane = laneAt(t.id, sp.row.slot);
        const founding = kind(sp) === "founding";
        // R-21: a founding walk on a lane whose route has a frame walks to the spot pulled into
        // the start pose, then is pushed; both ends are the spots (8.10)
        const frame = lane && founding ? laneFrame(t.id, sp.row.slot) : null;
        if (frame) {
            if (p <= 0) return o;
            if (p >= 1) return dst;
            return oraclePush(
                frame,
                p,
                walkedPoint(t, o, oraclePull(frame, dst), p, lane, true),
            );
        }
        // R-7, R-8, R-14′ (lane first)
        return walkedPoint(t, o, dst, p, lane, founding);
    }

    /** R-21: the frame of the route the lane on slot `slot` of `tid` walks, or null. */
    function laneFrame(tid: number, slot: number): RouteFrame | null {
        for (const l of Object.values(db.lanes ?? {}))
            if (l.transition === tid && l.slot === slot)
                return db.routes?.[l.route]?.geometry.frame ?? null;
        return null;
    }

    /** R-14′: the lane on slot `slot` of `tid`, with its route, or undefined (uncached). */
    function laneAt(tid: number, slot: number): LaneWalk | undefined {
        for (const l of Object.values(db.lanes ?? {})) {
            if (l.transition !== tid || l.slot !== slot) continue;
            const r = db.routes?.[l.route];
            if (!r) throw new Error(`lane on ${tid}:${slot} has no route`);
            // an exact path (ADR 0018 step 3), walked afresh on every read
            if (r.exact)
                return {
                    route: r.geometry,
                    offset: null,
                    exact: exactWalker(r.exact),
                };
            return {
                route: r.geometry,
                offset: l.offset,
                ...(l.offset && l.adjust
                    ? {
                          adjust: resolveAdjust(
                              groupSchedule(r.geometry),
                              r.geometry.points,
                              l.adjust,
                          ),
                      }
                    : {}),
            };
        }
        return undefined;
    }

    const eMemo = new Map<number, OracleFtlEntry>();
    function ftlEntryRaw(tid: number): OracleFtlEntry {
        let e = eMemo.get(tid);
        if (!e) {
            e = buildFtlEntry(tid);
            eMemo.set(tid, e);
        }
        return e;
    }

    function buildFtlEntry(tid: number): OracleFtlEntry {
        // R-9, R-12
        const t = T(tid);
        const founding = db.marchers
            .map((mm) =>
                spans(mm.id).find(
                    (s) =>
                        s.row &&
                        s.row.transition === tid &&
                        s.start === t.start,
                ),
            )
            .filter((s): s is OracleSpan => s !== undefined);
        // R-13′: the order is the slots', whatever `order_mode` says
        const keyed: Array<[number, OracleSpan]> = founding.map((s) => [
            s.row!.slot,
            s,
        ]);
        const source: OrderSource = { kind: "slot", fallback: false };
        // R-12′: `reverse` turns the order around
        const sign = t.params?.reverse === true ? -1 : 1;
        keyed.sort((a, b) => sign * (a[0] - b[0]) || a[1].m - b[1].m);
        const members = keyed.map(([, s]) => s.m);
        const origins = keyed.map(([, s]) => origin(s));
        // R-9′: a trail route's drawn part in place of the waypoints
        const route = t.route == null ? null : db.routes?.[t.route]?.geometry;
        // R-21: a frame on the trail route; the trail is worked out to the spots pulled into the
        // start pose
        const frame = route?.frame ?? null;
        const spots = destinationsOf(t);
        const pts = frame ? spots.map((xy) => oraclePull(frame, xy)) : spots;
        // R-13′: the line through the slots' destinations; R-12′: Reverse enters it from its
        // far end
        const dest = ftlDestination(
            frame
                ? ftlDestPath({ points: pts, slots: pts.length })
                : ftlDestPath(t),
            sign < 0,
        );
        const wps = t.params?.waypoints ?? [];
        // R-13″: ends along the way (line-up, then the drawn part), no destination path
        const along = t.params?.ends === "along";
        const trail = along
            ? makeAlongTrail(origins, route)
            : makeTrail(origins, wps, dest.walked, route);
        // every row takes its own slot's destination (R-13′)
        const pointOf = keyed.map(([, s]) => s.row!.slot);
        const startDist = origins.map((_, q) => trail.cum[q]!);
        const ends = along
            ? alongEnds(
                  trail,
                  pointOf.map((j) => pts[j]!),
                  startDist,
              )
            : null;
        const endDist =
            ends?.endDist ??
            origins.map((_, q) => trail.destOffset + dest.along(pointOf[q]!));
        const target = new Map<number, XY>(
            members.map((mm, q) => [mm, spots[pointOf[q]!]!]),
        );
        db.assignments
            .filter((r) => r.transition === tid && !target.has(r.marcher))
            .sort((a, b) => a.slot - b.slot || a.marcher - b.marcher)
            .forEach((r) => target.set(r.marcher, spots[r.slot]!));
        return {
            members,
            source,
            trail,
            startDist,
            endDist,
            target,
            ...(ends
                ? { along: { turn: ends.turn, straight: ends.straight } }
                : {}),
            ...(frame
                ? {
                      frame: {
                          frame,
                          target: new Map(
                              members.map((mm, q) => [mm, pts[pointOf[q]!]!]),
                          ),
                      },
                  }
                : {}),
        };
    }

    const spanInfo = (sp: OracleSpan): SpanInfo => ({
        marcherId: sp.m,
        start: sp.start,
        end: sp.end,
        kind: kind(sp),
        assignmentId: sp.row?.id ?? null,
        assignmentEnd: sp.row?.end ?? null,
        transitionId: sp.row?.transition ?? null,
        slot: sp.row?.slot ?? null,
    });

    function diagnostics(): Diagnostic[] {
        const out: Diagnostic[] = [];
        for (const t of Object.values(db.transitions)) {
            // D-VACANT: a slot with no assignment
            const taken = new Set(
                db.assignments
                    .filter((r) => r.transition === t.id)
                    .map((r) => r.slot),
            );
            for (let k = 0; k < t.slots; k++)
                if (!taken.has(k))
                    out.push({
                        code: "D-VACANT",
                        level: "warning",
                        transitionId: t.id,
                        marcherId: null,
                        slot: k,
                        message: `Slot ${k} of transition ${t.id} has no assignment`,
                    });
            if (t.style !== "follow_the_leader")
                for (let k = 0; k < t.slots; k++) {
                    const w = laneAt(t.id, k);
                    if (w?.adjust)
                        out.push(...adjustDiagnostics(w.adjust, t.id, k));
                }
            if (t.style === "follow_the_leader") {
                const founders = db.marchers.filter((mm) =>
                    spans(mm.id).some(
                        (s) =>
                            s.row &&
                            s.row.transition === t.id &&
                            s.start === t.start,
                    ),
                );
                if (!founders.length)
                    out.push({
                        code: "D-FTL-EMPTY",
                        level: "warning",
                        transitionId: t.id,
                        marcherId: null,
                        slot: null,
                        message: `Follow-the-leader transition ${t.id} has no founding spans`,
                    });
            }
        }
        for (const mm of db.marchers)
            for (const sp of spans(mm.id)) {
                if (!sp.row) continue;
                const k = kind(sp);
                if (k !== "join" && k !== "resume") continue;
                const t = T(sp.row.transition);
                if (t.style === "follow_the_leader")
                    out.push({
                        code: "D-FTL-NONFOUNDING",
                        level: "warning",
                        transitionId: t.id,
                        marcherId: mm.id,
                        slot: sp.row.slot,
                        message: `Marcher ${mm.id} has a ${k} span in follow-the-leader transition ${t.id}`,
                    });
                else
                    out.push({
                        code: "D-REBASE",
                        level: "info",
                        transitionId: t.id,
                        marcherId: mm.id,
                        slot: sp.row.slot,
                        message: `Marcher ${mm.id} has a ${k} span in transition ${t.id}; its path was rebased`,
                    });
            }
        return out;
    }

    return {
        spans,
        kind,
        evalSpan,
        ftlEntryRaw,
        ftlEntry(tid) {
            const e = ftlEntryRaw(tid);
            return {
                transitionId: tid,
                members: [...e.members],
                orderSource: e.source,
                startDist: [...e.startDist],
                endDist: [...e.endDist],
                targets: [...e.target.entries()],
                ...(e.along ? { along: e.along } : {}),
            };
        },
        positionAt(m, b) {
            const sp = spans(m).find((s) => s.start <= b && b < s.end);
            if (!sp) throw new Error(`no span for marcher ${m} at beat ${b}`);
            return evalSpan(sp, b);
        },
        spanInfos: (m) => spans(m).map(spanInfo),
        diagnostics,
    };
}
