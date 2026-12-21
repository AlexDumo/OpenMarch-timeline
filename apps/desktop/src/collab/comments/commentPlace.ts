import type { PageFlag } from "@/timeline/timelinePlayhead";
import type { CommentAnchor } from "./commentsStore";

/**
 * Where a comment is, in words the timeline uses: its page's name and, when it was made inside
 * the page rather than on the page's flag, the count within it ("Page 3 · count 5"). Pure.
 */
export interface CommentPlace {
    readonly pageName: string | null;
    /** The count inside the page (1 = the first count after the previous flag), or null */
    readonly count: number | null;
}

export function commentPlace(
    anchor: CommentAnchor,
    flags: readonly PageFlag<{
        id: number;
        name: string;
        beats: readonly { index: number }[];
    }>[],
): CommentPlace {
    const flag = flags.find((f) => f.page.id === anchor.pageId);
    if (!flag) return { pageName: null, count: null };
    const range = flag.range;
    const inside =
        range !== null && anchor.beat > range.start && anchor.beat < range.end;
    return {
        pageName: flag.page.name,
        count: inside ? Math.round(anchor.beat - range.start) : null,
    };
}

/** A short "5 min ago" style time for a comment, from the referee's clock */
export function commentAge(
    at: number,
    now: number,
): {
    key: string;
    params?: Record<string, number>;
} {
    const minutes = Math.floor(Math.max(0, now - at) / 60_000);
    if (minutes < 1) return { key: "collab.comments.justNow" };
    if (minutes < 60)
        return {
            key: "collab.comments.minutesAgo",
            params: { count: minutes },
        };
    const hours = Math.floor(minutes / 60);
    if (hours < 24)
        return { key: "collab.comments.hoursAgo", params: { count: hours } };
    return {
        key: "collab.comments.daysAgo",
        params: { count: Math.floor(hours / 24) },
    };
}

/** A stroke's field points as SVG path data, through `toElement` */
export function strokePath(
    points: readonly number[],
    toElement: (x: number, y: number) => { x: number; y: number },
): string {
    let d = "";
    for (let i = 0; i + 1 < points.length; i += 2) {
        const p = toElement(points[i]!, points[i + 1]!);
        d += `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
    }
    // One point: a dot
    if (points.length === 2) {
        const p = toElement(points[0]!, points[1]!);
        d += `L${(p.x + 0.1).toFixed(1)} ${p.y.toFixed(1)}`;
    }
    return d;
}
