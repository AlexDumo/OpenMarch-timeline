/**
 * The checks every guard move and change of position must pass, for each
 * family's own tests:
 *
 *     checkMove(move, { from: holdOf("rifle", "rifle.rightFlat"), to: ... });
 *     checkChange(holdOf("rifle", "up"), holdOf("rifle", "rifle.vertical"));
 *
 * `checkMove` plays the move at several lengths and tempos and throws on
 * the first sample that breaks a rule, naming the move, the length, the
 * tempo and the count. `checkChange` does the same for a change between
 * two positions; the registry's test (`positions.test.ts`) runs it over
 * every pair a family has. Not a test file itself.
 */
import { dot, mul, sub } from "../../instruments/arm";
import { guardModel } from "../../instruments/guard";
import {
    FOREARM,
    SHOULDER_L,
    SHOULDER_R,
    UPPER_ARM,
    type Hold,
} from "../../instruments/holds";
import type { Vec3 } from "../../instruments/mesh";
import { airBucket, arcPoint, riseFor } from "../arc";
import { angleBetween, conj, frameOf, compose, type Frame } from "../frame";
import type { GuardFamilyId, GuardMove, MoveKey } from "../move";
import { PALM, balancePoint, poseOfHold } from "../pose";
import {
    airCounts,
    moveSpan,
    sampleChange,
    sampleMove,
    turnsIn,
    type MoveContext,
    type MoveSample,
} from "../sample";

export interface MoveCheck {
    /** The position underneath, before and after. */
    from: Hold;
    to: Hold;
    /** Cue lengths to play; absent: the shortest, one more, and 6 (a spin: 1, 2, 3 and 6). */
    lengths?: readonly number[];
    /** The player to check; absent: `sampleMove`. For the checks' own tests. */
    sample?: typeof sampleMove;
}

export const CHECK_SECONDS_PER_COUNT = [0.25, 0.5, 1.0] as const;
export const CHECK_SAMPLES_PER_COUNT = 60;
/**
 * The furthest a wrist or the piece's origin may go, meters, and the
 * piece may turn, degrees, from one sample to the next: about one and a
 * half times the fastest of today's moves, measured 2026-12-11 over every
 * pair of each family's holds and positions at the lengths and tempos
 * `checkMove` plays:
 *
 * | Per sample    | Worst today | Where                                            |
 * | ------------- | ----------- | ------------------------------------------------ |
 * | a wrist       | 0.058 m     | `rifle.toss1`'s left arm, overhead to the catch  |
 * | the origin    | 0.087 m     | `flag.dropSpin`'s first quarter count out of up  |
 * | the turn      | 11.5        | `rifle.toss1`'s prep out of `rifle.vertical`     |
 *
 * A sample is a sixtieth of a count, not of a second: a move is keyed in
 * counts, so these are the same at every tempo, and they are what sets how
 * far a baked row moves between two of its samples. The wrists are held to
 * theirs in the air too; the piece only in the hand.
 */
const MAX_WRIST_STEP = 0.085;
const MAX_PIECE_STEP = 0.13;
const MAX_TURN_DEG = 17;
/**
 * A jump, as against speed: the most one sample's step may exceed the
 * steps on both sides of it. Honest motion speeds up and slows down over
 * several samples, so a step is never far above both its neighbors; a pop
 * is one step that is. Worst today: 0.0015 m (the drop spin's blends) and
 * 0.21 degrees (the toss's prep), so these sit several times above it and
 * still catch a pop of a centimeter and a half.
 */
const MAX_JUMP = 0.01;
const MAX_TURN_JUMP_DEG = 1.5;
/** How far apart the points along the piece that must stay out of the body are, meters, at most. */
const BODY_STEP = 0.1;
const SLACK = 0.02;
const HEAD = { center: [0, 1.62, 0] as Vec3, radius: 0.14 };
const TORSO = { x: 0.17, yMin: 0.95, yMax: 1.5, z: 0.11 };
const DEG = 180 / Math.PI;

const dist = (a: Vec3, b: Vec3) => Math.hypot(...sub(a, b));
const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
const numbersOf = (v: unknown): number[] =>
    typeof v === "number"
        ? [v]
        : v && typeof v === "object"
          ? Object.values(v).flatMap(numbersOf)
          : [];
