import { useEffect, useRef } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import HardBreak from "@tiptap/extension-hard-break";
import { create } from "zustand";
import { NOTE_TEXT_CLASS } from "./noteText";
import { useStickyNotesStore } from "./stickyNotesStore";

/** The open note's text editor, for the bar's Bold, Italic and list buttons */
export const useNoteEditorStore = create<{ editor: Editor | null }>(() => ({
    editor: null,
}));

/**
 * A sticky note's text while it's typed, in the note itself: bold, italic and lists, as page notes
 * have. Enter breaks the line (in a list it adds an item). What's typed is kept in the notes store
 * until the edit ends, with the height it takes, so ending it never needs this on screen.
 */
export function NoteTextEditor({
    text,
    pixelsPerStep,
}: {
    /** The text it opens with; later changes to it are its own */
    text: string;
    pixelsPerStep: number;
}) {
    const root = useRef<HTMLDivElement>(null);
    const editor = useEditor({
        extensions: [
            StarterKit.configure({
                codeBlock: false,
                code: false,
                blockquote: false,
                heading: false,
                horizontalRule: false,
                strike: false,
                hardBreak: false,
            }),
            HardBreak.extend({
                addKeyboardShortcuts() {
                    return {
                        Enter: () =>
                            !this.editor.isActive("listItem") &&
                            this.editor.commands.setHardBreak(),
                    };
                },
            }),
        ],
        content: text,
        autofocus: "end",
        editorProps: {
            attributes: {
                class: `${NOTE_TEXT_CLASS} select-text outline-hidden`,
                spellcheck: "true",
                autocapitalize: "sentences",
                autocomplete: "off",
            },
        },
        onUpdate({ editor }) {
            useStickyNotesStore.setState({
                live: {
                    text: editor.isEmpty ? "" : editor.getHTML(),
                    // Laid out at the field's own scale, whatever the zoom
                    height:
                        (root.current?.parentElement?.offsetHeight ?? 0) /
                        pixelsPerStep,
                },
            });
        },
    });
    useEffect(() => {
        useNoteEditorStore.setState({ editor });
        return () => useNoteEditorStore.setState({ editor: null });
    }, [editor]);
    return <EditorContent ref={root} editor={editor} />;
}
