/**
 * TEMPORARY (see ../README.md). What the scrub page shows, as its query
 * string says it, and the Horn/Equipment event that plays it: the same
 * event a Position cue makes in a show (`hornChannel.ts`), so the page
 * bakes and plays the rows a show would.
 */
import {
    GUARD_FAMILIES,
    guardMoveById,
    holdOf,
    isHoldState,
    type GuardFamilyId,
    type HoldRef,
} from "@/view3d/core/guard";
import { airBucket, G } from "@/view3d/core/guard/arc";
import { frameOf } from "@/view3d/core/guard/frame";
import type { GuardMove } from "@/view3d/core/guard/move";
import { balancePoint } from "@/view3d/core/guard/pose";
import {
    airCounts,
    moveSpan,
    playedLength,
    sampleMove,
    type MoveSample,
} from "@/view3d/core/guard/sample";
import { HOLD_STATES, hold, type Hold } from "@/view3d/core/instruments/holds";
import type { HornEvent } from "@/view3d/core/marchers/hornChannel";

export const FEET = ["stand", "inPlace", "forward"] as const;
export type Feet = (typeof FEET)[number];
export const VIEWS = ["both", "front", "side"] as const;
export type View = (typeof VIEWS)[number];
export const ZOOMS = ["fit", "close"] as const;
/** What the views frame: the whole move from the ground up, or the hands' height. */
export type Zoom = (typeof ZOOMS)[number];
/** The slider's steps, counts. */
export const STEPS = [0.5, 0.25] as const;

export interface ScrubState {
    piece: GuardFamilyId;
    /** A move's id ("rifle.toss1") or a position ("rifle.vertical", "up"). */
    move: string;
    /** The position underneath a move; the position a change starts in. */
    from: HoldRef;
    /**
     * The position a move settles into, when another arrives as its cue
     * ends; null for the one underneath. Ignored for a change of position.
     */
    to: HoldRef | null;
    /** Counts: a move's cue length, or how long a change of position takes. */
    length: number;
    bpm: number;
    /** Counts from the first click; negative in a move's prep. */
    t: number;
    view: View;
    feet: Feet;
    step: number;
    zoom: Zoom;
}

/** The count clock of the first click: even, so the feet start a cycle on it. */
export const BASE_COUNT = 8;
/** An 8-to-5 step, meters. */
export const STEP_M = 0.5715;
export const FT = 0.3048;

export const PIECES = Object.keys(GUARD_FAMILIES) as GuardFamilyId[];

/**
 * `ref` by the horn state that is the same hold, if one is: the rifle's
 * right flat is its "up". As `familyRef` in `equipmentSpans.ts` names a
 * show's events, so the page's rows have the names a show's do.
 */
export function showRef(piece: GuardFamilyId, ref: HoldRef): HoldRef {
    if (isHoldState(ref)) return ref;
    const h = holdOf(piece, ref);
    return HOLD_STATES.find((s) => hold(piece, s) === h) ?? ref;
}

/** The moves of `piece`, from the registry. */
export const movesOf = (piece: GuardFamilyId): string[] =>
    Object.keys(GUARD_FAMILIES[piece].moves);

/**
 * The positions of `piece`: the registry's, then the horn states that
 * aren't one of them under another name.
 */
export function positionsOf(piece: GuardFamilyId): HoldRef[] {
    const ids = Object.keys(GUARD_FAMILIES[piece].positions) as HoldRef[];
    const named = new Set(ids.map((id) => showRef(piece, id)));
    return [...ids, ...HOLD_STATES.filter((s) => !named.has(s))];
}

