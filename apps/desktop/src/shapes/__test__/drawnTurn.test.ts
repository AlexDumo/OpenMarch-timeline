// @vitest-environment node
import { describe, expect, it } from "vitest";
import { boxTool } from "../box/boxTool";
import { lineTool } from "../line/lineTool";
import { isLineParams } from "../line/lineGeometry";
import { DEFAULT_PIVOT, DEGREE } from "../frame/frame";
import {
    flipShape,
    frameControls,
    scrubTurn,
    shapeTurn,
    turnShape,
} from "../frame/gestures";
import { quarterTurn } from "../editor/chip";
import {
    DRAWN_TURN_LIMIT,
    drawnTurnOf,
    limitTurn,
    shortestTurn,
    turnBetween,
    turnSwept,
    withDrawnTurn,
} from "../frame/drawnTurn";
import { frameDrawing } from "../field/fieldModeBase";
import {
    openTool,
    pointerMove,
    press,
    release,
    type ToolState,
} from "../tool/toolMachine";
import { moveLive, openLive, pressLive, releaseLive } from "../placed/liveBox";
import type { PlacedBox } from "../placed/placedBox";
import type { AnyToolKind, ToolEnv } from "../tool/toolKind";
import type { ShapeContext, XY } from "../types";

/**
 * The turn as drawn (bean council D5, P3): the rotate gesture's signed sweep adds up in the
 * shape's `drawnTurn`, unwrapped, so a knob taken round one and a half times reads 540°; ⟳ adds a
 * quarter; a scrubbed turn counts from the turn it had, as far as it went; a typed one goes the
 * shortest way from the turn shown (it says where, not which way). With no hint a move turns the
 * shortest way, a half turn counterclockwise on screen. The shape's own rotation stays as it was,
 * in [0, 2π).
 */

const STEP = 10;
const half = STEP / 2;
const snapHalf = (v: number) => Math.round(v / half) * half;
const env: ToolEnv = {
    stepPx: STEP,
    snap: true,
    pull: true,
    constrain: false,
    gridSnap: (p) => ({ x: snapHalf(p.x), y: snapHalf(p.y) }),
    hitRadius: 3,
};
const ctx: ShapeContext = { stepPx: STEP, snapPoint: (p) => p };
const marchers = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
        id: i + 1,
        at: { x: 300 + i * 7, y: 300 },
        drillRank: i,
    }));
const N = 12;

/** A box of 12 drawn from (100, 100) to (160, 140) */
function drawnBox(): ToolState {
    let t = openTool(boxTool, marchers(N));
    t = press(t, { x: 100, y: 100 }, env);
    t = pointerMove(t, { x: 160, y: 140 }, env);
    return release(t, ctx);
}

/** The pointer `degrees` round `around` from `from`, clockwise on screen for positive */
function round(from: XY, around: XY, degrees: number): XY {
    const a = degrees * DEGREE;
    const dx = from.x - around.x;
    const dy = from.y - around.y;
    return {
        x: around.x + dx * Math.cos(a) - dy * Math.sin(a),
        y: around.y + dx * Math.sin(a) + dy * Math.cos(a),
    };
}

/** The knob of `t`'s shape pressed and taken `degrees` round its pivot in 10° steps */
function knobTurned(t: ToolState, degrees: number, release_ = true): ToolState {
    const knob = frameControls(t.kind, t.params, t.spots, env).knob;
    t = press(t, knob, env);
    expect(t.gesture).toMatchObject({ type: "rotate" });
    const center = (t.gesture as { pivot: XY }).pivot;
    const steps = Math.ceil(Math.abs(degrees) / 10);
    for (let i = 1; i <= steps; i++)
        t = pointerMove(t, round(knob, center, (degrees * i) / steps), env);
    return release_ ? release(t, ctx) : t;
}

const turnOf = (params: unknown) => drawnTurnOf(params) ?? 0;

