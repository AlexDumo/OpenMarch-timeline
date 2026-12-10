/**
 * TEMPORARY (see ../host.ts). Draws a fresh frame whenever more or less of
 * the embed comes into view.
 *
 * The scene draws only when something changes (`DrawWhenNeeded`), and a
 * page scrolling the frame is no change the frame can see: a frame scrolled
 * partly out of view and back showed black where it had been hidden (seen
 * in headless Chromium on Community's show page). An IntersectionObserver
 * sees the frame's share of the page's viewport change, even across
 * origins. `DrawWhenNeeded` already draws on resize, focus and visibility
 * changes. The framing page can also ask with `{ type: "om-viewer:redraw" }`
 * (`isRedrawRequest`).
 */
import { useEffect } from "react";
import { requestDraw } from "@/view3d/window/drawWake";
import { isRedrawRequest } from "./params";

/** As `DrawWhenNeeded`'s wake for a resize or focus change (ms). */
const REDRAW_MS = 600;
/** Every 5% of the frame coming into or going out of view. */
const THRESHOLDS = Array.from({ length: 21 }, (_, i) => i / 20);

/** @param scene the element the scene's canvas fills */
export function useRedrawOnReveal(scene: HTMLElement | null) {
    useEffect(() => {
        if (!scene) return;
        const redraw = () => requestDraw(REDRAW_MS);
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) redraw();
            },
            { threshold: THRESHOLDS },
        );
        observer.observe(scene);
        const onMessage = (event: MessageEvent) => {
            if (isRedrawRequest(event)) redraw();
        };
        window.addEventListener("message", onMessage);
        return () => {
            observer.disconnect();
            window.removeEventListener("message", onMessage);
        };
    }, [scene]);
}
