import { useEffect } from "react";
import tolgee from "@/global/singletons/Tolgee";
import { useActionHandler } from "@/shortcuts/useActionHandler";
import { setStickyNotesShown } from "./stickyNotesShown";
import { armNoteTool, NEW_NOTE, useStickyNotesStore } from "./stickyNotesStore";
import type { NoteCommands } from "./useNoteCommands";
import { useNoteToolRefusal } from "./useNoteTool";

/**
 * The Sticky note tool, and the keys a selected note takes over while it's `usable` (it shows, and
 * the show is paused), on top of the field's own: Enter edits its text, Delete deletes it and
 * Escape lets go of it. Typing in a note has its own keys (`StickyNotesLayer`).
 */
export function useNoteActionHandlers(
    commands: NoteCommands,
    usable: boolean,
): void {
    const placing = useStickyNotesStore((s) => s.placing);
    const editing = useStickyNotesStore((s) => s.editing);
    const refusal = useNoteToolRefusal();
    useActionHandler(
        "addStickyNote",
        () => {
            commands.finish();
            setStickyNotesShown(true);
            armNoteTool(!useStickyNotesStore.getState().placing);
        },
        {
            enabled: refusal === null,
            checked: placing,
            disabledReason: refusal ?? undefined,
        },
    );
    // A tool opened meanwhile takes the field
    useEffect(() => {
        if (refusal !== null) armNoteTool(false);
    }, [refusal]);

    useActionHandler("deleteStickyNote", commands.remove, {}, usable);
    // Delete and Backspace: the one canvas action on those keys, which only its own tool handles
    useActionHandler(
        "shapeRemoveLastPoint",
        commands.remove,
        {},
        usable && !editing,
    );
    useActionHandler(
        "applyShape",
        () => {
            const { selected } = useStickyNotesStore.getState();
            if (selected !== null && selected !== NEW_NOTE)
                commands.editText(selected);
        },
        { label: () => tolgee.t("stickyNotes.editText") },
        usable && !editing,
    );
    useActionHandler(
        "cancelAlignmentUpdates",
        () => {
            if (useStickyNotesStore.getState().placing) armNoteTool(false);
            else if (editing) commands.finish();
            else commands.select(null);
        },
        {},
        usable || placing,
    );
}
