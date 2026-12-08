import { create } from "zustand";
import { getSelectedPage } from "./SelectedPageStore";
import { getSelectedMarchers } from "./SelectedMarchersStore";

/**
 * Where an undo or redo asked to go, kept until that page is in the page list (fork #376). A
 * store rather than hook state, so an undo run outside React still goes there: a mounted
 * `usePerformHistoryAction` (the editor's history keys always are) applies it once the page is
 * listed. The marchers are selected only together with that page. `SelectedPageProvider` drops
 * it when a show opens or closes, so it can't carry into another show.
 */
export interface PendingHistoryFocus {
    readonly pageId: number;
    readonly marcherIds: Set<number> | undefined;
    /** What the user had as the action began; a page or selection they choose since wins (#1547) */
    readonly issued?: HistoryIssue;
}

/** What the user had when an undo or redo was asked for (`issueHistoryAction`) */
export interface HistoryIssue {
    /** `userInputs` then */
    readonly inputs: number;
    /** `userEscapes` then */
    readonly escapes: number;
    readonly pageId: number | undefined;
    /** The selected marchers' ids, sorted and joined */
    readonly selection: string;
}

export const useHistoryFocusStore = create<{
    readonly pendingFocus: PendingHistoryFocus | null;
}>(() => ({ pendingFocus: null }));

export const setPendingHistoryFocus = (
    pendingFocus: PendingHistoryFocus | null,
): void =>
    useHistoryFocusStore.setState((state) =>
        state.pendingFocus === pendingFocus ? state : { pendingFocus },
    );

/** Keys that only change what the next key does: pressing one alone isn't acting yet */
const MODIFIER_KEYS = new Set([
    "Alt",
    "AltGraph",
    "CapsLock",
    "Control",
    "Fn",
    "Meta",
    "Shift",
]);

/**
 * Presses and key presses since the first undo or redo was asked for. Not a lone modifier, and
 * not a held key's repeats: holding Ctrl+Z repeats the undo it began, it doesn't choose anything
 * else. Escape is also counted on its own: it says "not this" even when nothing is selected.
 */
let userInputs = 0;
let userEscapes = 0;
let countingUserInputs = false;
const countUserInputs = () => {
    if (countingUserInputs || typeof window === "undefined") return;
    countingUserInputs = true;
    const count = (event: Event) => {
        if (event instanceof KeyboardEvent) {
            if (event.repeat || MODIFIER_KEYS.has(event.key)) return;
            if (event.key === "Escape") userEscapes++;
        }
        userInputs++;
    };
    // In the capture phase, so it is counted before a handler acts on it or stops it
    window.addEventListener("pointerdown", count, true);
    window.addEventListener("keydown", count, true);
};

/** The selected marchers' ids, comparable between two moments */
const selectionKey = () =>
    getSelectedMarchers()
        .map((m) => m.id)
        .sort((a, b) => a - b)
        .join(",");

/**
 * What the user has as an undo or redo is asked for: called when the press is handled (or queued),
 * after the press itself, so that press isn't counted as acting after it.
 */
export const issueHistoryAction = (): HistoryIssue => {
    countUserInputs();
    return {
        inputs: userInputs,
        escapes: userEscapes,
        pageId: getSelectedPage()?.id,
        selection: selectionKey(),
    };
};

/**
 * Whether the user chose something after the undo or redo was asked for (fork #1547), so their
 * choice wins over the page and marchers the action goes to: they pressed Escape, or they pressed
 * or typed and the selected page or marchers differ from then. Changes with no input since (the
 * action's own refresh moving the playhead's page, deleted marchers leaving the selection) don't
 * count.
 */
export const userActedSince = (issued: HistoryIssue): boolean =>
    userEscapes > issued.escapes ||
    (userInputs > issued.inputs &&
        (getSelectedPage()?.id !== issued.pageId ||
            selectionKey() !== issued.selection));