const hasHandOn = (k: Pick<MoveKey, "right" | "left">) =>
    "on" in k.right || "on" in k.left;

/** Each family's model, for where the piece ends. */
const MODEL = { flag: "flag6", rifle: "rifle", sabre: "sabre" } as const;
const spans = new Map<GuardFamilyId, [number, number]>();
/** Where the piece's two ends sit along its +Z, meters from its origin, measured off its model. */
function spanOf(family: GuardFamilyId): [number, number] {
    let span = spans.get(family);
    if (!span) {
        span = [Infinity, -Infinity];
        for (const { positions } of guardModel(MODEL[family], "low").pieces)
            for (let i = 2; i < positions.length; i += 3)
                span = [
                    Math.min(span[0], positions[i]),
                    Math.max(span[1], positions[i]),
                ];
        spans.set(family, span);
    }
    return span;
}

/** The points along a family's piece that must stay out of the body, meters up its +Z: both ends and every `BODY_STEP` between. */
function stationsOf(family: GuardFamilyId): number[] {
    const [from, to] = spanOf(family);
    const n = Math.ceil((to - from) / BODY_STEP);
    return Array.from(
        { length: n + 1 },
        (_, i) => from + ((to - from) * i) / n,
    );
}

/** One played cue: its samples in order, and how to name a failure in it. */
interface Run {
    move: GuardMove;
    /** The player: `sampleMove` at the run's move and context. */
    at: (t: number) => MoveSample;
    ctx: MoveContext;
    /** Counts in the air; 0 for a spin. */
    air: number;
    samples: { t: number; s: MoveSample; frame: Frame }[];
    fail: (t: number, message: string) => never;
}

function checkTossKeys(move: GuardMove, fail: (m: string) => never): void {
    const { air, keys, lead } = move;
    if (!air) return fail("a toss needs its air");
    if (!(lead > 0)) fail("a toss needs a prep: its lead is not above 0");
    if (keys[keys.length - 1].at !== 0)
        fail("the last key is the release and must be at 0");
    // at -lead the piece is still in the position before, which would hide the key
    if (!(keys[0].at > -lead))
        fail(`the first key must come after the lead starts, at ${-lead}`);
    if (!Number.isInteger(air.turns)) fail("the turns are not whole");
    if (!(air.minLength - 1 - air.catchEarly > 0))
        fail("no time in the air at its minimum length");
    if (!hasHandOn(air.catch)) fail("the catch has no hand on the piece");
    const off =
        angleBetween(
            frameOf(keys[keys.length - 1].piece).q,
            frameOf(air.catch.piece).q,
        ) * DEG;
    if (off >= 90)
        fail(
            `the catch is ${off.toFixed(0)} degrees from the release; whole turns can't land it`,
        );
}

function checkSpinKeys(move: GuardMove, fail: (m: string) => never): void {
    const { keys, loop } = move;
    if (!loop || loop <= 0) return fail("a spin needs its loop's length");
    // the player starts a spin on the first click and would ignore it
    if (move.lead !== 0) fail("a spin has no prep: its lead must be 0");
    const [first, last] = [keys[0], keys[keys.length - 1]];
    if (first.at !== 0 || last.at !== loop)
        fail("the loop's keys must run from 0 to its length");
    const [a, b] = [frameOf(first.piece), frameOf(last.piece)];
    if (dist(a.o, b.o) > 1e-6 || angleBetween(a.q, b.q) > 1e-6)
        fail("the loop's last key is not its first");
}