describe("the turn a move plays", () => {
    it("is the shortest way with no hint, a half turn counterclockwise on screen", () => {
        expect(turnBetween(0, Math.PI / 2)).toBeCloseTo(Math.PI / 2, 12);
        expect(turnBetween(0, (3 * Math.PI) / 2)).toBeCloseTo(-Math.PI / 2, 12);
        expect(turnBetween(0, Math.PI)).toBe(-Math.PI);
        expect(turnBetween(Math.PI / 2, (3 * Math.PI) / 2)).toBe(-Math.PI);
        expect(shortestTurn(5.9, 0.1)).toBeCloseTo(0.1 + 2 * Math.PI - 5.9, 12);
    });

    it("is the turn as drawn when it ends where the shape is turned to, whole turns and all", () => {
        expect(turnBetween(0, Math.PI, Math.PI)).toBe(Math.PI);
        expect(turnBetween(0, Math.PI / 2, (5 * Math.PI) / 2)).toBe(
            (5 * Math.PI) / 2,
        );
        expect(turnBetween(0, Math.PI / 2, (-3 * Math.PI) / 2)).toBe(
            (-3 * Math.PI) / 2,
        );
        expect(turnBetween(0, 0, 2 * Math.PI)).toBe(2 * Math.PI);
        // A hint the marks no longer agree with (the mark before was turned since) is none
        expect(turnBetween(0, Math.PI / 2, Math.PI)).toBeCloseTo(
            Math.PI / 2,
            12,
        );
    });

    it("is kept within two whole turns, whole turns at a time", () => {
        expect(limitTurn(5 * Math.PI)).toBeCloseTo(3 * Math.PI, 12);
        expect(limitTurn(-6 * Math.PI)).toBeCloseTo(-4 * Math.PI, 12);
        expect(limitTurn(DRAWN_TURN_LIMIT)).toBe(DRAWN_TURN_LIMIT);
        expect(withDrawnTurn({ a: 1, drawnTurn: 2 }, 0)).toEqual({ a: 1 });
        expect(withDrawnTurn({ a: 1 }, 9 * Math.PI)).toEqual({
            a: 1,
            drawnTurn: expect.closeTo(3 * Math.PI, 12),
        });
    });
});

