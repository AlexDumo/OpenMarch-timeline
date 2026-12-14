// @vitest-environment node
import { describe, expect, it } from "vitest";
import { frameMotion, type RouteFrame, type SpanInfo } from "@openmarch/core";
import { boxTool } from "../../box/boxTool";
import { filesBox, type BoxParams } from "../../box/boxGeometry";
import { lineTool } from "../../line/lineTool";
import { withMode } from "../../distribute/modes";
import { DEFAULT_PIVOT, pivotPoint } from "../../frame/frame";
import { flipShape, turnShape } from "../../frame/gestures";
import { withPivot } from "../../frame/pivot";
import { withDrawnTurn } from "../../frame/drawnTurn";
import type { ToolEnv } from "../../tool/toolKind";
import {
    framePart,
    riderRun,
    sameSlotMembers,
    shareOfTurn,
    turnFrameBetween,
    type TurnMark,
} from "../turnPairs";

/**
 * Turning shapes (#355, bean council D5), the pure half: when two marks of one shape blend, the
 * frame they turn in, and which moves a member rides.
 */

const STEP = 10;
const env: ToolEnv = {
    stepPx: STEP,
    snap: false,
    pull: false,
    constrain: false,
    gridSnap: (p) => p,
    hitRadius: 3,
};
const N = 8;
const QUARTER = Math.PI / 2;

const box = filesBox(4, 2 * STEP, 2 * STEP, { x: 100, y: 100 }, 0);

let nextId = 1;
/** A mark of shape 1 at `beat` with `params` (stored with its spot count) */
const mark = (
    beat: number,
    params: unknown,
    kind = boxTool.shape,
    members = Array.from({ length: N }, (_, i) => ({
        marcherId: i + 1,
        slot: i,
    })),
): TurnMark => ({
    id: nextId++,
    beat,
    shapeKey: 1,
    kind: kind.id,
    kindVersion: kind.version,
    params: { ...(params as object), spots: N },
    members,
});

const turned = (p: unknown, rotation: number, pivot = DEFAULT_PIVOT) =>
    turnShape(boxTool, p, N, rotation, pivot, env);

describe("two marks blend", () => {
    it("when the later one is turned: about its pivot, the shortest way with no hint", () => {
        const frame = turnFrameBetween(
            mark(8, box),
            mark(16, turned(box, QUARTER)),
        )!;
        expect(frame.turn).toBeCloseTo(QUARTER, 12);
        // The center stays put: `at` and `to` are the same numbers, and nothing scales
        expect(frame.to).toEqual(frame.at);
        expect(frame.at).toEqual([100, 100]);
        expect("scale" in frame).toBe(false);
        // 270° with no hint is a quarter back
        const back = turnFrameBetween(
            mark(8, box),
            mark(16, withDrawnTurn(turned(box, 3 * QUARTER), undefined)),
        )!;
        expect(back.turn).toBeCloseTo(-QUARTER, 12);
    });

    it("the way the turn was drawn, past a whole turn", () => {
        const spun = withDrawnTurn(turned(box, QUARTER), 2 * Math.PI + QUARTER);
        const frame = turnFrameBetween(mark(8, box), mark(16, spun))!;
        expect(frame.turn).toBeCloseTo(2 * Math.PI + QUARTER, 12);
    });

    it("about a corner the later mark turned on, which stays put", () => {
        const corner = withPivot(box, "nw");
        const gate = turned(corner, QUARTER, "nw");
        const frame = turnFrameBetween(mark(8, corner), mark(16, gate))!;
        const at = pivotPoint(boxTool.frameOf(corner, N), "nw");
        expect(frame.at).toEqual([at.x, at.y]);
        expect(frame.to).toEqual(frame.at);
        // A point of the earlier box rides round the corner onto the later one
        const motion = frameMotion(frame);
        const p = motion.push(1, [at.x + 30, at.y]);
        expect(p[0]).toBeCloseTo(at.x, 9);
        expect(p[1]).toBeCloseTo(at.y + 30, 9);
    });

    it("not when the turn is no turn, or the box only moved or grew", () => {
        expect(turnFrameBetween(mark(8, box), mark(16, box))).toBeNull();
        const moved = { ...box, center: { x: 140, y: 90 } } as BoxParams;
        expect(turnFrameBetween(mark(8, box), mark(16, moved))).toBeNull();
        const nearly = turned(box, 1e-12);
        expect(turnFrameBetween(mark(8, box), mark(16, nearly))).toBeNull();
    });

    it("not when the layout, the flip or the kind changes: that's another form", () => {
        const other = filesBox(
            2,
            2 * STEP,
            2 * STEP,
            { x: 100, y: 100 },
            QUARTER,
        );
        expect(turnFrameBetween(mark(8, box), mark(16, other))).toBeNull();
        const outline = withMode(
            boxTool,
            turned(box, QUARTER),
            N,
            "outline",
            env,
        );
        expect(turnFrameBetween(mark(8, box), mark(16, outline))).toBeNull();
        const flipped = flipShape(
            boxTool,
            turned(box, QUARTER),
            N,
            "across",
            DEFAULT_PIVOT,
            env,
        );
        expect(turnFrameBetween(mark(8, box), mark(16, flipped))).toBeNull();
        expect(
            turnFrameBetween(
                mark(8, box),
                mark(16, turned(box, QUARTER), lineTool.shape),
            ),
        ).toBeNull();
    });
});

