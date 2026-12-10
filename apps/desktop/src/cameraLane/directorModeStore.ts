/**
 * Preview's Director Mode (fork #1519): camera work in one switch. While it is on, Preview shows
 * the camera list, the cameras on the field and the Cameras lane (each can be hidden), and the 3D
 * View follows the lane's cuts. Clicking a camera while paused looks through it in the 3D View
 * (`look`), until the playhead moves or the show plays; nothing is written.
 *
 * Not saved with the show. The show/hide choices are kept in this browser (`localStorage`).
 */
import { create } from "zustand";
import { usePreviewModeStore } from "@/stores/PreviewModeStore";
import { cameraLaneAvailable } from "./available";
import type { TransitionPreview } from "./previewLoop";

const SHOWN_KEY = "director.shown";

interface Shown {
    readonly fieldCameras: boolean;
    readonly lane: boolean;
}

function readShown(): Shown {
    try {
        const raw = JSON.parse(localStorage.getItem(SHOWN_KEY) ?? "{}") as {
            fieldCameras?: unknown;
            lane?: unknown;
        };
        return {
            fieldCameras: raw.fieldCameras !== false,
            lane: raw.lane !== false,
        };
    } catch {
        return { fieldCameras: true, lane: true };
    }
}

function writeShown(shown: Shown) {
    try {
        localStorage.setItem(SHOWN_KEY, JSON.stringify(shown));
    } catch {
        // Kept for this session only
    }
}

interface DirectorModeState {
    /** The switch, as set; {@link useDirectorMode} adds where it applies */
    readonly on: boolean;
    /** The camera looked through while paused, or null */
    readonly look: string | null;
    /** The camera the pointer is over, in the list or on the field: its view shows on the field */
    readonly hover: string | null;
    /** The transition pointed at in a cut's menu, playing on a loop, and when it started */
    readonly preview:
        | (TransitionPreview & { readonly startedAt: number })
        | null;
    readonly shown: Shown;
    readonly setOn: (on: boolean) => void;
    readonly toggle: () => void;
    readonly setLook: (cameraId: string | null) => void;
    readonly setHover: (cameraId: string | null) => void;
    readonly setPreview: (preview: TransitionPreview | null) => void;
    readonly setShown: (part: keyof Shown, shown: boolean) => void;
}

export const useDirectorModeStore = create<DirectorModeState>((set) => ({
    on: false,
    look: null,
    hover: null,
    preview: null,
    shown: readShown(),
    setOn: (on) => set({ on, look: null, hover: null, preview: null }),
    toggle: () =>
        set((s) => ({ on: !s.on, look: null, hover: null, preview: null })),
    setLook: (look) => set({ look }),
    setHover: (hover) => set({ hover }),
    setPreview: (preview) =>
        set((s) =>
            !preview
                ? s.preview
                    ? { preview: null }
                    : s
                : s.preview?.cutId === preview.cutId &&
                    s.preview.transition === preview.transition &&
                    s.preview.durationMs === preview.durationMs
                  ? s
                  : { preview: { ...preview, startedAt: performance.now() } },
        ),
    setShown: (part, value) =>
        set((s) => {
            const shown = { ...s.shown, [part]: value };
            writeShown(shown);
            return { shown };
        }),
}));

/** Whether Director Mode applies now: on, in Preview, where the camera lane is offered. */
export function directorModeActive(): boolean {
    return (
        useDirectorModeStore.getState().on &&
        usePreviewModeStore.getState().isPreview &&
        cameraLaneAvailable()
    );
}

/** {@link directorModeActive}, as a hook */
export function useDirectorMode(): boolean {
    const on = useDirectorModeStore((s) => s.on);
    const preview = usePreviewModeStore((s) => s.isPreview);
    return on && preview && cameraLaneAvailable();
}

// Leaving Preview ends a look-through and forgets the pointed-at camera
usePreviewModeStore.subscribe((state, prev) => {
    if (prev.isPreview && !state.isPreview)
        useDirectorModeStore.setState({
            look: null,
            hover: null,
            preview: null,
        });
});
