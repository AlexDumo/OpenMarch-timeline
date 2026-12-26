/**
 * Sticky notes on the field (ADR 0029): what a note is, when it shows and where it sits. Pure.
 *
 * A note's box is kept in steps by its middle, so turning the view about the field leaves it over
 * the same steps with its text upright.
 */

export const NOTE_SIZES = ["small", "medium", "large"] as const;
export type NoteSize = (typeof NOTE_SIZES)[number];

/** Each text size's height, in steps */
export const NOTE_TEXT_STEPS: Readonly<Record<NoteSize, number>> = {
    small: 1.4,
    medium: 1.9,
    large: 2.7,
};

export const NOTE_COLORS = [
    "yellow",
    "blue",
    "pink",
    "green",
    "white",
] as const;
export type NoteColor = (typeof NOTE_COLORS)[number];

/** Paper and edge. The same in light and dark mode, as the field is: the paper is opaque */
export const NOTE_PAINT: Readonly<
    Record<NoteColor, { readonly paper: string; readonly edge: string }>
> = {
    yellow: { paper: "#FFF3B4", edge: "#D8BE55" },
    blue: { paper: "#DCEAFF", edge: "#93B4E6" },
    pink: { paper: "#FFE0E8", edge: "#E3A0B3" },
    green: { paper: "#DFF3D6", edge: "#9CC98A" },
    white: { paper: "#FFFFFF", edge: "#9A9A9A" },
};
export const NOTE_INK = "#1F1F1F";

/** When a note shows */
export type NoteWhen =
    /** Only while paused on one count: the moment at the start of beat `beatId` */
    | { readonly kind: "count"; readonly beatId: number }
    /** On these pages and the ones between, moving into them too, paused or playing */
    | {
          readonly kind: "pages";
          readonly firstPageId: number;
          readonly lastPageId: number;
      }
    | { readonly kind: "show" };

export interface NoteBox {
    /** The middle, in steps right of the center line as the audience sees it */
    readonly x: number;
    /** The middle, in steps behind the front sideline */
    readonly y: number;
    readonly width: number;
    readonly height: number;
}

export interface NoteContent extends NoteBox {
    /** HTML */
    readonly text: string;
    readonly textSize: NoteSize;
    readonly color: NoteColor;
    readonly when: NoteWhen;
}

export interface StickyNote extends NoteContent {
    readonly id: number;
}

/** A new note's width, and the narrowest and widest a note gets, in steps */
export const NEW_NOTE_WIDTH = 18;
export const MIN_NOTE_WIDTH = 6;
export const MAX_NOTE_WIDTH = 80;

export const clampNoteWidth = (width: number): number =>
    Math.min(MAX_NOTE_WIDTH, Math.max(MIN_NOTE_WIDTH, width));

/** The fields of `FieldProperties` a note's place needs */
export interface NoteField {
    readonly width: number;
    readonly height: number;
    readonly pixelsPerStep: number;
    readonly centerFrontPoint: {
        readonly xPixels: number;
        readonly yPixels: number;
    };
}

/** A point in steps from the field's origin, as field units */
export const stepsToField = (
    field: NoteField,
    { x, y }: { readonly x: number; readonly y: number },
) => ({
    x: field.centerFrontPoint.xPixels + x * field.pixelsPerStep,
    y: field.centerFrontPoint.yPixels - y * field.pixelsPerStep,
});

/** The inverse of {@link stepsToField} */
export const fieldToSteps = (
    field: NoteField,
    { x, y }: { readonly x: number; readonly y: number },
) => ({
    x: (x - field.centerFrontPoint.xPixels) / field.pixelsPerStep,
    y: (field.centerFrontPoint.yPixels - y) / field.pixelsPerStep,
});

const within = (value: number, low: number, high: number) =>
    low > high ? (low + high) / 2 : Math.min(high, Math.max(low, value));

/** `box` slid the least way to lie on the field, centered along a side it's too big for */
export function keptOnField<B extends NoteBox>(field: NoteField, box: B): B {
    const a = fieldToSteps(field, { x: 0, y: field.height });
    const b = fieldToSteps(field, { x: field.width, y: 0 });
    return {
        ...box,
        x: within(box.x, a.x + box.width / 2, b.x - box.width / 2),
        y: within(box.y, a.y + box.height / 2, b.y - box.height / 2),
    };
}

/**
 * `box` with a new size, its corner at the top left on screen held where it is. `turn` is the
 * view's quarter turns; a note is upright on screen however the field is turned.
 */
