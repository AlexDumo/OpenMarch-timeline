/**
 * TEMPORARY (see ../host.ts). What the embed's controls (`EmbedControls.tsx`)
 * write and mark: the set and count, and where each set ends on the
 * scrubber.
 */
import type { PageCount } from "@/view3d/window/overlay/readoutMath";

export interface Readout {
    /** "Set 2A", as the bar shows it in a wide frame. */
    set: string;
    /** "· count 5 of 16" after it, or "· start" on the first set; may be empty. */
    detail: string;
    /** "2A", for a narrow frame (phones). */
    shortSet: string;
    /** "· 5/16" after it; may be empty. */
    shortDetail: string;
    /** "Set 2A, count 5 of 16", for screen readers. */
    spoken: string;
}

/**
 * The bar's set and count: "Set 2A · count 5 of 16", or "2A · 5/16" in a
 * narrow frame. The first set has no counts (it is where the show starts),
 * so it reads "Set 0 · start".
 */
export function readoutText(
    current: PageCount | null,
    isFirst: boolean,
): Readout {
    if (!current)
        return {
            set: "",
            detail: "",
            shortSet: "",
            shortDetail: "",
            spoken: "",
        };
    const set = `Set ${current.pageName}`;
    if (current.total === 0)
        return {
            set,
            detail: isFirst ? "· start" : "",
            shortSet: set,
            shortDetail: "",
            spoken: isFirst ? `${set}, start of the show` : set,
        };
    return {
        set,
        detail: `· count ${current.count} of ${current.total}`,
        shortSet: current.pageName,
        shortDetail: `· ${current.count}/${current.total}`,
        spoken: `${set}, count ${current.count} of ${current.total}`,
    };
}

/** Where each set ends inside the show, as shares of `endMs` (0 to 1), for the scrubber's ticks. */
export function setBoundaries(
    pages: readonly { order: number; timestamp: number; duration: number }[],
    endMs: number,
): number[] {
    if (endMs <= 0) return [];
    const shares = [...pages]
        .sort((a, b) => a.order - b.order)
        .map((page) => ((page.timestamp + page.duration) * 1000) / endMs)
        .filter((share) => share > 0.001 && share < 0.999);
    return [...new Set(shares)];
}