describe("the rotate knob", () => {
    it("adds up its sweep round one and a half times, the rotation itself kept in a turn", () => {
        const t = knobTurned(drawnBox(), 540);
        expect(turnOf(t.params)).toBeCloseTo(3 * Math.PI, 9);
        const { rotation } = boxTool.frameOf(t.params, N);
        expect(rotation).toBeCloseTo(Math.PI, 9);
        expect(rotation).toBeGreaterThanOrEqual(0);
        expect(rotation).toBeLessThan(2 * Math.PI);
        expect(turnBetween(0, rotation, drawnTurnOf(t.params))).toBeCloseTo(
            3 * Math.PI,
            9,
        );
    });

    it("counts counterclockwise as negative, and a second turn adds to the first", () => {
        let t = knobTurned(drawnBox(), -270);
        expect(turnOf(t.params)).toBeCloseTo((-3 * Math.PI) / 2, 9);
        expect(boxTool.frameOf(t.params, N).rotation).toBeCloseTo(
            Math.PI / 2,
            9,
        );
        t = knobTurned(t, 90);
        expect(turnOf(t.params)).toBeCloseTo(-Math.PI, 9);
    });

    it("stops adding past two whole turns, keeping where it ends", () => {
        const t = knobTurned(drawnBox(), 3 * 360 + 90);
        const turn = turnOf(t.params);
        expect(Math.abs(turn)).toBeLessThanOrEqual(DRAWN_TURN_LIMIT + 1e-9);
        expect(turn).toBeCloseTo(
            2 * 2 * Math.PI + Math.PI / 2 - 2 * Math.PI,
            9,
        );
    });

    it("turning back to where it started leaves no turn", () => {
        let t = knobTurned(drawnBox(), 90, false);
        const knob = frameControls(t.kind, t.params, t.spots, env).knob;
        const center = t.kind.frameOf(t.params, t.spots).center;
        for (let d = 80; d >= -90; d -= 10)
            t = pointerMove(t, round(knob, center, d), env);
        t = release(t, ctx);
        expect(drawnTurnOf(t.params)).toBeUndefined();
    });

    it("reads the turn as drawn once the drag has gone half a turn round", () => {
        let t = drawnBox();
        const knob = frameControls(t.kind, t.params, t.spots, env).knob;
        const center = t.kind.frameOf(t.params, t.spots).center;
        t = press(t, knob, env);
        const tip = (deg: number) => {
            for (let d = 10; d <= deg; d += 10)
                t = pointerMove(t, round(knob, center, d), env);
            return frameDrawing(
                t.kind,
                t.params,
                N,
                t.gesture,
                round(knob, center, deg),
                env,
            ).tip?.text;
        };
        expect(tip(90)).toBe("90°");
        expect(tip(450)).toBe("90° · turned +450°");
    });

    it("adds up on a Line too, whose turn reads from how it was drawn, and the Line stays readable", () => {
        let t = openTool(lineTool, marchers(6));
        t = press(t, { x: 100, y: 200 }, env);
        t = pointerMove(t, { x: 180, y: 200 }, env);
        t = release(t, ctx);
        t = knobTurned(t, 405);
        expect(turnOf(t.params)).toBeCloseTo(405 * DEGREE, 9);
        expect(shapeTurn(lineTool, t.params, 6)).toBeCloseTo(45 * DEGREE, 9);
        expect(isLineParams(t.params)).toBe(true);
    });

    it("adds up on a placed shape the same way", () => {
        const drawn = drawnBox();
        const box = {
            kind: boxTool as AnyToolKind,
            params: drawn.params,
            spots: N,
        } as PlacedBox;
        let live = openLive(box);
        const knob = frameControls(boxTool, live.params, N, env).knob;
        const center = boxTool.frameOf(live.params, N).center;
        live = pressLive(live, knob, env)!;
        for (let d = 10; d <= 450; d += 10)
            live = moveLive(live, round(knob, center, d), env);
        const { live: done, changed } = releaseLive(live, null);
        expect(changed).toBe(true);
        expect(turnOf(done.params)).toBeCloseTo((5 * Math.PI) / 2, 9);
    });

    it("a whole turn round is a change to save: the frame is the same, the move wheels", () => {
        const drawn = drawnBox();
        const box = {
            kind: boxTool as AnyToolKind,
            params: drawn.params,
            spots: N,
        } as PlacedBox;
        let live = openLive(box);
        const knob = frameControls(boxTool, live.params, N, env).knob;
        const center = boxTool.frameOf(live.params, N).center;
        live = pressLive(live, knob, env)!;
        for (let d = 10; d <= 360; d += 10)
            live = moveLive(live, round(knob, center, d), env);
        const { live: done, changed } = releaseLive(live, null);
        expect(boxTool.frameOf(done.params, N)).toEqual(
            boxTool.frameOf(drawn.params, N),
        );
        expect(turnOf(done.params)).toBeCloseTo(2 * Math.PI, 9);
        expect(changed).toBe(true);
    });
});

describe("a drag of the knob out and back", () => {
    it("on a shape already turned is no change: its turns differ only by rounding", () => {
        const at30 = turnShape(
            boxTool,
            drawnBox().params,
            N,
            30 * DEGREE,
            DEFAULT_PIVOT,
            { ...env, snap: false },
        );
        const box = {
            kind: boxTool as AnyToolKind,
            params: at30,
            spots: N,
        } as PlacedBox;
        let live = openLive(box);
        const knob = frameControls(boxTool, live.params, N, env).knob;
        const center = boxTool.frameOf(live.params, N).center;
        live = pressLive(live, knob, env)!;
        for (const d of [15, 30, 45, 30, 15, 0])
            live = moveLive(live, round(knob, center, d), env);
        const { changed } = releaseLive(live, null);
        expect(changed).toBe(false);
    });
});

