import { describe, expect, it } from "vitest";
import {
    buildMarcherArrivalTiming,
    buildMarcherTimelines,
    getMarcherCoordinateAtTime,
} from "..";

/**
 * An independent model of how the field times positions: pages in beat
 * order, each lasting until the next page starts (the last one lasting
 * `lastPageCounts` beats), the first page lasting no time, and a page's
 * coordinates reached at its start time plus its duration.
 */
function fieldPositionAt(
    tMs: number,
    {
        beats,
        pages,
        xByPageId,
        lastPageCounts,
    }: {
        beats: { id: number; duration: number; position: number }[];
        pages: { id: number; start_beat: number }[];
        xByPageId: Record<number, number>;
        lastPageCounts: number;
    },
): number {
    const sortedBeats = [...beats].sort((a, b) => a.position - b.position);
    const indexOf = (beatId: number) =>
        sortedBeats.findIndex((beat) => beat.id === beatId);
    const sortedPages = [...pages].sort(
        (a, b) => indexOf(a.start_beat) - indexOf(b.start_beat),
    );

    const keyframes: { tMs: number; x: number }[] = [];
    let timestampSeconds = 0;
    sortedPages.forEach((page, i) => {
        let durationSeconds = 0;
        if (i > 0) {
            const start = indexOf(page.start_beat);
            const next = sortedPages[i + 1];
            const end = next
                ? indexOf(next.start_beat)
                : Math.min(sortedBeats.length, start + lastPageCounts);
            const pageBeats =
                start < end
                    ? sortedBeats.slice(start, end)
                    : [sortedBeats[start]!];
            durationSeconds = pageBeats.reduce((t, b) => t + b.duration, 0);
        }
        keyframes.push({
            tMs: (timestampSeconds + durationSeconds) * 1000,
            x: xByPageId[page.id]!,
        });
        timestampSeconds += durationSeconds;
    });

    if (tMs <= keyframes[0]!.tMs) return keyframes[0]!.x;
    for (let i = 1; i < keyframes.length; i++) {
        const from = keyframes[i - 1]!;
        const to = keyframes[i]!;
        if (tMs <= to.tMs) {
            const progress = (tMs - from.tMs) / (to.tMs - from.tMs);
            return from.x + (to.x - from.x) * progress;
        }
    }
    return keyframes.at(-1)!.x;
}

const oneSecondBeats = (count: number) => [
    { id: 0, duration: 0, position: 0 },
    ...Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        duration: 1,
        position: i + 1,
    })),
];

const exportPositionAt = (
    tMs: number,
    show: Parameters<typeof fieldPositionAt>[1],
): number => {
    const timing = buildMarcherArrivalTiming({
        beats: show.beats,
        pages: show.pages,
        lastPageCounts: show.lastPageCounts,
    });
    const timelines = buildMarcherTimelines({
        beats: timing.beats,
        pages: timing.pages,
        marchers: [{ id: 1, drill_prefix: "T", drill_order: 1 }],
        marcherPages: show.pages.map((page) => ({
            marcher_id: 1,
            page_id: page.id,
            x: show.xByPageId[page.id]!,
            y: 0,
        })),
    });
    return getMarcherCoordinateAtTime(1, timelines, tMs)!.x;
};

describe("buildMarcherArrivalTiming", () => {
    const shows: Record<string, Parameters<typeof fieldPositionAt>[1]> = {
        "four pages, music runs on after the last page": {
            beats: oneSecondBeats(30),
            pages: [
                { id: 0, start_beat: 0 },
                { id: 1, start_beat: 1 },
                { id: 2, start_beat: 5 },
                { id: 3, start_beat: 9 },
            ],
            xByPageId: { 0: 1000, 1: 500, 2: 500, 3: 0 },
            lastPageCounts: 4,
        },
        "page ids out of time order": {
            beats: oneSecondBeats(16),
            pages: [
                { id: 0, start_beat: 0 },
                { id: 9, start_beat: 1 },
                { id: 4, start_beat: 7 },
            ],
            xByPageId: { 0: 0, 9: 300, 4: 900 },
            lastPageCounts: 8,
        },
        "last page counts run past the end of the show": {
            beats: oneSecondBeats(10),
            pages: [
                { id: 0, start_beat: 0 },
                { id: 1, start_beat: 1 },
                { id: 2, start_beat: 7 },
            ],
            xByPageId: { 0: 0, 1: 400, 2: 800 },
            lastPageCounts: 16,
        },
        "last page counts of one": {
            beats: oneSecondBeats(12),
            pages: [
                { id: 0, start_beat: 0 },
                { id: 1, start_beat: 1 },
                { id: 2, start_beat: 5 },
            ],
            xByPageId: { 0: 0, 1: 400, 2: 800 },
            lastPageCounts: 1,
        },
        "last page counts of zero (treated as one beat, as the field does)": {
            beats: oneSecondBeats(12),
            pages: [
                { id: 0, start_beat: 0 },
                { id: 1, start_beat: 1 },
                { id: 2, start_beat: 5 },
            ],
            xByPageId: { 0: 0, 1: 400, 2: 800 },
            lastPageCounts: 0,
        },
        "last page counts exactly the beats that remain": {
            beats: oneSecondBeats(12),
            pages: [
                { id: 0, start_beat: 0 },
                { id: 1, start_beat: 1 },
                { id: 2, start_beat: 5 },
            ],
            xByPageId: { 0: 0, 1: 400, 2: 800 },
            lastPageCounts: 8,
        },
        "two pages": {
            beats: oneSecondBeats(8),
            pages: [
                { id: 0, start_beat: 0 },
                { id: 1, start_beat: 1 },
            ],
            xByPageId: { 0: 100, 1: 700 },
            lastPageCounts: 8,
        },
        "one page": {
            beats: oneSecondBeats(8),
            pages: [{ id: 0, start_beat: 0 }],
            xByPageId: { 0: 250 },
            lastPageCounts: 8,
        },
    };

    it.each(Object.entries(shows))(
        "puts performers where the field has them: %s",
        (_name, show) => {
            const showLengthMs =
                show.beats.reduce((t, beat) => t + beat.duration, 0) * 1000;
            for (let tMs = 0; tMs <= showLengthMs; tMs += 250) {
                expect(exportPositionAt(tMs, show)).toBeCloseTo(
                    fieldPositionAt(tMs, show),
                    6,
                );
            }
        },
    );

    it("ends the last page after its counts, not at the end of the music", () => {
        const show = shows["four pages, music runs on after the last page"]!;
        // The last page starts at 8 s and lasts 4 counts: arrival at 12 s.
        expect(exportPositionAt(10_000, show)).toBeCloseTo(250, 6);
        expect(exportPositionAt(12_000, show)).toBeCloseTo(0, 6);
        expect(exportPositionAt(20_000, show)).toBeCloseTo(0, 6);
    });

    it("runs the last page to the end of the show when its counts aren't given", () => {
        const { beats, pages } =
            shows["four pages, music runs on after the last page"]!;
        const timing = buildMarcherArrivalTiming({ beats, pages });

        const endBeat = timing.beats.at(-1)!;
        expect(endBeat).toEqual({ id: 31, duration: 0, position: 31 });
        expect(timing.pages.find((page) => page.id === 3)!.start_beat).toBe(31);
    });

    it("leaves an empty show alone", () => {
        expect(buildMarcherArrivalTiming({ beats: [], pages: [] })).toEqual({
            beats: [],
            pages: [],
        });
    });
});
