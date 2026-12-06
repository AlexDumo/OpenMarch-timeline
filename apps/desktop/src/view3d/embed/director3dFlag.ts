/**
 * SPIKE (fork #1532), not for merge: the dev flag that shows the 3D View inside
 * the editor window, in place of the 2D field, for Director (#1516).
 *
 * Turn it on from the devtools console:
 *   localStorage.setItem("om.dev.director3dInEditor", "swap"); location.reload()
 * or live: `window.__director3d.setMode("swap")`.
 *
 * Modes:
 * - `off`: the editor as today
 * - `swap`: the 3D scene replaces the field (the field unmounts, its context goes)
 * - `both`: field and 3D side by side, both mounted (two WebGL contexts drawing)
 * - `hidden`: the field stays mounted but hidden (`display: none`), 3D in its place
 */
import { create } from "zustand";

export type Director3dMode = "off" | "swap" | "both" | "hidden";

const STORAGE_KEY = "om.dev.director3dInEditor";
const MODES: readonly Director3dMode[] = ["off", "swap", "both", "hidden"];

function readMode(): Director3dMode {
    try {
        const saved = window.localStorage.getItem(STORAGE_KEY);
        return (MODES as readonly (string | null)[]).includes(saved)
            ? (saved as Director3dMode)
            : "off";
    } catch {
        return "off";
    }
}

interface Director3dState {
    mode: Director3dMode;
    /** Mount the 3D View's own overlay (camera menu, transport, settings) too */
    overlay: boolean;
    setMode: (mode: Director3dMode) => void;
    setOverlay: (overlay: boolean) => void;
}

export const useDirector3dStore = create<Director3dState>()((set) => ({
    mode: readMode(),
    overlay: true,
    setMode: (mode) => {
        try {
            window.localStorage.setItem(STORAGE_KEY, mode);
        } catch {
            // the mode lasts for this page only
        }
        set({ mode });
    },
    setOverlay: (overlay) => set({ overlay }),
}));

export const isDirector3dEmbedded = () =>
    useDirector3dStore.getState().mode !== "off";

/** Frame counters the spike's measurements read (`window.__director3d.stats()`) */
export const director3dStats = {
    /** Frames the in-editor 3D canvas drew */
    frames3d: 0,
    /** Draw calls in the last 3D frame */
    calls3d: 0,
    triangles3d: 0,
    textures3d: 0,
    geometries3d: 0,
    /** The scene's clock as of its last frame */
    playing: false,
    showMs: 0,
};

declare global {
    interface Window {
        __director3d?: {
            setMode: (mode: Director3dMode) => void;
            getMode: () => Director3dMode;
            setOverlay: (overlay: boolean) => void;
            stats: () => typeof director3dStats;
        };
    }
}

window.__director3d = {
    setMode: (mode) => useDirector3dStore.getState().setMode(mode),
    getMode: () => useDirector3dStore.getState().mode,
    setOverlay: (overlay) => useDirector3dStore.getState().setOverlay(overlay),
    stats: () => ({ ...director3dStats }),
};