describe("the editor's turns", () => {
    const flat = { ...env, snap: false };

    it("⟳ adds a quarter clockwise each press, so two make a half turn clockwise", () => {
        const p = drawnBox().params;
        const once = quarterTurn(boxTool, p, N, env);
        const twice = quarterTurn(boxTool, once, N, env);
        expect(turnOf(once)).toBeCloseTo(Math.PI / 2, 12);
        expect(turnOf(twice)).toBeCloseTo(Math.PI, 12);
        expect(
            turnBetween(0, boxTool.frameOf(twice, N).rotation, turnOf(twice)),
        ).toBeCloseTo(Math.PI, 9);
    });

    it("a turn to an angle counts from the turn shown, as far as it went", () => {
        const at30 = turnShape(
            boxTool,
            drawnBox().params,
            N,
            30 * DEGREE,
            DEFAULT_PIVOT,
            flat,
        );
        expect(turnOf(at30)).toBeCloseTo(30 * DEGREE, 12);
        const turned = turnShape(
            boxTool,
            at30,
            N,
            300 * DEGREE,
            DEFAULT_PIVOT,
            flat,
        );
        expect(turnOf(turned)).toBeCloseTo(300 * DEGREE, 12);
        const back = turnShape(boxTool, turned, N, 0, DEFAULT_PIVOT, flat);
        expect(drawnTurnOf(back)).toBeUndefined();
    });

    it("a typed turn goes the shortest way from the turn shown: it says where, not which way", () => {
        const at30 = turnShape(
            boxTool,
            drawnBox().params,
            N,
            30 * DEGREE,
            DEFAULT_PIVOT,
            flat,
        );
        const typed = turnShape(
            boxTool,
            at30,
            N,
            300 * DEGREE,
            DEFAULT_PIVOT,
            flat,
            true,
        );
        // 300° is 60° counterclockwise of 0°: 30° back, then 60° more
        expect(turnOf(typed)).toBeCloseTo(-60 * DEGREE, 12);
        expect(boxTool.frameOf(typed, N).rotation).toBeCloseTo(300 * DEGREE, 9);
        // A turn already drawn on the mark stays; the typed part adds the shortest way
        const spun = scrubTurn(boxTool, at30, N, 720, DEFAULT_PIVOT, env);
        expect(turnOf(spun)).toBeCloseTo(390 * DEGREE, 9);
        const typedOn = turnShape(
            boxTool,
            spun,
            N,
            45 * DEGREE,
            DEFAULT_PIVOT,
            flat,
            true,
        );
        expect(turnOf(typedOn)).toBeCloseTo(405 * DEGREE, 9);
    });

    it("a scrubbed turn adds as far as it went, past a whole turn", () => {
        const p = drawnBox().params;
        // 2 px a degree: 900 px is 450°
        const scrubbed = scrubTurn(boxTool, p, N, 900, DEFAULT_PIVOT, env);
        expect(turnOf(scrubbed)).toBeCloseTo(450 * DEGREE, 9);
        expect(boxTool.frameOf(scrubbed, N).rotation).toBeCloseTo(
            90 * DEGREE,
            9,
        );
    });

    it("a flip is no turn, and other edits keep the turn as drawn", () => {
        const turned = quarterTurn(boxTool, drawnBox().params, N, env);
        const flipped = flipShape(
            boxTool,
            turned,
            N,
            "across",
            DEFAULT_PIVOT,
            env,
        );
        expect(turnOf(flipped)).toBeCloseTo(Math.PI / 2, 12);
        expect(turnSwept(turned, flipped)).toBe(0);
        // A kind that built its params again dropped it: no sweep, as if nothing turned
        const { drawnTurn: _gone, ...rebuilt } = turned as {
            drawnTurn?: number;
        };
        expect(turnSwept(turned, rebuilt)).toBe(0);
    });
});
