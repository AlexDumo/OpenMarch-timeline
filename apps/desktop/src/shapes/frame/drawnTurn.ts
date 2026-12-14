/**
 * A shape's turn as drawn (bean council D5, the turn between two marks of one shape, #355): how
 * far the shape was turned from the mark before, in radians, signed (positive clockwise on
 * screen, as a frame's rotation is), and never wrapped, so turning the knob round one and a half
 * times reads 540°, not 180°. The rotate gesture adds its signed sweep, ⟳ adds a quarter turn, and
 * a typed or scrubbed turn counts from the turn it had.
 *
 * It lives in the shape's params as `drawnTurn`, beside the kind's own numbers, as the pivot does
 * (`pivot.ts`), so undo, the count rewrite and copies carry it without the kind knowing. Absent is
 * no hint: the move between the two marks turns the shortest way. A Line's own `turn` (its
 * degrees since it was drawn, ADR 0006 decision 10) is another number, which is why this one isn't
 * called `turn`. Only a mark of a shape placed before reads it, against its mark before
 * (`turnBetween`); a new shape's first mark saves none (`shapePlacement.ts`). Everything here is
 * pure.
 */

/** The largest turn kept either way: two whole turns (720°) */
export const DRAWN_TURN_LIMIT = 4 * Math.PI;

const TAU = 2 * Math.PI;

/** How near a turn must come to another to count as it, in radians */
const SAME_TURN = 1e-6;

/** Params with the host's turn as drawn beside the kind's own numbers */
export type WithDrawnTurn = { readonly drawnTurn?: number };

/** Whether `t` is a turn as drawn a recipe may store: finite and within two whole turns */
export const isDrawnTurn = (t: unknown): t is number =>
    typeof t === "number" &&
    Number.isFinite(t) &&
    Math.abs(t) <= DRAWN_TURN_LIMIT + SAME_TURN;

/** The shape's turn as drawn from its mark before, or undefined when it has none */
export function drawnTurnOf(params: unknown): number | undefined {
    if (typeof params !== "object" || params === null) return undefined;
    const turn = (params as WithDrawnTurn).drawnTurn;
    return isDrawnTurn(turn) ? turn : undefined;
}

/**
 * `turn` kept within two whole turns either way: a turn past 720° loses whole turns until it's
 * back inside, so it still ends where the shape is turned to
 */
export function limitTurn(turn: number): number {
    if (!Number.isFinite(turn)) return 0;
    let t = turn;
    while (t > DRAWN_TURN_LIMIT + SAME_TURN) t -= TAU;
    while (t < -DRAWN_TURN_LIMIT - SAME_TURN) t += TAU;
    return t;
}

/**
 * `params` with `turn` as drawn, kept within two whole turns; none (the key left out) for no turn
 * at all or undefined
 */
export function withDrawnTurn<P>(params: P, turn: number | undefined): P {
    if (params === null || typeof params !== "object") return params;
    const limited = turn === undefined ? 0 : limitTurn(turn);
    const none = Math.abs(limited) < SAME_TURN;
    const had = "drawnTurn" in params;
    // The same params when nothing changes, so what compares them by identity still can
    if (none ? !had : had && (params as WithDrawnTurn).drawnTurn === limited)
        return params;
    const { drawnTurn: _was, ...rest } = params as WithDrawnTurn;
    void _was;
    return (none ? rest : { ...rest, drawnTurn: limited }) as P;
}

/** `after`, a change of `before`, with `before`'s turn as drawn when it lost it (a kind rebuilt it) */
export function carryDrawnTurn<P>(before: unknown, after: P): P {
    if (after === null || typeof after !== "object") return after;
    if ("drawnTurn" in (after as object)) return after;
    const turn = drawnTurnOf(before);
    return turn === undefined ? after : withDrawnTurn(after, turn);
}

/**
 * How far `after` (an edit of `before`) turned it as drawn: none when the edit didn't keep the
 * turn (a kind that built its params again), so only a turn counts as one
 */
export function turnSwept(before: unknown, after: unknown): number {
    const was = drawnTurnOf(before) ?? 0;
    const now =
        typeof after === "object" && after !== null && "drawnTurn" in after
            ? (drawnTurnOf(after) ?? 0)
            : was;
    return now - was;
}

/**
 * Whether `a` and `b` are turned the same as drawn: within a millionth of a radian, so a drag out
 * and back, whose turns differ only by rounding, is no turn
 */
export function sameDrawnTurn(a: unknown, b: unknown): boolean {
    return Math.abs((drawnTurnOf(a) ?? 0) - (drawnTurnOf(b) ?? 0)) < SAME_TURN;
}

/** `a` as an angle in (−π, π] */
function wrapHalfTurn(a: number): number {
    const t = (((a + Math.PI) % TAU) + TAU) % TAU;
    return t === 0 ? Math.PI : t - Math.PI;
}

/**
 * The turn from a shape turned `from` to one turned `to` (radians, as their frames read): the
 * shortest way, a half turn counterclockwise on screen (negative, as a frame's rotation counts
 * clockwise)
 */
export function shortestTurn(from: number, to: number): number {
    const d = wrapHalfTurn(to - from);
    return Math.abs(Math.abs(d) - Math.PI) < SAME_TURN ? -Math.PI : d;
}

/**
 * The turn a move plays from a mark turned `from` to the next turned `to`: the later mark's turn
 * as drawn (`hint`) when it ends where the shape is turned to, give or take whole turns, else the
 * shortest way ({@link shortestTurn}). A hint that no longer agrees (the mark before was turned
 * since) is no hint.
 */
export function turnBetween(from: number, to: number, hint?: number): number {
    const shortest = shortestTurn(from, to);
    if (hint === undefined || !Number.isFinite(hint)) return shortest;
    return Math.abs(wrapHalfTurn(hint - shortest)) < SAME_TURN
        ? limitTurn(hint)
        : shortest;
}

/**
 * The turn as drawn after one step of a drag that turned the shape from `was` to `now` (radians):
 * `turn` plus the step, the short way round. A drag reports small steps, so their sum follows the
 * knob however many times it goes round.
 */
export const turnedOnBy = (turn: number, was: number, now: number): number =>
    limitTurn(turn + wrapHalfTurn(now - was));
