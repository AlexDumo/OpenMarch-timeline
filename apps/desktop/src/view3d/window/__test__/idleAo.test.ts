// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
    AO_FRAMES,
    STILL_FRAMES,
    aoStrength,
    createIdleAoState,
    idleAoAllowed,
    idleAoSwitch,
    stepIdleAo,
    viewsDiffer,
    type IdleAoInputs,
    type IdleAoStep,
} from "../idleAo";
import { TIERS } from "../qualityTiers";

const still: IdleAoInputs = {
    enabled: true,
    viewChanged: false,
    sceneMoving: false,
};
const moving: IdleAoInputs = { ...still, viewChanged: true };

/** Steps until nothing asks for another frame (or `max` frames). */
function runUntilIdle(
    state = createIdleAoState(),
    inputs: IdleAoInputs = still,
    max = 1000,
): IdleAoStep[] {
    const steps: IdleAoStep[] = [];
    for (let i = 0; i < max; i++) {
        const step = stepIdleAo(state, inputs);
        steps.push(step);
        if (!step.wantsFrame) break;
    }
    return steps;
}

describe("stepIdleAo", () => {
    it("draws no occlusion while the camera moves, and keeps watching for the stop", () => {
        const state = createIdleAoState();
        for (let i = 0; i < 50; i++) {
            const step = stepIdleAo(state, moving);
            expect(step.accumulate).toBe(false);
            expect(step.strength).toBe(0);
            expect(step.wantsFrame).toBe(true);
        }
    });

    it("draws none while the show plays or what casts settles", () => {
        const state = createIdleAoState();
        for (let i = 0; i < 50; i++)
            expect(
                stepIdleAo(state, { ...still, sceneMoving: true }).strength,
            ).toBe(0);
    });

    it("waits a few still frames, then averages a bounded number of frames and stops asking", () => {
        const state = createIdleAoState();
        stepIdleAo(state, moving);
        const steps = runUntilIdle(state);
        expect(steps).toHaveLength(STILL_FRAMES - 1 + AO_FRAMES);
        expect(
            steps.slice(0, STILL_FRAMES - 1).every((s) => !s.accumulate),
        ).toBe(true);
        const drawn = steps.filter((s) => s.accumulate);
        expect(drawn.map((s) => s.sample)).toEqual(
            Array.from({ length: AO_FRAMES }, (_, i) => i),
        );
        // It fades in as it settles, and the last frame is the whole of it.
        const strengths = drawn.map((s) => s.strength);
        expect(strengths).toEqual([...strengths].sort((a, b) => a - b));
        expect(strengths[strengths.length - 1]).toBe(1);
        expect(steps[steps.length - 1].converged).toBe(true);
        expect(AO_FRAMES + STILL_FRAMES).toBeLessThanOrEqual(16);
    });

    it("reuses the converged average on later frames, asking for nothing", () => {
        const state = createIdleAoState();
        runUntilIdle(state);
        for (let i = 0; i < 10; i++) {
            const step = stepIdleAo(state, still);
            expect(step).toMatchObject({
                accumulate: false,
                strength: 1,
                wantsFrame: false,
                converged: true,
            });
        }
    });

    it("starts over after any change", () => {
        const state = createIdleAoState();
        runUntilIdle(state);
        expect(stepIdleAo(state, moving).strength).toBe(0);
        const again = runUntilIdle(state);
        expect(again.filter((s) => s.accumulate)[0].sample).toBe(0);
        stepIdleAo(state, { ...still, sceneMoving: true });
        expect(state.samples).toBe(0);
    });

    it("does nothing, and asks for nothing, when it is off", () => {
        const state = createIdleAoState();
        runUntilIdle(state);
        const step = stepIdleAo(state, { ...still, enabled: false });
        expect(step).toMatchObject({
            accumulate: false,
            strength: 0,
            wantsFrame: false,
        });
        expect(state.samples).toBe(0);
    });

    it("fades in linearly over the averaged frames", () => {
        expect(aoStrength(0)).toBe(0);
        expect(aoStrength(AO_FRAMES / 2)).toBeCloseTo(0.5);
        expect(aoStrength(AO_FRAMES * 3)).toBe(1);
    });
});

describe("idleAoAllowed", () => {
    const gate = {
        supported: true,
        switchedOn: true,
        focusing: false,
        onBattery: false,
    };

    it("is on for High only", () => {
        expect(
            TIERS.filter((tier) => idleAoAllowed({ ...gate, tier })),
        ).toEqual(["high"]);
    });

    it("is off without support, when switched off, while focusing and on battery", () => {
        for (const off of [
            { supported: false },
            { switchedOn: false },
            { focusing: true },
            { onBattery: true },
        ])
            expect(idleAoAllowed({ ...gate, tier: "high", ...off })).toBe(
                false,
            );
    });
});

describe("idleAoSwitch", () => {
    it("is on by default, the URL winning over storage", () => {
        expect(idleAoSwitch("", null)).toBe(true);
        expect(idleAoSwitch("", "off")).toBe(false);
        expect(idleAoSwitch("?view3dAo=1", "off")).toBe(true);
        expect(idleAoSwitch("?view3dAo=0", null)).toBe(false);
        expect(idleAoSwitch("?view3dAo=off&x=1", "on")).toBe(false);
        expect(idleAoSwitch("?view3dAo=maybe", null)).toBe(true);
    });
});

describe("viewsDiffer", () => {
    it("sees a real move but not float noise", () => {
        const a = [1, 0, 0, 120.5, 0.25, 1920];
        expect(viewsDiffer(a, [...a])).toBe(false);
        expect(viewsDiffer(a, [1, 0, 0, 120.5 + 1e-7, 0.25, 1920])).toBe(false);
        expect(viewsDiffer(a, [1, 0, 0, 120.6, 0.25, 1920])).toBe(true);
        expect(viewsDiffer(a, [1, 0, 0, 120.5, 0.25, 1919])).toBe(true);
        expect(viewsDiffer(a, a.slice(1))).toBe(true);
    });
});
