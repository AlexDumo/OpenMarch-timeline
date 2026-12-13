/**
 * The viewer's "Extra effects" choice (docs/3d/fidelity.md §4, owner decision
 * 2026-12-13): light in the air, motes and insects, contact shading and a
 * vignette, for a computer with a strong graphics card. Like the quality
 * choice (`qualityPreference.ts`) it describes this computer, not the show,
 * so it lives in the window's local storage (ADR 0010 D-5).
 *
 * - Off unless the viewer turns it on. Nothing here or anywhere else turns
 *   it on: Automatic quality never chooses it.
 * - It needs high quality on a real graphics card. At low quality (chosen,
 *   or after Automatic lowered it) and on software WebGL the effects are
 *   off whatever the choice says, and the setting says why
 *   (`extraEffectsBlock`). The choice itself is kept, so going back to High
 *   brings them back.
 */
import type { View3dQuality } from "./sceneStore";
import type { QualityMode } from "./qualityPreference";

export const EXTRA_EFFECTS_STORAGE_KEY = "view3d.extraEffects";

/** Only the exact saved "on" turns the effects on. */
export function parseExtraEffects(value: unknown): boolean {
    return value === "on";
}

/** The saved choice, or off when there is none or storage is unavailable. */
export function loadExtraEffects(storage?: Storage): boolean {
    try {
        return parseExtraEffects(
            (storage ?? window.localStorage).getItem(EXTRA_EFFECTS_STORAGE_KEY),
        );
    } catch {
        return false;
    }
}

export function saveExtraEffects(on: boolean, storage?: Storage) {
    try {
        (storage ?? window.localStorage).setItem(
            EXTRA_EFFECTS_STORAGE_KEY,
            on ? "on" : "off",
        );
    } catch {
        // Private or blocked storage: the choice lasts for this session only.
    }
}

/** What the gate reads of the scene store. */
export interface ExtraEffectsInputs {
    extraEffects: boolean;
    quality: View3dQuality;
    qualityMode: QualityMode;
    autoLowered: boolean;
    softwareGl: boolean;
}

/**
 * Why the effects can't draw here, or null when they can:
 * - `software`: WebGL draws without a graphics card;
 * - `autoLowered`: Automatic quality dropped to Low because frames were slow;
 * - `lowQuality`: the viewer chose Low.
 */
export type ExtraEffectsBlock = "software" | "autoLowered" | "lowQuality";

export function extraEffectsBlock(
    state: Omit<ExtraEffectsInputs, "extraEffects">,
): ExtraEffectsBlock | null {
    if (state.softwareGl) return "software";
    if (state.quality === "high") return null;
    return state.qualityMode === "auto" && state.autoLowered
        ? "autoLowered"
        : "lowQuality";
}

/** True when the effects draw: the viewer turned them on and nothing blocks them. */
export function extraEffectsActive(state: ExtraEffectsInputs): boolean {
    return state.extraEffects && extraEffectsBlock(state) === null;
}

let timeOverride: number | null = null;

/**
 * The time the motes move by, seconds: the frame clock's, which is wall time
 * in the window and show time in a video export (`export/offscreenScene.tsx`),
 * so an export's motes move at the film's speed however long a frame takes.
 */
export function extraEffectsTime(frameClockS: number): number {
    return timeOverride ?? frameClockS;
}

/** Fixes the motes' time (the bench's frame-by-frame clips), or null to follow the frame clock. */
export function setExtraEffectsTime(seconds: number | null): void {
    timeOverride = seconds;
}