const pick = <T extends string>(
    all: readonly T[],
    v: string | null,
    d: T,
): T => (all.includes(v as T) ? (v as T) : d);
const numberOr = (v: string | null, d: number, min: number, max: number) => {
    const n = v === null || v === "" ? NaN : Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

/** The state a query string names; anything missing or unknown takes its default. */
export function parseState(search: string): ScrubState {
    const q = new URLSearchParams(search);
    const piece = pick(PIECES, q.get("piece"), "rifle");
    const positions = positionsOf(piece);
    const moves = movesOf(piece);
    const move = pick(
        [...moves, ...positions],
        q.get("move"),
        moves[0] ?? positions[0],
    );
    return {
        piece,
        move,
        from: pick(positions, q.get("from"), positions[0]),
        to: positions.includes(q.get("to") as HoldRef)
            ? (q.get("to") as HoldRef)
            : null,
        length: numberOr(q.get("length"), 2, 0.5, 64),
        bpm: numberOr(q.get("bpm"), 120, 30, 300),
        t: numberOr(q.get("t"), 0, -16, 128),
        view: pick(VIEWS, q.get("view"), "both"),
        feet: pick(FEET, q.get("feet"), "stand"),
        step: q.get("step") === "0.25" ? 0.25 : 0.5,
        zoom: pick(ZOOMS, q.get("zoom"), "fit"),
    };
}

/** The query string that names `s`. */
export function stateSearch(s: ScrubState): string {
    const q = new URLSearchParams({
        piece: s.piece,
        move: s.move,
        from: s.from,
        length: String(s.length),
        bpm: String(s.bpm),
        t: String(Math.round(s.t * 1000) / 1000),
        view: s.view,
    });
    if (s.to !== null) q.set("to", s.to);
    if (s.feet !== "stand") q.set("feet", s.feet);
    if (s.step !== 0.5) q.set("step", String(s.step));
    if (s.zoom !== "fit") q.set("zoom", s.zoom);
    return `?${q.toString()}`;
}

export interface ScrubPlan {
    kind: "move" | "change" | "hold";
    piece: GuardFamilyId;
    /** What the Horn/Equipment channel plays, in a show's count clock. */
    event: HornEvent;
    /** The first and last count the page scrubs, from the first click. */
    start: number;
    end: number;
    move: GuardMove | null;
    /** What the sampler says of count `t`: in the air, each hand on the piece. Null for a position. */
    sample(t: number): MoveSample | null;
    /**
     * Where the balance point peaks at this tempo, meters above the ground:
     * a body in free fall for the time between release and catch, from the
     * heights the move releases and catches at. Null without a toss.
     */
    peak: number | null;
    /** The air time the row was baked at, seconds (the tempo's, to the nearest bucket). */
    airSeconds: number;
    /** The highest either end of the piece gets, meters, for framing. */
    top: number;
}

/** How high each end of the piece is, meters, for a hold's instrument frame. */
function endsOf(piece: GuardFamilyId, inst: Hold["instrument"]) {
    // generous: the longest piece is the flag, 1.23 m above its origin and 0.6 m below
    const reach = piece === "flag" ? [-0.6, 1.23] : [-0.35, 0.65];
    const f = frameOf(inst);
    return reach.map((z) => balancePoint(f, z)[1]);
}

type PlanInput = Pick<
    ScrubState,
    "piece" | "move" | "from" | "to" | "length" | "bpm" | "feet"
>;

/**
 * The plan of `move` over position `from`, settling into `to`: its event as
 * a Position cue makes it, with `to` arriving on the click its cue ends.
 */
function movePlan(
    s: PlanInput,
    move: GuardMove,
    from: HoldRef,
    to: HoldRef,
): ScrubPlan {
    const length = playedLength(move, s.length);
    const { lead, total } = moveSpan(move, length);
    const counts = airCounts(move, length);
    const seconds = (counts * 60) / s.bpm;
    const airSeconds = move.air ? airBucket(seconds) : 0;
    const ctx = {
        length,
        airSeconds,
        from: holdOf(s.piece, from),
        to: holdOf(s.piece, to),
    };
    let peak: number | null = null;
    if (move.air) {
        const release = balancePoint(
            frameOf(move.keys[move.keys.length - 1].piece),
            move.air.balance,
        )[1];
        const caught = balancePoint(
            frameOf(move.air.catch.piece),
            move.air.balance,
        )[1];
        // free fall from `release` to `caught` in `seconds`
        const v = (caught - release) / seconds + (G * seconds) / 2;
        peak = release + (v > 0 ? (v * v) / (2 * G) : 0);
    }
    let top = 0;
    for (let t = -lead; t <= length + 1; t += 1 / 16)
        top = Math.max(
            top,
            ...endsOf(s.piece, sampleMove(move, ctx, t).hold.instrument),
        );
    return {
        kind: "move",
        piece: s.piece,
        event: {
            from: BASE_COUNT - lead,
            to: BASE_COUNT - lead + total,
            state: to,
            fromState: from,
            work: {
                move: move.id,
                release: BASE_COUNT,
                length,
                airSeconds,
                ...(to === from ? {} : { arrives: BASE_COUNT + length }),
            },
        },
        start: -lead,
        end: length + 1,
        move,
        sample: (t) => sampleMove(move, ctx, t),
        peak,
        airSeconds,
        top: Math.max(top, peak ?? 0),
    };
}

/** The event and scrub range of `s`. */
export function planOf(s: PlanInput): ScrubPlan {
    const from = showRef(s.piece, s.from);
    const move = guardMoveById(s.move);
    if (move && move.family === s.piece)
        return movePlan(
            s,
            move,
            from,
            s.to === null ? from : showRef(s.piece, s.to),
        );
    const to = showRef(s.piece, s.move as HoldRef);
    const tops = [
        ...endsOf(s.piece, holdOf(s.piece, from).instrument),
        ...endsOf(s.piece, holdOf(s.piece, to).instrument),
    ];
    const base = {
        piece: s.piece,
        move: null,
        sample: () => null,
        peak: null,
        airSeconds: 0,
        top: Math.max(...tops),
    };
    if (to === from)
        return {
            ...base,
            kind: "hold",
            event: { from: 0, to: 0, state: to, fromState: null },
            start: 0,
            // nothing to scrub standing; marching, a few counts of feet
            end: s.feet === "stand" ? 0 : s.length,
        };
    return {
        ...base,
        kind: "change",
        event: {
            from: BASE_COUNT,
            to: BASE_COUNT + s.length,
            state: to,
            fromState: from,
        },
        start: 0,
        end: s.length,
    };
}

/** The heights the views show, meters: [bottom, top]. */
export function framingOf(plan: ScrubPlan, zoom: Zoom): [number, number] {
    // close: from the hips to a raised hand
    if (zoom === "close") return [0.7, 2.2];
    // the ground, the whole performer and the piece at its highest
    return [-0.3, Math.max(2.75, plan.top + 0.3)];
}

/** The Feet row `feet` plays, of the one height class the page draws. */
export const FEET_ROW: Record<Feet, string> = {
    stand: "attention",
    inPlace: "marktime",
    forward: "8to5",
};