describe("who rides", () => {
    const frame: RouteFrame = { at: [0, 0], to: [0, 0], turn: QUARTER };
    const span = (
        start: number,
        end: number,
        over: Partial<SpanInfo> = {},
    ): SpanInfo => ({
        marcherId: 1,
        start,
        end,
        kind: "founding",
        assignmentId: start,
        assignmentEnd: end,
        transitionId: start,
        slot: 0,
        ...over,
    });
    const hold = (start: number, end: number) =>
        span(start, end, {
            kind: "hold",
            assignmentId: null,
            assignmentEnd: null,
            transitionId: null,
            slot: null,
        });
    /** Where the member stands at a count: on the turn's walk, from [10, 0] a quarter round */
    const onWalk = (spans: SpanInfo[]) => {
        const moving = spans.filter((x) => x.kind !== "hold");
        const s = Math.min(...moving.map((x) => x.start));
        const e = Math.max(...moving.map((x) => x.end));
        return (beat: number): [number, number] =>
            frameMotion(frame).push((beat - s) / (e - s), [10, 0]);
    };
    const run = (
        spans: SpanInfo[],
        {
            followsLeader = false,
            blocked = false,
            at = onWalk(spans),
            linked,
            wrote,
        }: {
            followsLeader?: boolean;
            blocked?: boolean | ((transitionId: number) => boolean);
            at?: (beat: number) => [number, number];
            linked?: () => boolean;
            wrote?: (transitionId: number) => boolean;
        } = {},
    ) =>
        riderRun({
            marcherId: 1,
            from: 8,
            to: 16,
            frame,
            spans,
            transition: (id) => {
                const s = spans.find((x) => x.transitionId === id)!;
                return { start: s.start, end: s.end, followsLeader };
            },
            blocked: (id) =>
                typeof blocked === "function" ? blocked(id) : blocked,
            at,
            linked,
            wrote,
        });

    it("a member listed at the same slot in both marks", () => {
        const a = mark(8, box);
        const b = mark(16, box, boxTool.shape, [
            { marcherId: 1, slot: 0 },
            { marcherId: 2, slot: 5 },
            { marcherId: 9, slot: 2 },
        ]);
        expect(sameSlotMembers(a, b)).toEqual([1]);
    });

    it("its one move between the marks, with the whole turn", () => {
        const parts = run([
            hold(-Infinity, 8),
            span(8, 16),
            hold(16, Infinity),
        ]);
        expect(parts).toHaveLength(1);
        expect(parts![0]!.frame).toEqual(frame);
    });

    it("holds before and after are fine; moves in a row share the turn by counts", () => {
        const parts = run([
            hold(8, 10),
            span(10, 12),
            span(12, 16),
            hold(16, 20),
        ])!;
        expect(parts.map((p) => [p.start, p.end])).toEqual([
            [10, 12],
            [12, 16],
        ]);
        expect(parts[0]!.frame.turn).toBeCloseTo(QUARTER / 3, 12);
        expect(parts[1]!.frame.turn).toBeCloseTo((2 * QUARTER) / 3, 12);
    });

    it("walks straight when a move isn't its own founding walk over its whole transition", () => {
        expect(run([span(8, 12), hold(12, 13), span(13, 16)])).toBeNull();
        expect(run([span(8, 16, { kind: "join" })])).toBeNull();
        expect(run([span(8, 16, { assignmentEnd: 18 })])).toBeNull();
        expect(run([span(6, 16)])).toBeNull();
        expect(run([span(8, 18)])).toBeNull();
        expect(run([span(8, 16)], { followsLeader: true })).toBeNull();
        expect(run([span(8, 16)], { blocked: true })).toBeNull();
        expect(run([hold(8, 16)])).toBeNull();
    });

    it("a stop of its own inside the turn walks straight; one on the turn's walk rides on", () => {
        const spans = [span(8, 12), span(12, 16)];
        const walk = onWalk(spans);
        // Where a cut at a count or a page split leaves it: on the walk
        expect(run(spans)).toHaveLength(2);
        // Set somewhere of its own
        const own = (beat: number): [number, number] =>
            beat === 12 ? [walk(12)[0] + 2, walk(12)[1]] : walk(beat);
        expect(run(spans, { at: own })).toBeNull();
    });

    it("a stop between two of the shape's rides that the edit didn't write is carried onto the walk", () => {
        const spans = [span(8, 12), span(12, 16)];
        const walk = onWalk(spans);
        // A cut's stop, left off the walk by a change to the marks
        const left = (beat: number): [number, number] =>
            beat === 12 ? [walk(12)[0] + 2, walk(12)[1]] : walk(beat);
        const parts = run(spans, { at: left, linked: () => true })!;
        expect(parts).toHaveLength(2);
        expect(parts[0]!.stop![0]).toBeCloseTo(walk(12)[0], 12);
        expect(parts[0]!.stop![1]).toBeCloseTo(walk(12)[1], 12);
        expect(parts[0]!.to).toEqual(parts[0]!.stop);
        expect(parts[1]!.from).toEqual(parts[0]!.stop);
        expect(parts[1]!.stop).toBeUndefined();
        // On the walk already, it stays where it is
        expect(run(spans, { linked: () => true })![0]!.stop).toBeUndefined();
        // Set there by hand in this edit, it's its own: the member walks straight
        expect(
            run(spans, {
                at: left,
                linked: () => true,
                wrote: (id) => id === 8,
            }),
        ).toBeNull();
    });

    it("a move with another lane keeps it; the run's other moves still ride their parts", () => {
        const spans = [span(8, 12), span(12, 16)];
        const parts = run(spans, { blocked: (id) => id === 8 })!;
        expect(parts.map((p) => [p.start, p.end])).toEqual([[12, 16]]);
        expect(parts[0]!.frame.turn).toBeCloseTo(QUARTER / 2, 12);
        // Its stop is that move's end: off the walk (the marks changed since), it stays, and the
        // riding move rides its part from it
        const walk = onWalk(spans);
        const left = (beat: number): [number, number] =>
            beat === 12 ? [walk(12)[0] + 2, walk(12)[1]] : walk(beat);
        const from = run(spans, {
            blocked: (id) => id === 8,
            linked: () => true,
            at: left,
        })!;
        expect(from.map((p) => [p.start, p.end])).toEqual([[12, 16]]);
        expect(from[0]!.from).toEqual(left(12));
        expect(from[0]!.stop).toBeUndefined();
        // Set there by hand in this edit, it's the member's own
        expect(
            run(spans, {
                blocked: (id) => id === 8,
                at: left,
                wrote: (id) => id === 8,
            }),
        ).toBeNull();
    });

    it("a stop between two moves with lanes of their own stays, even one the edit wrote: no ride starts or ends there (fuzz seed -1567185676)", () => {
        // A drawn path cut in two at count 10, then the move that rides
        const spans = [span(8, 10), span(10, 12), span(12, 16)];
        const walk = onWalk(spans);
        const cut = (beat: number): [number, number] =>
            beat === 10 ? [walk(10)[0] + 2, walk(10)[1]] : walk(beat);
        const parts = run(spans, {
            blocked: (id) => id !== 12,
            at: cut,
            wrote: (id) => id === 8,
        })!;
        expect(parts.map((p) => [p.start, p.end])).toEqual([[12, 16]]);
        expect(parts[0]!.frame.turn).toBeCloseTo(QUARTER / 2, 12);
    });
});

