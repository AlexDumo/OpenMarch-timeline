import { describe, expect, it } from "vitest";
import { Group, SpotLight } from "three";
import { EXTRA_LOOK, type BeamSource } from "@/view3d/core/post";
import {
    beamSourcesOf,
    hazeLampSources,
    spotLightsOf,
} from "../useExtraEffects";

function spotAt(x: number, intensity: number) {
    const spot = new SpotLight(0xffffff, intensity, 0, 0.4);
    spot.position.set(x, 10, 0);
    spot.target.position.set(x, 0, 0);
    return spot;
}

describe("beamSourcesOf", () => {
    it("reads the lit, visible spots where they stand in the world", () => {
        const root = new Group();
        root.position.set(5, 0, 0);
        const lit = spotAt(1, 50);
        const off = spotAt(2, 0);
        const hidden = spotAt(3, 50);
        hidden.visible = false;
        for (const spot of [lit, off, hidden]) root.add(spot, spot.target);
        root.updateMatrixWorld(true);

        expect(spotLightsOf(root)).toHaveLength(3);
        const sources = beamSourcesOf(spotLightsOf(root));
        expect(sources).toHaveLength(1);
        expect(sources[0].position).toEqual([6, 10, 0]);
        expect(sources[0].target).toEqual([6, 0, 0]);
        expect(sources[0].angle).toBe(0.4);
        expect(sources[0].intensity).toBe(50);
    });
});

describe("hazeLampSources", () => {
    const lamps = [
        { position: [0, 18, 0], target: [0, 0, 0], power: 1 },
        { position: [6, 18, 0], target: [6, 0, 0], power: 0.5 },
    ] as const;
    const spot = (intensity: number, r: number): BeamSource => ({
        position: [0, 30, 0],
        target: [0, 0, 0],
        angle: 1,
        intensity,
        color: [r, 1, 1],
    });

    it("is dark while none of the kit's spots is lit", () => {
        expect(hazeLampSources(lamps, [])).toEqual([]);
    });

    it("glows at each lamp in the brightest spot's color", () => {
        const sources = hazeLampSources(lamps, [spot(10, 0.2), spot(40, 0.9)]);
        expect(sources.map((s) => s.position)).toEqual([
            [0, 18, 0],
            [6, 18, 0],
        ]);
        expect(sources.map((s) => s.intensity)).toEqual([1, 0.5]);
        expect(sources[0].color).toEqual([0.9, 1, 1]);
        expect(sources[0].angle).toBe(EXTRA_LOOK.hazeLampAngle);
    });
});
