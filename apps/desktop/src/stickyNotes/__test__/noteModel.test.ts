import { describe, expect, it } from "vitest";
import {
    fieldToSteps,
    keptOnField,
    noteBars,
    noteOrder,
    noteShows,
    pageByEdge,
    resizedFromTopLeft,
    stepsToField,
    type NoteWhen,
    type StickyNote,
} from "../noteModel";

const field = {
    width: 1600,
    height: 840,
    pixelsPerStep: 10,
    centerFrontPoint: { xPixels: 800, yPixels: 840 },
};
const box = { x: 0, y: 40, width: 18, height: 4 };
const note = (id: number, when: NoteWhen): StickyNote => ({
    ...box,
    id,
    text: "<p>x</p>",
    textSize: "medium",
    color: "yellow",
    when,
});
const pages = [
    { id: 10, start: 0, end: 0 },
    { id: 11, start: 0, end: 8 },
    { id: 12, start: 8, end: 16 },
    { id: 13, start: 16, end: 24 },
];
const beats = Array.from({ length: 25 }, (_, i) => ({ id: 100 + i }));
const order = noteOrder(pages, beats);

describe("when a note shows", () => {
    const count: NoteWhen = { kind: "count", beatId: 108 };
    const run: NoteWhen = { kind: "pages", firstPageId: 11, lastPageId: 12 };

    it("shows a count's note only while paused on that count", () => {
        expect(noteShows(count, { pageId: 11, pausedBeat: 8 }, order)).toBe(
            true,
        );
        expect(noteShows(count, { pageId: 11, pausedBeat: 7 }, order)).toBe(
            false,
        );
        // Playing through it
        expect(noteShows(count, { pageId: 11, pausedBeat: null }, order)).toBe(
            false,
        );
    });

    it("treats the show's first two beats as one moment", () => {
        const first: NoteWhen = { kind: "count", beatId: 100 };
        expect(noteShows(first, { pageId: 10, pausedBeat: 1 }, order)).toBe(
            true,
        );
    });

    it("shows a run's note on its pages, paused or playing", () => {
        for (const pausedBeat of [null, 12]) {
            expect(noteShows(run, { pageId: 12, pausedBeat }, order)).toBe(
                true,
            );
            expect(noteShows(run, { pageId: 13, pausedBeat }, order)).toBe(
                false,
            );
        }
    });

    it("doesn't show a note whose count is gone", () => {
        expect(
            noteShows(
                { kind: "count", beatId: 999 },
                { pageId: 11, pausedBeat: 8 },
                order,
            ),
        ).toBe(false);
    });
});

describe("a note's box", () => {
    it("goes to field units and back", () => {
        expect(stepsToField(field, { x: 4, y: 10 })).toEqual({
            x: 840,
            y: 740,
        });
        expect(fieldToSteps(field, { x: 840, y: 740 })).toEqual({
            x: 4,
            y: 10,
        });
    });

    it("slides back onto the field", () => {
        expect(keptOnField(field, { ...box, x: 200, y: -5 })).toEqual({
            ...box,
            x: 71,
            y: 2,
        });
    });

    it("holds its top left on screen as it grows, from every side", () => {
        const size = { width: 20, height: 8 };
        // 1 step right and 2 down on screen, whichever way that is on the field
        expect(resizedFromTopLeft(box, size, 0)).toMatchObject({ x: 1, y: 38 });
        expect(resizedFromTopLeft(box, size, 2)).toMatchObject({
            x: -1,
            y: 42,
        });
        const grown = resizedFromTopLeft(box, size, 1);
        expect(resizedFromTopLeft(grown, box, 1)).toEqual(box);
    });
});

describe("the Sticky notes lane", () => {
    it("draws each note where it shows, in as few rows as fit", () => {
        const bars = noteBars({
            notes: [
                note(1, { kind: "pages", firstPageId: 11, lastPageId: 11 }),
                note(2, { kind: "pages", firstPageId: 12, lastPageId: 13 }),
                note(3, { kind: "count", beatId: 104 }),
                note(4, { kind: "count", beatId: 999 }),
            ],
            pages,
            order,
            showEnd: 24,
            markBeats: 1,
        });
        expect(bars.map((b) => [b.note.id, b.from, b.to, b.row])).toEqual([
            [1, 0, 8, 0],
            [3, 4, 4, 1],
            [2, 8, 24, 0],
        ]);
    });

    it("finds the page a dragged end lands on", () => {
        expect(pageByEdge(pages, 14, "end")?.id).toBe(12);
        expect(pageByEdge(pages, 14, "start")?.id).toBe(13);
    });
});
