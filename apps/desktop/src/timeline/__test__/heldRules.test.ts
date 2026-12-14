// @vitest-environment node
import { describe, expect, it } from "vitest";
import { windowWinsOverHold } from "../heldRules";

describe("windowWinsOverHold (R2, M6, #1460)", () => {
    const hold = { start: 16 };

    it("a window starting at or after the hold's start wins: the marcher walks", () => {
        expect(windowWinsOverHold(16, hold)).toBe(true);
        expect(windowWinsOverHold(17, hold)).toBe(true);
        expect(windowWinsOverHold(24, hold)).toBe(true);
    });

    it("only a window starting before the hold's start moves the whole hold", () => {
        expect(windowWinsOverHold(15, hold)).toBe(false);
        expect(windowWinsOverHold(8, hold)).toBe(false);
    });
});
