// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ShaderMaterial } from "three";
import { MAX_BEAM_LIGHTS, type BeamLight } from "../../post/extraEffects";
import { AIR_MOTES, airMoteSeeds, buildAirMotes } from "../airMotes";

const beam: BeamLight = {
    position: [0, 20, 0],
    axis: [0, -1, 0],
    halfAngle: 0.3,
    lampHalfAngle: 0.5,
    range: 20,
    color: [1, 1, 1],
};
const total = AIR_MOTES.drifting + MAX_BEAM_LIGHTS * AIR_MOTES.perSwarm;

describe("airMoteSeeds", () => {
    it("is the same cloud every time", () => {
        expect(airMoteSeeds()).toEqual(airMoteSeeds());
    });

    it("has the drifting motes first, then a swarm for each lamp", () => {
        const { position, seed } = airMoteSeeds();
        expect(position).toHaveLength(total * 3);
        expect(seed).toHaveLength(total * 4);
        const lampOf = (i: number) => seed[i * 4 + 3];
        expect(lampOf(0)).toBe(-1);
        expect(lampOf(AIR_MOTES.drifting - 1)).toBe(-1);
        expect(lampOf(AIR_MOTES.drifting)).toBe(0);
        expect(lampOf(total - 1)).toBe(MAX_BEAM_LIGHTS - 1);
    });

    it("keeps every mote a speck: a few centimeters at most", () => {
        const { seed } = airMoteSeeds();
        for (let i = 0; i < total; i++) {
            expect(seed[i * 4 + 2]).toBeGreaterThan(0.01);
            expect(seed[i * 4 + 2]).toBeLessThan(0.06);
        }
    });
});

describe("buildAirMotes", () => {
    it("is one draw call that stays hidden until a lamp is lit", () => {
        const motes = buildAirMotes();
        expect(motes.count).toBe(total);
        expect(motes.object.name).toBe("view3d.airMotes");
        expect(motes.object.visible).toBe(false);
        motes.update([], 0, false);
        expect(motes.object.visible).toBe(false);
        motes.update([beam], 0, false);
        expect(motes.object.visible).toBe(true);
        motes.update([], 1, true);
        expect(motes.object.visible).toBe(false);
        motes.dispose();
    });

    it("swarms at the lamps only outdoors", () => {
        const motes = buildAirMotes();
        const uniforms = (motes.object.material as ShaderMaterial).uniforms;
        motes.update([beam], 2, false);
        expect(uniforms.uSwarm.value).toBe(0);
        expect(uniforms.uTime.value).toBe(2);
        expect(uniforms.uCount.value).toBe(1);
        motes.update([beam], 2, true);
        expect(uniforms.uSwarm.value).toBeGreaterThan(0);
        motes.dispose();
    });
});
