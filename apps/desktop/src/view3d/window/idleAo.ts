/**
 * When the 3D View draws ambient occlusion (fork #1267 item 6): only once
 * the picture holds still, and only for a bounded number of frames. Pure:
 * `PostFx.tsx` feeds it each frame and does what it says.
 *
 * - While the camera moves, the show plays or what casts is still settling
 *   (a scrub, an edit, a new venue: `DrawWhenNeeded`'s shadow refresh),
 *   there is no occlusion and the frame costs what it did without it: with
 *   no bloom it is drawn straight to the canvas (`PostFx.tsx`).
 * - After `STILL_FRAMES` unchanged frames it adds one frame's samples per
 *   frame (`core/post/ambientOcclusion.ts`), fading in, for `AO_FRAMES`
 *   frames. It asks for those frames itself, since the view may have
 *   stopped asking.
 * - Then it is converged: it asks for nothing more, so the window goes idle
 *   and a paused show with a still camera draws nothing (`drawPolicy.ts`).
 *   A frame drawn for another reason (a selection ring) reuses the average.
 *
 * Any change starts it over. At most `STILL_FRAMES + AO_FRAMES` frames are
 * asked for after the last change.
 */
import type { View3dTier } from "./qualityTiers";
import { TIER_SETTINGS } from "./qualityTiers";

/** Unchanged frames before occlusion starts: a pause in a drag isn't a stop. */
export const STILL_FRAMES = 2;
/** Frames averaged until the occlusion is converged. */
export const AO_FRAMES = 12;

export interface IdleAoState {
    /** Unchanged frames in a row. */
    still: number;
    /** Frames averaged since the last change. */
    samples: number;
}

export function createIdleAoState(): IdleAoState {
    return { still: 0, samples: 0 };
}

export interface IdleAoInputs {
    /** Occlusion is on for this tier and view (`idleAoAllowed`). */
    enabled: boolean;
    /** The camera, its lens or the drawing buffer differ from the last frame. */
    viewChanged: boolean;
    /** The show plays, or what casts is still settling. */
    sceneMoving: boolean;
}

export interface IdleAoStep {
    /** Add a frame's samples; `sample` is the jitter index. */
    accumulate: boolean;
    sample: number;
    /** How much occlusion shows this frame, 0..1. */
    strength: number;
    /** Ask for another frame: occlusion isn't converged yet. */
    wantsFrame: boolean;
    converged: boolean;
}

const OFF: IdleAoStep = Object.freeze({
    accumulate: false,
    sample: 0,
    strength: 0,
    wantsFrame: false,
    converged: false,
});

/** How much shows after `samples` frames: a linear fade-in as it settles. */
export function aoStrength(samples: number): number {
    return Math.max(0, Math.min(1, samples / AO_FRAMES));
}

/** One frame's decision; updates `state`. */
export function stepIdleAo(
    state: IdleAoState,
    { enabled, viewChanged, sceneMoving }: IdleAoInputs,
): IdleAoStep {
    if (!enabled) {
        state.still = 0;
        state.samples = 0;
        return OFF;
    }
    if (viewChanged || sceneMoving) {
        state.still = 0;
        state.samples = 0;
        // One more frame, to see whether it has stopped: motion asks for
        // its own frames, but a one-off change might not.
        return { ...OFF, wantsFrame: true };
    }
    state.still = Math.min(state.still + 1, STILL_FRAMES);
    if (state.still < STILL_FRAMES) return { ...OFF, wantsFrame: true };
    if (state.samples >= AO_FRAMES)
        return {
            accumulate: false,
            sample: state.samples,
            strength: 1,
            wantsFrame: false,
            converged: true,
        };
    const sample = state.samples;
    state.samples += 1;
    const converged = state.samples >= AO_FRAMES;
    return {
        accumulate: true,
        sample,
        strength: aoStrength(state.samples),
        wantsFrame: !converged,
        converged,
    };
}

export interface IdleAoGate {
    tier: View3dTier;
    /** The renderer can draw it (`supportsAmbientOcclusion`). */
    supported: boolean;
    /** The `view3dAo` switch (`idleAoSwitch`). */
    switchedOn: boolean;
    /** Depth of field blurs the picture the occlusion would darken. */
    focusing: boolean;
    /** Battery saving: no extra frames. */
    onBattery: boolean;
}

/** Whether the view draws occlusion at all: High only, and not on battery. */
export function idleAoAllowed(g: IdleAoGate): boolean {
    return (
        TIER_SETTINGS[g.tier].ambientOcclusion &&
        g.supported &&
        g.switchedOn &&
        !g.focusing &&
        !g.onBattery
    );
}

export const IDLE_AO_STORAGE_KEY = "view3d.ao";

/**
 * The switch: `?view3dAo=0` or `1` in the window's URL wins, then
 * `view3d.ao` in local storage (`off` or `on`), else on.
 */
export function idleAoSwitch(search: string, stored: string | null): boolean {
    const param = new URLSearchParams(search).get("view3dAo");
    if (param === "0" || param === "off") return false;
    if (param === "1" || param === "on") return true;
    return stored !== "off";
}

/** The switch for this window, reading its URL and local storage. */
export function loadIdleAoSwitch(): boolean {
    let stored: string | null = null;
    try {
        stored = window.localStorage.getItem(IDLE_AO_STORAGE_KEY);
    } catch {
        // Blocked storage: the default.
    }
    return idleAoSwitch(window.location.search, stored);
}

/**
 * Whether two views differ: camera world matrix, projection and drawing
 * buffer, flattened by `viewKey`. A tiny tolerance, since an eased camera
 * comes to rest on the same numbers.
 */
export function viewsDiffer(
    a: ArrayLike<number>,
    b: ArrayLike<number>,
    tolerance = 1e-5,
): boolean {
    if (a.length !== b.length) return true;
    for (let i = 0; i < a.length; i++)
        if (Math.abs(a[i] - b[i]) > tolerance * Math.max(1, Math.abs(a[i])))
            return true;
    return false;
}
