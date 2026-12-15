/**
 * The development switch between today's flag silks and the ones with
 * momentum (trial; docs/3d/props-spec.md section 7, "Silk with momentum").
 * Today's are drawn unless it is turned on:
 *
 * - `?silk=momentum` in the page's address (the web preview, the guard move
 *   scrub page), or
 * - `silkMomentum(true)` in the 3D View window's console; `silkMomentum()`
 *   goes to the other one.
 *
 * It exists in development builds, the 3D web preview and lab test builds
 * only, changes nothing in a show and isn't saved. It goes away when one of
 * the two silks does.
 */
import { create } from "zustand";
import { webChannel } from "@/utilities/webBuild";

/** Whether this build has the switch; elsewhere the silks are today's. */
export const SILK_SWITCH_AVAILABLE: boolean =
    import.meta.env.DEV ||
    import.meta.env.VITE_VIEW3D_WEB_PREVIEW === "true" ||
    webChannel === "lab";

/** Whether an address's query asks for silks with momentum. */
export const silkFromSearch = (search: string): boolean =>
    new URLSearchParams(search).get("silk") === "momentum";

interface SilkSwitch {
    /** Whether the silks are drawn with momentum. */
    momentum: boolean;
    setMomentum: (on: boolean) => void;
}

export const useSilkSwitch = create<SilkSwitch>((set) => ({
    momentum:
        SILK_SWITCH_AVAILABLE &&
        typeof window !== "undefined" &&
        silkFromSearch(window.location.search),
    setMomentum: (on) => {
        if (SILK_SWITCH_AVAILABLE) set({ momentum: on });
    },
}));

declare global {
    interface Window {
        /** Development builds: draws the flags' silks with momentum or not; without `on`, the other way than now. Returns what it is. */
        silkMomentum?: (on?: boolean) => boolean;
    }
}

/** Puts the switch on `window` where the build has it; returns what takes it off. */
export function installSilkSwitch(): () => void {
    if (!SILK_SWITCH_AVAILABLE) return () => undefined;
    window.silkMomentum = (on = !useSilkSwitch.getState().momentum) => {
        useSilkSwitch.getState().setMomentum(on);
        return on;
    };
    return () => {
        delete window.silkMomentum;
    };
}