describe("a frame's parts", () => {
    it("replay the whole: a rider walks the same in two moves as in one", () => {
        const frame: RouteFrame = { at: [3, 4], to: [9, -2], turn: 2.5 };
        const A: [number, number] = [20, 5];
        const B = frameMotion(frame).push(1, [12, 7]);
        const whole = (p: number) => {
            const m = frameMotion(frame);
            const end = m.pull(B);
            return m.push(p, [
                A[0] + (end[0] - A[0]) * p,
                A[1] + (end[1] - A[1]) * p,
            ]);
        };
        const s = 0.3;
        const C = whole(s);
        const walk = (
            f: RouteFrame,
            from: number[],
            to: number[],
            u: number,
        ) => {
            const m = frameMotion(f);
            const end = m.pull(to as [number, number]);
            return m.push(u, [
                from[0]! + (end[0] - from[0]!) * u,
                from[1]! + (end[1] - from[1]!) * u,
            ]);
        };
        for (const u of [0.25, 0.5, 0.75]) {
            const first = walk(framePart(frame, 0, s), A, C, u);
            const second = walk(framePart(frame, s, 1), C, B, u);
            const w1 = whole(s * u);
            const w2 = whole(s + (1 - s) * u);
            expect(first[0]).toBeCloseTo(w1[0], 9);
            expect(first[1]).toBeCloseTo(w1[1], 9);
            expect(second[0]).toBeCloseTo(w2[0], 9);
            expect(second[1]).toBeCloseTo(w2[1], 9);
        }
        // A middle part is the whole's from its start to its end
        const middle = framePart(frame, 0.2, 0.7);
        expect(middle.turn).toBeCloseTo(2.5 * 0.5, 12);
    });
});

