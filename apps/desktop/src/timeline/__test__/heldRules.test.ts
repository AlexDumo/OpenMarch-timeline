// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { useLabVariantStore } from "@/lab/labVariant";
import {
    basicEditWindowStart,
    heldEditRule,
    windowWinsOverHold,
} from "../heldRules";

afterEach(() => useLabVariantStore.setState({ variant: null }));

describe("heldEditRule (#1460)", () => {
    it("is A (the hold moves) with no version picked, and B only for walks", () => {
        expect(heldEditRule()).toBe("holdMoves");
        useLabVariantStore.setState({ variant: "hold-moves" });
        expect(heldEditRule()).toBe("holdMoves");
        useLabVariantStore.setState({ variant: "walks" });
        expect(heldEditRule()).toBe("walks");
    });
});

describe("windowWinsOverHold (R2, M6)", () => {
    const hold = { start: 16 };

    it("a window starting inside the hold wins", () => {
        expect(windowWinsOverHold(17, hold)).toBe(true);
        expect(windowWinsOverHold(24, hold)).toBe(true);
    });

    it("A: a window starting at or before the hold's start moves the hold", () => {
        expect(windowWinsOverHold(16, hold)).toBe(false);
        expect(windowWinsOverHold(8, hold)).toBe(false);
    });

    it("B: only a window starting before the hold's start moves the hold", () => {
        expect(windowWinsOverHold(16, hold, "walks")).toBe(true);
        expect(windowWinsOverHold(15, hold, "walks")).toBe(false);
    });
});

describe("basicEditWindowStart", () => {
    it("A: Basic has no window; B: the page's start", () => {
        expect(basicEditWindowStart(8, "holdMoves")).toBeUndefined();
        expect(basicEditWindowStart(8, "walks")).toBe(8);
    });
});
