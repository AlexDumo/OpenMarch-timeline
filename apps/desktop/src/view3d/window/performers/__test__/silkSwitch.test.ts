import { afterEach, describe, expect, it, vi } from "vitest";
import {
    installSilkSwitch,
    silkFromSearch,
    useSilkSwitch,
} from "../silkSwitch";

describe("the silks' development switch", () => {
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetModules();
        useSilkSwitch.getState().setMomentum(false);
    });

    it("draws today's silks until it is turned on", () => {
        expect(useSilkSwitch.getState().momentum).toBe(false);
        const off = installSilkSwitch();
        expect(window.silkMomentum?.()).toBe(true);
        expect(useSilkSwitch.getState().momentum).toBe(true);
        expect(window.silkMomentum?.(false)).toBe(false);
        expect(useSilkSwitch.getState().momentum).toBe(false);
        off();
        expect(window.silkMomentum).toBeUndefined();
    });

    it("reads a page's address", () => {
        expect(silkFromSearch("?silk=momentum&x=1")).toBe(true);
        expect(silkFromSearch("?silk=today")).toBe(false);
        expect(silkFromSearch("")).toBe(false);
    });

    it("isn't there in a production build", async () => {
        vi.resetModules();
        vi.stubEnv("DEV", false);
        vi.stubEnv("VITE_VIEW3D_WEB_PREVIEW", "");
        const built = await import("../silkSwitch");
        expect(built.SILK_SWITCH_AVAILABLE).toBe(false);
        built.installSilkSwitch();
        expect(window.silkMomentum).toBeUndefined();
        built.useSilkSwitch.getState().setMomentum(true);
        expect(built.useSilkSwitch.getState().momentum).toBe(false);
    });
});
