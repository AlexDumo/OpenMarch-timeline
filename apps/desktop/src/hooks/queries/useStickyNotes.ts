import {
    mutationOptions,
    queryOptions,
    type QueryClient,
} from "@tanstack/react-query";
import { db } from "@/global/database/db";
import tolgee from "@/global/singletons/Tolgee";
import { conToastError } from "@/utilities/utils";
import {
    createStickyNote,
    deleteStickyNote,
    getStickyNotes,
    updateStickyNote,
} from "@/db-functions/stickyNotes";
import type { NoteContent, StickyNote } from "@/stickyNotes/noteModel";
import { endlessBeatOfId } from "@/timeline/endlessTimeline";
import { DEFAULT_STALE_TIME } from "./constants";
import { invalidatePageQueries } from "./usePages";

/** Matches the table name, so undo and redo (which invalidate by table name) refresh it. */
export const stickyNoteKeys = {
    all: () => ["sticky_notes"] as const,
};

/** Every sticky note, oldest first (ADR 0029). */
export const stickyNotesQueryOptions = () =>
    queryOptions<StickyNote[]>({
        queryKey: stickyNoteKeys.all(),
        queryFn: async () => await getStickyNotes({ db }),
        staleTime: DEFAULT_STALE_TIME,
    });

/** One edit to the sticky notes, each one undo step. */
export type StickyNoteEdit =
    | { kind: "create"; note: NoteContent }
    | { kind: "update"; id: number; change: Partial<NoteContent> }
    | { kind: "delete"; id: number };

/** Makes `edit`. Returns the new note's id, for a new one. */
async function applyStickyNoteEdit(
    edit: StickyNoteEdit,
): Promise<number | null> {
    switch (edit.kind) {
        case "create":
            return await createStickyNote({ db, note: edit.note });
        case "update":
            await updateStickyNote({ db, id: edit.id, change: edit.change });
            return null;
        case "delete":
            await deleteStickyNote({ db, id: edit.id });
            return null;
    }
}

export const editStickyNotesMutationOptions = (qc: QueryClient) =>
    mutationOptions({
        mutationFn: applyStickyNoteEdit,
        // Shown at once, so a note let go of doesn't jump back while it's saved. The show's own
        // notes come back with `onSettled`, which undoes this where the write failed
        onMutate: async (edit) => {
            await qc.cancelQueries({ queryKey: stickyNoteKeys.all() });
            qc.setQueryData<StickyNote[]>(stickyNoteKeys.all(), (notes) =>
                notes === undefined || edit.kind === "create"
                    ? notes
                    : edit.kind === "delete"
                      ? notes.filter((n) => n.id !== edit.id)
                      : notes.map((n) =>
                            n.id === edit.id ? { ...n, ...edit.change } : n,
                        ),
            );
        },
        onSettled: async (_id, _error, edit) => {
            // A note on a count past the stored ones stored the counts up to it
            const when =
                edit.kind === "create"
                    ? edit.note.when
                    : edit.kind === "update"
                      ? edit.change.when
                      : undefined;
            if (when?.kind === "count" && endlessBeatOfId(when.beatId) !== null)
                await invalidatePageQueries(qc);
            await qc.invalidateQueries({ queryKey: stickyNoteKeys.all() });
        },
        onError: (e, variables) => {
            conToastError(tolgee.t("stickyNotes.errors.edit"), e, variables);
        },
    });