describe("a mark put in between two", () => {
    it("keeps the turn its own edit drew; the later mark keeps the rest", () => {
        const spun = withDrawnTurn(turned(box, QUARTER), 2 * Math.PI + QUARTER);
        // Halfway, as the box stood (a nudge on a held page): no turn, and the spin stays after
        const shares = shareOfTurn(
            mark(8, box),
            mark(12, box),
            mark(16, spun),
        )!;
        expect(shares.mid).toBe(0);
        expect(shares.after).toBeCloseTo(2 * Math.PI + QUARTER, 12);
        // A whole turn clockwise after it doesn't move onto it either way round
        for (const whole of [2 * Math.PI, -2 * Math.PI]) {
            const one = shareOfTurn(
                mark(8, box),
                mark(12, box),
                mark(16, withDrawnTurn(box, whole)),
            )!;
            expect(one.mid).toBe(0);
            expect(one.after).toBeCloseTo(whole, 12);
        }
        // Turned a quarter itself, a quarter of the way: its own quarter, and the rest after
        const early = shareOfTurn(
            mark(8, box),
            mark(10, turned(box, QUARTER)),
            mark(16, spun),
        )!;
        expect(early.mid).toBeCloseTo(QUARTER, 12);
        expect(early.after).toBeCloseTo(2 * Math.PI, 12);
        // No turn between the two: nothing to share
        expect(
            shareOfTurn(mark(8, box), mark(12, box), mark(16, box)),
        ).toBeNull();
    });
});