/** What can be told from the keys alone. */
function checkKeys(move: GuardMove): void {
    const fail = (message: string): never => {
        throw new Error(`${move.id}: ${message}`);
    };
    const { keys } = move;
    if (keys.length === 0) fail("no keys");
    // a prep that long could end before a change of piece it releases after, and play nothing
    if (!(move.lead < 1))
        fail(`its lead is ${move.lead}: a lead must be under a count`);
    keys.forEach((k, i) => {
        if (!hasHandOn(k)) fail(`key ${i} has no hand on the piece`);
        if (i === 0) return;
        if (!(k.at > keys[i - 1].at))
            fail(`key ${i} is not after key ${i - 1}`);
        const turn =
            angleBetween(frameOf(keys[i - 1].piece).q, frameOf(k.piece).q) *
            DEG;
        if (turn > 170)
            fail(
                `keys ${i - 1} and ${i} are half a turn apart; add a key between them to say which way it turns`,
            );
    });
    if (move.kind === "toss") checkTossKeys(move, fail);
    else checkSpinKeys(move, fail);
}

function play(
    move: GuardMove,
    check: MoveCheck,
    length: number,
    secondsPerCount: number,
): Run {
    const air = airCounts(move, length);
    const ctx: MoveContext = {
        length,
        airSeconds: airBucket(air * secondsPerCount),
        from: check.from,
        to: check.to,
    };
    const { lead, total } = moveSpan(move, length);
    const player = check.sample ?? sampleMove;
    const at = (t: number) => player(move, ctx, t);
    const n = CHECK_SAMPLES_PER_COUNT;
    const samples = [];
    for (let i = 0; i <= Math.round(total * n); i++) {
        const t = (i - lead * n) / n;
        const s = at(t);
        samples.push({ t, s, frame: frameOf(s.hold.instrument) });
    }
    const fail = (t: number, message: string): never => {
        throw new Error(
            `${move.id} L=${length} ${secondsPerCount}s/count t=${t.toFixed(3)}: ${message}`,
        );
    };
    return { move, at, ctx, air, samples, fail };
}

/** The move starts in `from`, and is in `to` from the cue's last click on. */
function checkEnds({ move, at, ctx, samples, fail }: Run): void {
    const { lead, total } = moveSpan(move, ctx.length);
    if (!same(at(-lead).hold, ctx.from))
        fail(-lead, "the hold is not the position before");
    for (const t of [total - lead - 1, total - lead])
        if (!same(at(t).hold, ctx.to))
            fail(t, "the hold is not the position after");
    for (const { t, s } of samples)
        if (!numbersOf(s).every(Number.isFinite))
            fail(t, "a number is not finite");
}

/** A toss releases on the first click and is caught on a click or an "and". */
function checkClicks({ move, at, air, fail }: Run): void {
    if (move.kind !== "toss") return;
    const inAir = (t: number) => at(t).inAir;
    if (!Number.isInteger(air * 2)) fail(air, "the catch is off the click");
    if (inAir(-move.lead / 2) || inAir(0))
        fail(0, "in the air before the release");
    if (!inAir(1e-3)) fail(1e-3, "not in the air just after the first click");
    if (!inAir(air - 1e-3)) fail(air - 1e-3, "caught before its click");
    if (inAir(air)) fail(air, "still in the air on the catch's click");
}

/** Throws through `fail` when a wrist of `hold` is further from its shoulder than the arm is long. */
function checkReach(hold: Hold, fail: (message: string) => never): void {
    const reach = UPPER_ARM + FOREARM + SLACK;
    for (const [name, arm, shoulder] of [
        ["right", hold.right, SHOULDER_R],
        ["left", hold.left, SHOULDER_L],
    ] as const) {
        const d = dist(arm.wrist, shoulder);
        if (d > reach)
            fail(
                `the ${name} wrist is ${d.toFixed(3)} m from its shoulder, out of reach`,
            );
    }
}

/**
 * How far a wrist is from `hold`'s piece, end to end. A hand holds the
 * piece when its wrist is within a palm's length (and `SLACK`) of it.
 */
function offPiece(family: GuardFamilyId, hold: Hold, wrist: Vec3): number {
    const [from, to] = spanOf(family);
    const d = sub(wrist, hold.instrument.origin);
    const z = hold.instrument.bellAxis;
    const along = dot(d, z);
    const past = Math.max(from - along, 0, along - to);
    return Math.hypot(...sub(d, mul(z, along)), past);
}

