// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import {
    EXTRA_EFFECTS_STORAGE_KEY,
    extraEffectsActive,
    extraEffectsBlock,
    extraEffectsTime,
    loadExtraEffects,
    parseExtraEffects,
    saveExtraEffects,
    setExtraEffectsTime,
    type ExtraEffectsInputs,
} from "../extraEffectsPreference";

function memoryStorage(): Storage {
    const data = new Map<string, string>();
    return {
        get length() {
            return data.size;
        },
        clear: () => data.clear(),
        getItem: (key) => data.get(key) ?? null,
        key: (index) => [...data.keys()][index] ?? null,
        removeItem: (key) => void data.delete(key),
        setItem: (key, value) => void data.set(key, String(value)),
    };
}

const onAtHigh: ExtraEffectsInputs = {
    extraEffects: true,
    quality: "high",
    qualityMode: "high",
    autoLowered: false,
    softwareGl: false,
};

describe("extra effects preference", () => {
    it("is off unless the saved value is exactly on", () => {
        expect(parseExtraEffects(null)).toBe(false);
        expect(parseExtraEffects("off")).toBe(false);
        expect(parseExtraEffects("true")).toBe(false);
        expect(parseExtraEffects(true)).toBe(false);
        expect(parseExtraEffects("on")).toBe(true);
        expect(loadExtraEffects(memoryStorage())).toBe(false);
    });

    it("round-trips a saved choice", () => {
        const storage = memoryStorage();
        saveExtraEffects(true, storage);
        expect(storage.getItem(EXTRA_EFFECTS_STORAGE_KEY)).toBe("on");
        expect(loadExtraEffects(storage)).toBe(true);
        saveExtraEffects(false, storage);
        expect(loadExtraEffects(storage)).toBe(false);
    });

    it("stays off, without throwing, when storage throws", () => {
        const broken = {
            getItem: () => {
                throw new Error("blocked");
            },
            setItem: () => {
                throw new Error("blocked");
            },
        } as unknown as Storage;
        expect(loadExtraEffects(broken)).toBe(false);
        expect(() => saveExtraEffects(true, broken)).not.toThrow();
    });
});

describe("extra effects gate", () => {
    it("draws at high quality on a graphics card, chosen or automatic", () => {
        expect(extraEffectsBlock(onAtHigh)).toBeNull();
        expect(extraEffectsActive(onAtHigh)).toBe(true);
        expect(extraEffectsActive({ ...onAtHigh, qualityMode: "auto" })).toBe(
            true,
        );
    });

    it("never draws while the choice is off", () => {
        expect(extraEffectsActive({ ...onAtHigh, extraEffects: false })).toBe(
            false,
        );
    });

    it("is blocked at low quality, and says the viewer chose it", () => {
        const low = {
            ...onAtHigh,
            quality: "low",
            qualityMode: "low",
        } as const;
        expect(extraEffectsBlock(low)).toBe("lowQuality");
        expect(extraEffectsActive(low)).toBe(false);
    });

    it("is blocked after Automatic lowered the quality, and says so", () => {
        const lowered = {
            ...onAtHigh,
            quality: "low",
            qualityMode: "auto",
            autoLowered: true,
        } as const;
        expect(extraEffectsBlock(lowered)).toBe("autoLowered");
        expect(extraEffectsActive(lowered)).toBe(false);
    });

    it("is blocked on software WebGL whatever the quality says", () => {
        const software = { ...onAtHigh, softwareGl: true };
        expect(extraEffectsBlock(software)).toBe("software");
        expect(extraEffectsActive(software)).toBe(false);
        expect(
            extraEffectsBlock({
                ...software,
                quality: "low",
                qualityMode: "low",
            }),
        ).toBe("software");
    });
});

describe("extra effects time", () => {
    afterEach(() => setExtraEffectsTime(null));

    it("follows the frame clock unless a time is fixed", () => {
        expect(extraEffectsTime(12.5)).toBe(12.5);
        setExtraEffectsTime(3);
        expect(extraEffectsTime(12.5)).toBe(3);
        setExtraEffectsTime(null);
        expect(extraEffectsTime(7)).toBe(7);
    });
});
