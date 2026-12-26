import DOMPurify from "dompurify";
import { NOTE_TEXT_STEPS, type NoteSize } from "./noteModel";

/** A note's text as it's drawn: only what the note's own editor writes */
export const safeNoteHtml = (html: string): string =>
    DOMPurify.sanitize(html, {
        ALLOWED_TAGS: ["p", "br", "strong", "b", "em", "i", "ul", "ol", "li"],
        ALLOWED_ATTR: [],
    });

/** The class both the drawn text and its editor lay out with (`StickyNotes.css`) */
export const NOTE_TEXT_CLASS = "sticky-note-text";

/** A note's text size and padding, in field units */
export const noteTextStyle = (size: NoteSize, pixelsPerStep: number) => ({
    fontSize: NOTE_TEXT_STEPS[size] * pixelsPerStep,
    padding: `${0.4 * pixelsPerStep}px ${0.6 * pixelsPerStep}px`,
});

/** How tall `html` is at a width and text size, in steps */
export function measuredNoteHeight(
    html: string,
    width: number,
    size: NoteSize,
    pixelsPerStep: number,
): number {
    const element = document.createElement("div");
    const { fontSize, padding } = noteTextStyle(size, pixelsPerStep);
    element.className = NOTE_TEXT_CLASS;
    element.innerHTML = safeNoteHtml(html);
    Object.assign(element.style, {
        position: "fixed",
        visibility: "hidden",
        boxSizing: "border-box",
        left: "0",
        top: "0",
        width: `${width * pixelsPerStep}px`,
        fontSize: `${fontSize}px`,
        padding,
    });
    document.body.append(element);
    const height = element.offsetHeight;
    element.remove();
    // Where nothing lays out (jsdom), one line
    return Math.max(height / pixelsPerStep, NOTE_TEXT_STEPS[size] * 1.3 + 0.8);
}