function checkArms({ move, samples, fail }: Run): void {
    for (const { t, s } of samples) {
        checkReach(s.hold, (m) => fail(t, m));
        const holding = (["right", "left"] as const).filter((h) => s.on[h]);
        if (s.inAir) {
            if (holding.length > 0)
                fail(t, `the ${holding[0]} hand is on the piece in the air`);
            continue;
        }
        if (holding.length === 0) fail(t, "no hand is on the piece");
        for (const hand of holding) {
            const d = offPiece(move.family, s.hold, s.hold[hand].wrist);
            if (d > PALM + SLACK)
                fail(
                    t,
                    `the ${hand} hand is on the piece by the sample, but its wrist is ${d.toFixed(3)} m from it`,
                );
        }
    }
}

/**
 * Throws through `fail` when any point along `hold`'s piece, end to end
 * (`stationsOf`), is inside the head or the torso.
 */
function checkClear(
    family: GuardFamilyId,
    hold: Hold,
    fail: (message: string) => never,
): void {
    const { origin, bellAxis } = hold.instrument;
    for (const z of stationsOf(family)) {
        const p: Vec3 = [
            origin[0] + bellAxis[0] * z,
            origin[1] + bellAxis[1] * z,
            origin[2] + bellAxis[2] * z,
        ];
        const where = `${z.toFixed(2)} m up it from its origin, at [${p.map((v) => v.toFixed(3)).join(", ")}]`;
        if (dist(p, HEAD.center) < HEAD.radius)
            fail(`the piece is inside the head, ${where}`);
        if (
            Math.abs(p[0]) < TORSO.x &&
            p[1] > TORSO.yMin &&
            p[1] < TORSO.yMax &&
            Math.abs(p[2]) < TORSO.z
        )
            fail(`the piece is inside the torso, ${where}`);
    }
}

/** The whole piece stays out of the head and the torso, in the hand and in the air. */
function checkBody({ move, samples, fail }: Run): void {
    for (const { t, s } of samples)
        checkClear(move.family, s.hold, (m) => fail(t, m));
}

/**
 * Throws through `fail` when a series of steps (what something moved from
 * each sample to the next; null where it isn't checked) has one over
 * `max`, or one that is a jump: more than `jump` above the steps on both
 * sides of it. `say` words a step for the failure.
 */
function checkSteps(
    steps: readonly (number | null)[],
    max: number,
    jump: number,
    fail: (i: number, message: string) => never,
    say: (verb: string, step: number) => string,
): void {
    steps.forEach((step, i) => {
        if (step === null) return;
        if (step > max) fail(i, say("moves", step));
        const beside = [steps[i - 1], steps[i + 1]].filter(
            (v): v is number => v !== null && v !== undefined,
        );
        // nothing beside it to tell a jump from speed
        if (beside.length === 0) return;
        const over = step - Math.max(...beside);
        if (over > jump) fail(i, say("jumps", over));
    });
}

/**
 * In the hand the piece neither jumps nor goes faster than an honest move
 * does, and the hands never do, in the hand or in the air.
 */
function checkContinuity({ samples, fail }: Run): void {
    const pairs = samples.slice(1).map((b, i) => [samples[i], b] as const);
    const failAt = (i: number, message: string) => fail(pairs[i][1].t, message);
    for (const side of ["right", "left"] as const)
        checkSteps(
            pairs.map(([a, b]) =>
                dist(a.s.hold[side].wrist, b.s.hold[side].wrist),
            ),
            MAX_WRIST_STEP,
            MAX_JUMP,
            failAt,
            (verb, m) =>
                verb === "moves"
                    ? `the ${side} wrist moves ${m.toFixed(3)} m in one sample`
                    : `the ${side} wrist jumps ${m.toFixed(3)} m`,
        );
    const inHand = <T>(of: (a: Run["samples"][0], b: Run["samples"][0]) => T) =>
        pairs.map(([a, b]) => (a.s.inAir || b.s.inAir ? null : of(a, b)));
    checkSteps(
        inHand((a, b) => dist(a.frame.o, b.frame.o)),
        MAX_PIECE_STEP,
        MAX_JUMP,
        failAt,
        (verb, m) =>
            verb === "moves"
                ? `the piece moves ${m.toFixed(3)} m in one sample`
                : `the piece jumps ${m.toFixed(3)} m`,
    );
    checkSteps(
        inHand((a, b) => angleBetween(a.frame.q, b.frame.q) * DEG),
        MAX_TURN_DEG,
        MAX_TURN_JUMP_DEG,
        failAt,
        (verb, deg) =>
            verb === "moves"
                ? `the piece turns ${deg.toFixed(0)} degrees in one sample`
                : `the piece's turn jumps ${deg.toFixed(1)} degrees`,
    );
}