export function resizedFromTopLeft<B extends NoteBox>(
    box: B,
    size: { readonly width: number; readonly height: number },
    turn: 0 | 1 | 2 | 3,
): B {
    // How far the middle moves on screen, right and down, in steps
    const right = (size.width - box.width) / 2;
    const down = (size.height - box.height) / 2;
    // The same way on the field, whose y runs up the screen when unturned
    const [dx, dy] = (
        [
            [right, -down],
            [down, right],
            [-right, down],
            [-down, -right],
        ] as const
    )[turn];
    return { ...box, ...size, x: box.x + dx, y: box.y + dy };
}

/** Where the show is, as a note's rules read it */
export interface NoteMoment {
    /** The page moved into or stood on; null while there is none */
    readonly pageId: number | null;
    /** The count paused on, as an index into the show's beats; null while playing */
    readonly pausedBeat: number | null;
}

/** The order of the show's pages and beats */
export interface NoteOrder {
    readonly pageIndex: ReadonlyMap<number, number>;
    readonly beatIndex: ReadonlyMap<number, number>;
}

export const noteOrder = (
    pages: readonly { readonly id: number }[],
    beats: readonly { readonly id: number }[],
): NoteOrder => ({
    pageIndex: new Map(pages.map((p, i) => [p.id, i])),
    beatIndex: new Map(beats.map((b, i) => [b.id, i])),
});

/** Beats 0 and 1 are both the show's first moment, which the playhead writes as 0 */
export const sameMoment = (beat: number): number =>
    Math.round(beat) <= 1 ? 0 : Math.round(beat);

/** Whether a note shows at `moment`. A note on a page or count that's gone doesn't */
export function noteShows(
    when: NoteWhen,
    moment: NoteMoment,
    order: NoteOrder,
): boolean {
    switch (when.kind) {
        case "show":
            return true;
        case "count": {
            const at = order.beatIndex.get(when.beatId);
            return (
                at !== undefined &&
                moment.pausedBeat !== null &&
                sameMoment(at) === sameMoment(moment.pausedBeat)
            );
        }
        case "pages": {
            if (moment.pageId === null) return false;
            const at = order.pageIndex.get(moment.pageId);
            const first = order.pageIndex.get(when.firstPageId);
            const last = order.pageIndex.get(when.lastPageId);
            return (
                at !== undefined &&
                first !== undefined &&
                last !== undefined &&
                at >= first &&
                at <= last
            );
        }
    }
}

/** A page's stretch of the timeline, in beats: the move into it, up to its flag */
export interface NotePage {
    readonly id: number;
    readonly start: number;
    readonly end: number;
}

/** A note on the timeline: a stretch of beats, or a mark on one count (`from` equals `to`) */
export interface NoteBar {
    readonly note: StickyNote;
    readonly from: number;
    readonly to: number;
    /** Which row it draws in, from 0 */
    readonly row: number;
}

/**
 * Every note's place on the Sticky notes lane, packed into as few rows as keep them apart.
 * `markBeats` is how many beats a count's mark takes up, at the timeline's zoom.
 */
export function noteBars({
    notes,
    pages,
    order,
    showEnd,
    markBeats,
}: {
    notes: readonly StickyNote[];
    pages: readonly NotePage[];
    order: NoteOrder;
    showEnd: number;
    markBeats: number;
}): NoteBar[] {
    const spans = notes.flatMap((note) => {
        const { when } = note;
        if (when.kind === "show") return [{ note, from: 0, to: showEnd }];
        if (when.kind === "count") {
            const at = order.beatIndex.get(when.beatId);
            if (at === undefined) return [];
            return [{ note, from: sameMoment(at), to: sameMoment(at) }];
        }
        const first = pages.find((p) => p.id === when.firstPageId);
        const last = pages.find((p) => p.id === when.lastPageId);
        return first && last ? [{ note, from: first.start, to: last.end }] : [];
    });
    const room = (s: { from: number; to: number }) =>
        s.from === s.to
            ? { from: s.from - markBeats / 2, to: s.to + markBeats / 2 }
            : s;
    spans.sort((a, b) => room(a).from - room(b).from || a.note.id - b.note.id);
    const rowEnds: number[] = [];
    return spans.map((span) => {
        const { from, to } = room(span);
        const free = rowEnds.findIndex((end) => end <= from + 1e-6);
        const row = free === -1 ? rowEnds.length : free;
        rowEnds[row] = to;
        return { ...span, row };
    });
}

/** The page whose edge is nearest `beat`: its start (a range's first page) or its flag (its last) */
export function pageByEdge(
    pages: readonly NotePage[],
    beat: number,
    edge: "start" | "end",
): NotePage | null {
    let best: NotePage | null = null;
    for (const page of pages)
        if (!best || Math.abs(page[edge] - beat) < Math.abs(best[edge] - beat))
            best = page;
    return best;
}
