/**
 * Swing flags in the window: a swing flag and a pair of them playing the
 * swing circles through the real bake, both silks read back as they are
 * drawn. Both poles stay out of the performer, no silk goes into the
 * ground, and a count jumped to draws as it does played.
 */
import * as THREE from "three";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
    SilkStage,
    flagLook,
    type StageAssets,
    type StageCue,
    type StageFamily,
    type StageOptions,
} from "./silkStage";
import { stageAssets } from "./silkStageAssets";
import { FRAME, inBody, measure } from "./silkMeasures";

/** Meters a count at 120 bpm: an 8 to 5 step. */
const STEP = 0.57;
const forward = (k: number) => [0, STEP * Math.max(0, k - 6)] as const;

let assets: StageAssets;
const stages: SilkStage[] = [];
beforeAll(async () => {
    assets = await stageAssets();
});
afterEach(() => {
    for (const s of stages.splice(0)) s.dispose();
});
function stageOf(o: Omit<StageOptions, "assets">): SilkStage {
    const s = new SilkStage({ assets, ...o });
    stages.push(s);
    return s;
}

const FIGURES = [
    "frontCircle",
    "sideCircle",
    "overheadCircle",
    "figureEight",
] as const;
const FAMILIES: StageFamily[] = ["swingFlag", "doubleSwingFlag"];
const swing = (family: StageFamily, cues: StageCue[], o = {}) =>
    stageOf({
        family,
        look: flagLook(family as "swingFlag" | "doubleSwingFlag"),
        cues,
        ...o,
    });
const figure = (value: string, length: number): StageCue[] => [
    { from: 8, to: 8 + length, value },
];
const silksOf = (family: StageFamily) =>
    family === "doubleSwingFlag" ? [0, 1] : [0];

/** The most a pole goes into the body over the counts, m (below 0: it stays out), its points from the butt to the tip along its sleeve's line. */
function poleIn(stage: SilkStage, i: number, from: number, to: number): number {
    let most = -Infinity;
    const p = new THREE.Vector3();
    for (let c = from; c <= to; c += FRAME) {
        stage.set(c);
        const s = stage.silk(i);
        const [top, bottom] = [s.point(0, 1), s.point(0, 0)];
        // Include both ends of the 52 in pole, with 8 in below the sleeve.
        const reach = 8 / 44;
        for (let j = 0; j <= 14; j++) {
            const v = -reach + (j / 14) * (1 + reach);
            p.copy(bottom).lerp(top, v);
            most = Math.max(most, inBody(p, 1.75));
        }
    }
    return most;
}

describe("swing flags playing their circles", () => {
    for (const family of FAMILIES)
        for (const name of FIGURES)
            it(`${family} ${name}: both poles and silks clear of the body and the ground`, () => {
                for (const path of [undefined, forward]) {
                    const stage = swing(family, figure(name, 4), { path });
                    for (const i of silksOf(family)) {
                        const m = measure(stage, 7, 14, { i });
                        expect(m.lowest, `${i} lowest`).toBeGreaterThan(0);
                        expect(m.deepest, `${i} deepest`).toBeLessThan(0.02);
                        expect(
                            poleIn(stage, i, 7, 14),
                            `${i} pole`,
                        ).toBeLessThan(0);
                    }
                }
            });

    for (const family of FAMILIES)
        for (const turns of [1, 2])
            it(`${family} toss, a ${turns}: both poles and silks clear of the body and the ground`, () => {
                for (const path of [undefined, forward]) {
                    const stage = swing(
                        family,
                        [
                            {
                                from: 8,
                                to: 10,
                                value: "toss",
                                settings: { turns },
                            },
                        ],
                        { path },
                    );
                    for (const i of silksOf(family)) {
                        const m = measure(stage, 6, 13, { i });
                        expect(m.lowest, `${i} lowest`).toBeGreaterThan(0);
                        expect(m.deepest, `${i} deepest`).toBeLessThan(0.02);
                        expect(
                            poleIn(stage, i, 6, 13),
                            `${i} pole`,
                        ).toBeLessThan(0);
                    }
                }
            });

    it("a pair's second silk is drawn on the left hand, the first's mirror image at rest", () => {
        const stage = swing("doubleSwingFlag", []);
        stage.set(4);
        const [a, b] = [stage.silk(0), stage.silk(1)];
        const [ta, tb] = [a.point(0, 1), b.point(0, 1)];
        expect(ta.x).toBeLessThan(-0.3);
        expect(tb.x).toBeGreaterThan(0.3);
        expect(tb.x).toBeCloseTo(-ta.x, 1);
        expect(tb.y).toBeCloseTo(ta.y, 1);
    });

    it("draws a count jumped to as it draws it played, both silks", () => {
        const o = {
            family: "doubleSwingFlag" as const,
            look: flagLook("doubleSwingFlag"),
            cues: [
                ...figure("sideCircle", 4),
                { from: 14, to: 18, value: "figureEight" },
            ],
            path: forward,
        };
        const points = (s: SilkStage) =>
            [0, 1].flatMap((i) => {
                const silk = s.silk(i);
                return [0, 0.5, 1].flatMap((u) =>
                    [0, 1].flatMap((v) => silk.point(u, v).toArray()),
                );
            });
        const played = stageOf(o);
        const seen = new Map<number, number[]>();
        for (let f = 0; f < 600; f++) {
            const c = f * FRAME;
            played.set(c);
            if (f % 41 === 0) seen.set(c, points(played));
        }
        const jumped = stageOf(o);
        const counts = [...seen.keys()].sort(
            (a, b) => ((a * 7919) % 13) - ((b * 7919) % 13),
        );
        for (const c of counts) {
            jumped.set(c);
            expect(points(jumped), `count ${c}`).toEqual(seen.get(c));
        }
    });
});