/** In the air the balance point follows the arc and the piece turns `turns` times. */
function checkAir({ move, at, ctx, air, samples, fail }: Run): void {
    if (!move.air) return;
    const { balance, plane, turns } = move.air;
    const flight = samples.filter(({ t }) => t >= 0 && t <= air);
    const [release, caught] = [0, air].map((t) =>
        balancePoint(frameOf(at(t).hold.instrument), balance),
    );
    const rise = riseFor(ctx.airSeconds);
    let turned = 0;
    flight.forEach(({ t, s, frame }, i) => {
        const off = dist(
            balancePoint(frame, balance),
            arcPoint(release, caught, rise, t / air),
        );
        if (off > 1e-6)
            fail(t, `the balance point is ${off.toFixed(4)} m off the arc`);
        if (s.inAir && Math.abs(s.turnRate * air - turns) > 1e-9)
            fail(
                t,
                `the turn rate is ${s.turnRate}, not ${turns} turns over the air`,
            );
        if (i > 0)
            turned += turnsIn(
                plane,
                compose(frame.q, conj(flight[i - 1].frame.q)),
            );
    });
    // whole turns, give or take the little the catch's pose differs from the release's
    if (Math.abs(turned - turns) > 0.25)
        fail(
            air,
            `the piece turned ${turned.toFixed(2)} times in the air, not ${turns}`,
        );
}

const lengthsFor = (move: GuardMove): number[] => {
    const min = move.air?.minLength;
    return min === undefined ? [1, 2, 3, 6] : [...new Set([min, min + 1, 6])];
};

/** Throws on the first rule `move` breaks between the positions `check.from` and `check.to`. */
export function checkMove(move: GuardMove, check: MoveCheck): void {
    checkKeys(move);
    for (const length of check.lengths ?? lengthsFor(move))
        for (const secondsPerCount of CHECK_SECONDS_PER_COUNT) {
            const run = play(move, check, length, secondsPerCount);
            checkEnds(run);
            checkClicks(run);
            checkArms(run);
            checkBody(run);
            checkContinuity(run);
            checkAir(run);
        }
}

/**
 * Throws on the first rule a change from position `from` to `to` (two
 * holds of one guard family) breaks, `u` of the way through it: every
 * wrist stays within reach, a hand that holds the piece at both ends
 * stays on it, and the whole piece stays out of the head and the torso.
 * `sample` is the player to check; absent: `sampleChange`.
 */
export function checkChange(
    from: Hold,
    to: Hold,
    sample: typeof sampleChange = sampleChange,
): void {
    const family = from.family as GuardFamilyId;
    if (!Object.hasOwn(MODEL, family) || to.family !== family)
        throw new Error(
            `a change is between two holds of one guard family, not ${from.family} and ${to.family}`,
        );
    const [a, b] = [poseOfHold(from).on, poseOfHold(to).on];
    const holding = (["right", "left"] as const).filter((h) => a[h] && b[h]);
    const n = CHECK_SAMPLES_PER_COUNT;
    for (let i = 0; i <= n; i++) {
        const u = i / n;
        const fail = (message: string): never => {
            throw new Error(
                `${family} ${from.state} to ${to.state} u=${u.toFixed(3)}: ${message}`,
            );
        };
        const hold = sample(from, to, u);
        if (!numbersOf(hold).every(Number.isFinite))
            fail("a number is not finite");
        checkReach(hold, fail);
        for (const hand of holding) {
            const d = offPiece(family, hold, hold[hand].wrist);
            if (d > PALM + SLACK)
                fail(
                    `the ${hand} hand holds the piece at both ends, but its wrist is ${d.toFixed(3)} m from it`,
                );
        }
        checkClear(family, hold, fail);
    }
}
