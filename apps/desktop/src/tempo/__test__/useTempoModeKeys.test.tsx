import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ShortcutDispatcher from "@/shortcuts/ShortcutDispatcher";
import { hasActionHandler, runAction } from "@/shortcuts/registry";
import { useShortcutOverridesStore } from "@/stores/ShortcutOverridesStore";
import { useTempoModeKeys } from "../useTempoModeKeys";
import { useTapTempoAction } from "../useTapTempoAction";
import { useTempoModeStore } from "../tempoModeStore";
import { useTempoUi } from "../tempoUi";

// Tablet 3.5 (#888): Shift+T and tempo mode's key guard belong to the timeline panel, not the
// Edit music button, which the touch transport doesn't show. #1061: Shift+T (Edit music) and
// T (tap tempo) are the toggleTempoMode and tapTempo actions' keys, so the shortcut list shows
// them and Settings can change them.

function TimelinePanel() {
    useTempoModeKeys();
    return null;
}

/** Tempo mode's lanes, which hold tap tempo's key while they're shown */
function TempoLanes() {
    useTapTempoAction();
    return null;
}

const renderPanel = (lanes = false) =>
    render(
        <>
            <ShortcutDispatcher />
            <TimelinePanel />
            {lanes && <TempoLanes />}
        </>,
    );

const shiftT = () =>
    act(() => {
        fireEvent.keyDown(document.body, {
            key: "T",
            code: "KeyT",
            shiftKey: true,
        });
    });

afterEach(() => {
    cleanup();
    act(() => {
        useTempoModeStore.getState().setOn(false);
        useShortcutOverridesStore.getState().resetAll();
        useTempoUi.setState({ tapOpen: false, tapTimes: [] });
    });
    document.body.innerHTML = "";
});

describe("useTempoModeKeys", () => {
    it("Shift+T turns tempo mode on and off", () => {
        renderPanel();
        expect(useTempoModeStore.getState().on).toBe(false);
        shiftT();
        expect(useTempoModeStore.getState().on).toBe(true);
        shiftT();
        expect(useTempoModeStore.getState().on).toBe(false);
    });

    it("turns tempo mode on and off on the key the user gave it, also while it's on (#1061)", () => {
        act(() => {
            useShortcutOverridesStore
                .getState()
                .removeBinding("toggleTempoMode", "Shift+T");
            useShortcutOverridesStore
                .getState()
                .addBinding("toggleTempoMode", "Alt+M");
        });
        renderPanel();
        shiftT();
        expect(useTempoModeStore.getState().on).toBe(false);
        const altM = () =>
            act(() => {
                fireEvent.keyDown(document.body, {
                    key: "µ",
                    code: "KeyM",
                    altKey: true,
                });
            });
        altM();
        expect(useTempoModeStore.getState().on).toBe(true);
        // The guard leaves tempo mode's own key on
        altM();
        expect(useTempoModeStore.getState().on).toBe(false);
    });

    it("ignores a held Shift+T, and leaves it to a text field or an open dialog", () => {
        renderPanel();
        act(() => {
            fireEvent.keyDown(document.body, {
                key: "T",
                code: "KeyT",
                shiftKey: true,
                repeat: true,
            });
        });
        expect(useTempoModeStore.getState().on).toBe(false);
        const input = document.createElement("input");
        document.body.appendChild(input);
        input.focus();
        act(() => {
            fireEvent.keyDown(input, {
                key: "T",
                code: "KeyT",
                shiftKey: true,
            });
        });
        expect(useTempoModeStore.getState().on).toBe(false);
        input.remove();
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("data-state", "open");
        document.body.appendChild(dialog);
        shiftT();
        expect(useTempoModeStore.getState().on).toBe(false);
        // The palette or the touch transport's menu still runs it
        act(() => {
            runAction("toggleTempoMode", undefined, "button");
        });
        expect(useTempoModeStore.getState().on).toBe(true);
    });

    it("guards the keys while tempo mode is on: other keys don't reach the app's own handlers", () => {
        renderPanel();
        const later = vi.fn();
        window.addEventListener("keydown", later);
        try {
            // F (a page at the playhead) isn't a key tempo mode leaves on
            fireEvent.keyDown(document.body, { key: "f", code: "KeyF" });
            expect(later).toHaveBeenCalledTimes(1);
            act(() => {
                useTempoModeStore.getState().toggle();
            });
            fireEvent.keyDown(document.body, { key: "f", code: "KeyF" });
            expect(later).toHaveBeenCalledTimes(1);
            // Navigation still goes through (E is Next page)
            fireEvent.keyDown(document.body, { key: "e", code: "KeyE" });
            expect(later).toHaveBeenCalledTimes(2);
        } finally {
            window.removeEventListener("keydown", later);
        }
    });

    it("isn't left installed after the panel goes away, and Edit music goes with it", () => {
        const { unmount } = renderPanel();
        expect(hasActionHandler("toggleTempoMode")).toBe(true);
        unmount();
        expect(hasActionHandler("toggleTempoMode")).toBe(false);
        render(<ShortcutDispatcher />);
        shiftT();
        expect(useTempoModeStore.getState().on).toBe(false);
    });
});

describe("tap tempo's key (#1061)", () => {
    const pressT = (init: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent("keydown", {
            key: "t",
            code: "KeyT",
            bubbles: true,
            cancelable: true,
            ...init,
        });
        act(() => {
            document.body.dispatchEvent(event);
        });
        return event;
    };

    it("taps while tempo mode's lanes are shown, at the time the key went down", () => {
        act(() => useTempoModeStore.getState().setOn(true));
        renderPanel(true);
        const event = pressT();
        expect(event.defaultPrevented).toBe(true);
        expect(useTempoUi.getState().tapOpen).toBe(true);
        expect(useTempoUi.getState().tapTimes).toEqual([event.timeStamp]);
        // A held key taps once
        pressT({ repeat: true });
        expect(useTempoUi.getState().tapTimes).toHaveLength(1);
    });

    it("does nothing without the lanes", () => {
        renderPanel(false);
        pressT();
        expect(useTempoUi.getState().tapTimes).toEqual([]);
        expect(hasActionHandler("tapTempo")).toBe(false);
    });

    it("taps on the key the user gave it, through tempo mode's guard", () => {
        act(() => {
            useShortcutOverridesStore.getState().removeBinding("tapTempo", "T");
            useShortcutOverridesStore
                .getState()
                .addBinding("tapTempo", "Alt+T");
            useTempoModeStore.getState().setOn(true);
        });
        renderPanel(true);
        pressT();
        expect(useTempoUi.getState().tapTimes).toEqual([]);
        pressT({ key: "†", altKey: true });
        expect(useTempoUi.getState().tapTimes).toHaveLength(1);
    });

    it("leaves T to an open dialog, but taps in tap tempo's own panel", () => {
        act(() => useTempoModeStore.getState().setOn(true));
        renderPanel(true);
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "dialog");
        dialog.setAttribute("data-state", "open");
        document.body.appendChild(dialog);
        pressT();
        expect(useTempoUi.getState().tapTimes).toEqual([]);
        dialog.setAttribute("data-testid", "tap-tempo");
        pressT();
        expect(useTempoUi.getState().tapTimes).toHaveLength(1);
    });
});
