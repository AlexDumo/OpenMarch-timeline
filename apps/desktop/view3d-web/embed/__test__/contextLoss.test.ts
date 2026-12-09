import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTEXT_RESTORE_WAIT_MS, watchContextLoss } from "../contextLoss";

/** A page whose visibility a test sets. */
class FakeDocument extends EventTarget {
    visibilityState: DocumentVisibilityState = "visible";
    setVisible(visible: boolean) {
        this.visibilityState = visible ? "visible" : "hidden";
        this.dispatchEvent(new Event("visibilitychange"));
    }
}

describe("watchContextLoss", () => {
    let scene: EventTarget;
    let canvas: EventTarget;
    let doc: FakeDocument;
    let onRestored: ReturnType<typeof vi.fn>;
    let onGiveUp: ReturnType<typeof vi.fn>;
    let stop: () => void;

    beforeEach(() => {
        vi.useFakeTimers();
        // EventTarget has no tree: the "canvas" is the scene itself here
        scene = new EventTarget();
        canvas = scene;
        doc = new FakeDocument();
        onRestored = vi.fn();
        onGiveUp = vi.fn();
        stop = watchContextLoss({
            scene,
            doc: doc as unknown as Document,
            onRestored,
            onGiveUp,
        });
    });
    afterEach(() => {
        stop();
        vi.useRealTimers();
    });

    const lose = () => {
        const event = new Event("webglcontextlost", { cancelable: true });
        canvas.dispatchEvent(event);
        return event;
    };
    const restore = () =>
        canvas.dispatchEvent(new Event("webglcontextrestored"));

    it("keeps the context restorable and asks for a frame once it's back", () => {
        expect(lose().defaultPrevented).toBe(true);
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS - 1);
        restore();
        expect(onRestored).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS * 2);
        expect(onGiveUp).not.toHaveBeenCalled();
    });

    it("gives up once when the context isn't back in time", () => {
        lose();
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS);
        expect(onGiveUp).toHaveBeenCalledTimes(1);
        // A late restore doesn't bring the error back to a working viewer
        restore();
        lose();
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS * 2);
        expect(onRestored).not.toHaveBeenCalled();
        expect(onGiveUp).toHaveBeenCalledTimes(1);
    });

    it("doesn't count time in the background", () => {
        doc.setVisible(false);
        lose();
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS * 10);
        expect(onGiveUp).not.toHaveBeenCalled();
        // Shown again: the wait starts over
        doc.setVisible(true);
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS - 1);
        restore();
        expect(onRestored).toHaveBeenCalledTimes(1);
        expect(onGiveUp).not.toHaveBeenCalled();
    });

    it("hidden while waiting pauses the wait", () => {
        lose();
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS - 100);
        doc.setVisible(false);
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS * 10);
        expect(onGiveUp).not.toHaveBeenCalled();
        doc.setVisible(true);
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS);
        expect(onGiveUp).toHaveBeenCalledTimes(1);
    });

    it("ignores a restore without a loss, and stops listening when stopped", () => {
        restore();
        expect(onRestored).not.toHaveBeenCalled();
        stop();
        lose();
        vi.advanceTimersByTime(CONTEXT_RESTORE_WAIT_MS * 2);
        expect(onGiveUp).not.toHaveBeenCalled();
    });
});
