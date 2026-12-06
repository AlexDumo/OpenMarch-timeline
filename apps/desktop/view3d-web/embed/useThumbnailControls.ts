/**
 * TEMPORARY (see ../host.ts). Answers the framing page's thumbnail requests
 * (../README.md "Embed"), which OpenMarch Community uses to make a show's
 * picture in the uploader's own browser:
 *
 * - `{ type: "om-viewer:show-set", set: "random" | <index> }` pauses at a
 *   set, where its performers stand at their set (the end of its move, as
 *   the readout's "count 16 of 16"), and answers
 *   `{ type: "om-viewer:set-shown", index, name }` once that is drawn;
 * - `{ type: "om-viewer:capture", id, width, height }` answers
 *   `{ type: "om-viewer:capture-result", id, png }` with the view as it is
 *   (camera and show time) at that size, or
 *   `{ type: "om-viewer:capture-error", id, message }`.
 *
 * Only the parent may ask, and only once the first frame is drawn
 * (`data-viewer-state="ready"`): before that, a set request is ignored and
 * `main.tsx` answers a capture with an error. Answers go to the origin that
 * asked.
 */
import { useEffect, useRef } from "react";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { pageCountAt } from "@/view3d/window/overlay/readoutMath";
import { requestDraw } from "@/view3d/window/drawWake";
import { host } from "../host";
import { EmbedError, parseParentRequest, replyTo, viewerReady } from "./params";
import { captureView, framesDrawn, pickSet } from "./thumbnail";

export function useThumbnailControls() {
    const { pages } = useTimingObjects();
    const pagesRef = useRef(pages);
    pagesRef.current = pages;

    useEffect(() => {
        // One capture at a time: each resizes the canvas for a moment.
        let queue: Promise<unknown> = Promise.resolve();
        const onMessage = (event: MessageEvent) => {
            const request = parseParentRequest(event);
            if (!request || !viewerReady()) return;
            if (request.type === "om-viewer:show-set") {
                const sorted = [...pagesRef.current].sort(
                    (a, b) => a.order - b.order,
                );
                if (sorted.length === 0) return;
                const shown = pageCountAt(sorted, host.showMs())?.pageId;
                const index = pickSet(
                    request.set,
                    sorted.length,
                    sorted.findIndex((page) => page.id === shown),
                );
                const page = sorted[index];
                host.seek((page.timestamp + page.duration) * 1000);
                requestDraw(600);
                queue = queue
                    .then(() => framesDrawn())
                    .then(() =>
                        replyTo(event, {
                            type: "om-viewer:set-shown",
                            index,
                            name: page.name,
                        }),
                    );
            } else if (request.type === "om-viewer:capture") {
                const { id, size } = request;
                const fail = (message: string) =>
                    replyTo(event, {
                        type: "om-viewer:capture-error",
                        id,
                        message,
                    });
                if (!size) {
                    fail("The picture needs a width and height in pixels.");
                    return;
                }
                queue = queue
                    .then(() => captureView(size.width, size.height))
                    .then(
                        (png) =>
                            replyTo(
                                event,
                                { type: "om-viewer:capture-result", id, png },
                                [png],
                            ),
                        (error: unknown) => {
                            console.error("Capture failed", error);
                            fail(
                                error instanceof EmbedError
                                    ? error.message
                                    : "The picture couldn't be made.",
                            );
                        },
                    );
            }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
    }, []);
}
