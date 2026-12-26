import { create } from "zustand";
import type { NoteBox, NoteContent } from "./noteModel";

/** The note being written that isn't in the show yet: it's saved once it has text */
export const NEW_NOTE = "new";
export type NoteId = number | typeof NEW_NOTE;

/** The text of the note being edited, and how tall it is in steps. Null until something is typed */
export interface LiveText {
    readonly text: string;
    readonly height: number;
}

/**
 * What the field and the timeline share about sticky notes (ADR 0029) and nothing saves: the armed
 * tool, the picked note and the one being written.
 */
interface StickyNotesState {
    /** The Sticky note tool waits for a press on the field */
    readonly placing: boolean;
    readonly selected: NoteId | null;
    /** The selected note's text is being edited */
    readonly editing: boolean;
    /** The new note, while it's written and until the show has it */
    readonly draft: NoteContent | null;
    readonly live: LiveText | null;
    /** The selected note's box while it's dragged or widened */
    readonly moving: NoteBox | null;
}

export const useStickyNotesStore = create<StickyNotesState>(() => ({
    placing: false,
    selected: null,
    editing: false,
    draft: null,
    live: null,
    moving: null,
}));

export const armNoteTool = (placing: boolean): void =>
    useStickyNotesStore.setState({ placing });

/**
 * Marks what belongs to the notes' own controls: a press there doesn't end the text being typed
 * or let go of the note
 */
export const NOTE_UI_ATTRIBUTE = "data-note-ui";
/** Marks a note on the field, for the field's touch gestures (`fieldNavigation.ts`) */
export const FIELD_NOTE_ATTRIBUTE = "data-field-note";
