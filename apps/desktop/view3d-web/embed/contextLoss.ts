/**
 * TEMPORARY (see ../host.ts). Keeps the embed drawn through a lost WebGL
 * context, or says it can't.
 *
 * Browsers take a page's WebGL context back when the GPU is needed elsewhere:
 * iOS does it to pages in the background, and a GPU process crash or driver
 * reset does it anywhere. three.js keeps the context restorable (it cancels
 * `webglcontextlost`) and rebuilds its GPU state from the geometry and
 * textures it still holds once `webglcontextrestored` comes. The scene draws
 * only when something changes, so the restored context needs a frame asked
 * for (`onRestored`). When the context isn't back within `waitMs` of the page
 * being visible, `onGiveUp` reports it: the frame shows the error and tells
 * the framing page. Time in the background doesn't count, since a hidden page
 * may only get its context back once it is shown.
 */

/** How long a lost context has to come back while the page is visible (ms). */
export const CONTEXT_RESTORE_WAIT_MS = 5000;

export interface ContextLossWatch {
    /**
     * Where the canvas is. Context events don't bubble, so they're caught on
     * their way down (capture).
     */
    scene: Pick<EventTarget, "addEventListener" | "removeEventListener">;
    doc?: Pick<
        Document,
        "visibilityState" | "addEventListener" | "removeEventListener"
    >;
    onRestored: () => void;
    onGiveUp: () => void;
    waitMs?: number;
}

/** Starts watching; returns a function that stops. */
export function watchContextLoss({
    scene,
    doc = document,
    onRestored,
    onGiveUp,
    waitMs = CONTEXT_RESTORE_WAIT_MS,
}: ContextLossWatch): () => void {
    let lost = false;
    let gaveUp = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const giveUp = () => {
        timer = undefined;
        if (!lost || gaveUp) return;
        gaveUp = true;
        onGiveUp();
    };
    // (Re)starts the wait while the page is visible, pauses it while hidden.
    const arm = () => {
        clearTimeout(timer);
        timer = undefined;
        if (lost && !gaveUp && doc.visibilityState === "visible")
            timer = setTimeout(giveUp, waitMs);
    };
    const onLost = (event: Event) => {
        // three does this too: without it the context never comes back
        event.preventDefault();
        lost = true;
        arm();
    };
    const onRestore = () => {
        if (!lost) return;
        lost = false;
        arm();
        if (!gaveUp) onRestored();
    };

    scene.addEventListener("webglcontextlost", onLost, true);
    scene.addEventListener("webglcontextrestored", onRestore, true);
    doc.addEventListener("visibilitychange", arm);
    return () => {
        clearTimeout(timer);
        scene.removeEventListener("webglcontextlost", onLost, true);
        scene.removeEventListener("webglcontextrestored", onRestore, true);
        doc.removeEventListener("visibilitychange", arm);
    };
}
