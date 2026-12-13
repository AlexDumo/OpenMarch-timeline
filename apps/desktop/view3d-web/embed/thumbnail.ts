/**
 * TEMPORARY (see ../host.ts). What the framing page's thumbnail requests do
 * (`useThumbnailControls.ts`): pick a set to show, and draw the view as a
 * PNG of a given size without changing what the viewer sees.
 */
import { _roots } from "@react-three/fiber";
import { PerspectiveCamera, Vector2 } from "three";
import { EmbedError } from "./params";

/**
 * The set `om-viewer:show-set` shows, as a 0-based index into `count` sets.
 * A number past the last set is the last set. "random" is any set with the
 * same chance, but never `current` (the set shown now, or -1) when there
 * are two or more.
 */
export function pickSet(
    set: "random" | number,
    count: number,
    current: number,
    random: () => number = Math.random,
): number {
    if (count <= 1) return 0;
    if (set !== "random") return Math.min(Math.max(0, set), count - 1);
    if (current < 0 || current >= count)
        return Math.min(count - 1, Math.floor(random() * count));
    const other = Math.min(count - 2, Math.floor(random() * (count - 1)));
    return other >= current ? other + 1 : other;
}

/** The scene's canvas state, once the scene exists. */
function sceneState() {
    return _roots.values().next().value?.store.getState() ?? null;
}

/**
 * Draws the current view (this camera, this show time) at `width` by
 * `height` pixels and returns it as a PNG.
 *
 * The canvas is resized to the picture, drawn once through the scene's own
 * frame (post effects and all), copied, then put back and drawn again, all
 * in one task: the page never shows the picture-sized frame. The copy
 * (`drawImage`) is taken in that task too, so the canvas needs no
 * `preserveDrawingBuffer`, and comes the right way up. Only the canvas is
 * drawn, none of the controls over it.
 */
export async function captureView(
    width: number,
    height: number,
): Promise<ArrayBuffer> {
    const state = sceneState();
    if (!state) throw new EmbedError("The show isn't drawn yet.");
    const { gl, camera } = state;
    const picture = document.createElement("canvas");
    picture.width = width;
    picture.height = height;
    const context = picture.getContext("2d");
    if (!context) throw new EmbedError("This browser can't make the picture.");
    // Where the scene leaves pixels see-through, the frame shows the page.
    const page = getComputedStyle(document.body).backgroundColor;
    context.fillStyle =
        page && page !== "rgba(0, 0, 0, 0)" ? page : "rgb(15, 14, 19)";
    context.fillRect(0, 0, width, height);

    const pixelRatio = gl.getPixelRatio();
    const size = gl.getSize(new Vector2());
    const perspective = camera instanceof PerspectiveCamera ? camera : null;
    const aspect = perspective?.aspect ?? 1;
    try {
        gl.setPixelRatio(1);
        gl.setSize(width, height, false);
        if (perspective) {
            perspective.aspect = width / height;
            perspective.updateProjectionMatrix();
        }
        // Shadows are camera independent but may be stale after a jump.
        gl.shadowMap.needsUpdate = true;
        state.advance(performance.now(), false);
        context.drawImage(gl.domElement, 0, 0, width, height);
    } finally {
        gl.setPixelRatio(pixelRatio);
        gl.setSize(size.x, size.y, false);
        if (perspective) {
            perspective.aspect = aspect;
            perspective.updateProjectionMatrix();
        }
        state.advance(performance.now(), false);
    }
    const blob = await new Promise<Blob | null>((resolve) =>
        picture.toBlob(resolve, "image/png"),
    );
    if (!blob) throw new EmbedError("The picture couldn't be made.");
    return blob.arrayBuffer();
}

/**
 * Resolves once the scene has drawn `frames` more frames, or after
 * `timeoutMs` (a scene that draws nothing new, a hidden page).
 */
export function framesDrawn(frames = 2, timeoutMs = 1500): Promise<void> {
    return new Promise((resolve) => {
        const start = performance.now();
        const first = sceneState()?.gl.info.render.frame ?? 0;
        const check = () => {
            const drawn = sceneState()?.gl.info.render.frame ?? 0;
            if (
                drawn - first >= frames ||
                performance.now() - start > timeoutMs
            )
                resolve();
            else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
        // rAF stops in a hidden page.
        setTimeout(resolve, timeoutMs + 100);
    });
}
