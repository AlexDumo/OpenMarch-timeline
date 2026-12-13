import { describe, expect, it } from "vitest";
import {
    isCloseWindowShortcut,
    type ShortcutInput,
} from "../close-window-shortcut";

const press = (overrides: Partial<ShortcutInput>): ShortcutInput => ({
    type: "keyDown",
    key: "w",
    meta: false,
    control: false,
    alt: false,
    shift: false,
    ...overrides,
});

describe("isCloseWindowShortcut", () => {
    it("is Cmd+W on macOS", () => {
        expect(isCloseWindowShortcut(press({ meta: true }), true)).toBe(true);
        expect(
            isCloseWindowShortcut(press({ meta: true, key: "W" }), true),
        ).toBe(true);
        expect(isCloseWindowShortcut(press({ control: true }), true)).toBe(
            false,
        );
    });

    it("is Ctrl+W on Windows and Linux", () => {
        expect(isCloseWindowShortcut(press({ control: true }), false)).toBe(
            true,
        );
        expect(isCloseWindowShortcut(press({ meta: true }), false)).toBe(false);
    });

    it("ignores a plain W, other modifiers, other keys and key up", () => {
        expect(isCloseWindowShortcut(press({}), true)).toBe(false);
        expect(
            isCloseWindowShortcut(press({ meta: true, shift: true }), true),
        ).toBe(false);
        expect(
            isCloseWindowShortcut(press({ meta: true, alt: true }), true),
        ).toBe(false);
        expect(
            isCloseWindowShortcut(press({ meta: true, control: true }), true),
        ).toBe(false);
        expect(
            isCloseWindowShortcut(press({ meta: true, key: "q" }), true),
        ).toBe(false);
        expect(
            isCloseWindowShortcut(press({ meta: true, type: "keyUp" }), true),
        ).toBe(false);
    });
});
