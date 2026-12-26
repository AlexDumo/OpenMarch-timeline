import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDatabaseReady } from "@/hooks/useDatabaseReady";
import { useFieldProperties } from "@/field/editMode/useApplyFieldEdits";
import { turnOf, useFieldViewStore } from "@/field/three/fieldView";
import {
    editStickyNotesMutationOptions,
    stickyNotesQueryOptions,
} from "@/hooks/queries/useStickyNotes";
import {
    keptOnField,
    resizedFromTopLeft,
    type NoteBox,
    type NoteContent,
    type NoteField,
    type StickyNote,
} from "./noteModel";
import { measuredNoteHeight } from "./noteText";
import { NEW_NOTE, useStickyNotesStore, type NoteId } from "./stickyNotesStore";

const NO_NOTES: readonly StickyNote[] = [];

/** The show's sticky notes, oldest first */
export function useStickyNotes(): readonly StickyNote[] {
    const ready = useDatabaseReady();
    const { data } = useQuery({ ...stickyNotesQueryOptions(), enabled: ready });
    return data ?? NO_NOTES;
}

/** `note`'s box with a new width, text or text size: as tall as its text, its top left held */
function refitted(
    field: NoteField,
    note: NoteContent,
    change: Partial<Pick<NoteContent, "text" | "textSize" | "width">>,
    height?: number,
): NoteBox {
    const next = { ...note, ...change };
    const {
        x,
        y,
        width,
        height: tall,
    } = keptOnField(
        field,
        resizedFromTopLeft(
            { x: note.x, y: note.y, width: note.width, height: note.height },
            {
                width: next.width,
                height:
                    height ??
                    measuredNoteHeight(
                        next.text,
                        next.width,
                        next.textSize,
                        field.pixelsPerStep,
                    ),
            },
            turnOf(useFieldViewStore.getState()),
        ),
    );
    return { x, y, width, height: tall };
}

/** Whether a note's HTML has nothing written in it */
const isBlank = (html: string) =>
    html
        .replace(/<[^>]*>/g, "")
        .replace(/&nbsp;/g, " ")
        .trim() === "";

export interface NoteCommands {
    /** The selected note, the one being written included */
    readonly note: NoteContent | null;
    readonly select: (id: NoteId | null) => void;
    /** Starts a new note, its text ready to type */
    readonly begin: (note: NoteContent) => void;
    readonly editText: (id: NoteId) => void;
    /**
     * Ends typing: what was typed is saved as one undo step. A note left with no text isn't kept
     */
    readonly finish: () => void;
    /** Changes the selected note, refitting its height where the text's room changes */
    readonly change: (
        change: Partial<
            Pick<NoteContent, "color" | "textSize" | "when" | "width">
        >,
    ) => void;
    /** Puts the selected note's middle at a spot, in steps */
    readonly moveTo: (at: { x: number; y: number }) => void;
    readonly remove: () => void;
}

/**
 * Everything a sticky note can be told to do (ADR 0029), for the field, its bar, the timeline's
 * lane and the actions. Each edit to a saved note is one undo step.
 */
export function useNoteCommands(): NoteCommands {
    const queryClient = useQueryClient();
    const { mutate } = useMutation(editStickyNotesMutationOptions(queryClient));
    const notes = useStickyNotes();
    const field = useFieldProperties();
    const selected = useStickyNotesStore((s) => s.selected);
    const draft = useStickyNotesStore((s) => s.draft);

    const select = useCallback(
        (id: NoteId | null) =>
            useStickyNotesStore.setState({
                selected: id,
                editing: false,
                live: null,
                moving: null,
            }),
        [],
    );

    return useMemo((): NoteCommands => {
        const saved = notes.find((n) => n.id === selected) ?? null;
        const note = selected === NEW_NOTE ? draft : saved;
        const update = (change: Partial<NoteContent>) => {
            if (selected === NEW_NOTE) {
                if (draft)
                    useStickyNotesStore.setState({
                        draft: { ...draft, ...change },
                    });
            } else if (selected !== null)
                mutate({ kind: "update", id: selected, change });
        };
        const remove = () => {
            select(null);
            if (selected === NEW_NOTE)
                useStickyNotesStore.setState({ draft: null });
            else if (selected !== null)
                mutate({ kind: "delete", id: selected });
        };
        return {
            note,
            select,
            begin: (started) =>
                useStickyNotesStore.setState({
                    placing: false,
                    selected: NEW_NOTE,
                    editing: true,
                    draft: started,
                    live: null,
                    moving: null,
                }),
            editText: (id) =>
                useStickyNotesStore.setState({
                    selected: id,
                    editing: true,
                    live: null,
                    moving: null,
                }),
            finish: () => {
                const { editing, live } = useStickyNotesStore.getState();
                if (!editing || !note || !field) return;
                const text = live?.text ?? note.text;
                if (isBlank(text)) {
                    remove();
                    return;
                }
                useStickyNotesStore.setState({ editing: false, live: null });
                if (!live && selected !== NEW_NOTE) return;
                const written: NoteContent = {
                    ...note,
                    text,
                    ...refitted(field, note, { text }, live?.height),
                };
                if (selected !== NEW_NOTE) {
                    const { x, y, width, height } = written;
                    update({ text, x, y, width, height });
                    return;
                }
                // Drawn from the draft until the show's notes have it
                useStickyNotesStore.setState({ draft: written });
                mutate(
                    { kind: "create", note: written },
                    {
                        onSettled: (id) => {
                            const now = useStickyNotesStore.getState();
                            if (now.draft !== written) return;
                            // Not saved: it stays open, with what was typed
                            if (id == null) {
                                useStickyNotesStore.setState({
                                    selected: NEW_NOTE,
                                    editing: true,
                                });
                                return;
                            }
                            useStickyNotesStore.setState({
                                draft: null,
                                ...(now.selected === NEW_NOTE
                                    ? { selected: id }
                                    : {}),
                            });
                        },
                    },
                );
            },
            change: (change) => {
                if (!note || !field) return;
                const live = useStickyNotesStore.getState().live;
                const fits =
                    change.textSize !== undefined || change.width !== undefined;
                update({
                    ...change,
                    ...(fits
                        ? refitted(
                              field,
                              {
                                  ...note,
                                  text: live?.text ?? note.text,
                              },
                              change,
                          )
                        : {}),
                });
            },
            moveTo: ({ x, y }) => {
                if (!note || !field) return;
                const kept = keptOnField(field, { ...note, x, y });
                update({ x: kept.x, y: kept.y });
            },
            remove,
        };
    }, [notes, selected, draft, field, mutate, select]);
}
