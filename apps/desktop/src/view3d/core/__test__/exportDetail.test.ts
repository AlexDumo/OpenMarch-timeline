import { afterEach, describe, expect, it } from "vitest";
import { fullDetail, setFullDetail } from "../exportDetail";
import { isNearPitItem } from "../pit/pitModels";
import { bloomLevelSizes, sceneSamples } from "../post/pipeline";
import { isNearCarrier } from "@/view3d/window/performers/marchers/hornSet";

const FAR_CAMERA = [0, 30, 500] as const;
const UHD = [3840, 2160] as const;

describe("full detail for a video export (#1522)", () => {
    afterEach(() => setFullDetail(false));

    it("is off unless an export turns it on", () => {
        expect(fullDetail()).toBe(false);
    });

    it("keeps far instruments and props at full detail", () => {
        expect(isNearCarrier(0, 0, FAR_CAMERA, false)).toBe(false);
        expect(isNearPitItem(0, 0, FAR_CAMERA, false, 4.5)).toBe(false);
        setFullDetail(true);
        expect(isNearCarrier(0, 0, FAR_CAMERA, false)).toBe(true);
        expect(isNearPitItem(0, 0, FAR_CAMERA, false, 4.5)).toBe(true);
    });

    it("keeps smooth edges and full-size bloom on a 4K picture", () => {
        expect(sceneSamples(...UHD)).toBe(0);
        const live = bloomLevelSizes(...UHD)[0];
        setFullDetail(true);
        expect(sceneSamples(...UHD)).toBe(4);
        const full = bloomLevelSizes(...UHD)[0];
        expect(full[0]).toBe(live[0] * 2);
    });
});
