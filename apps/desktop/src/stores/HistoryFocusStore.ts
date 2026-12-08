import { create } from "zustand";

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
    /**
     * The selected page's box when it was the timeline's window as the action started (#1553):
     * if the action goes to that same page and changes its size, its box at the new size is
     * selected.
     */
    readonly pageBox?: SelectedPageBox;
}

/** A page's box on the timeline, `[start, end)` in spec beats */
export interface SelectedPageBox {
    readonly pageId: number;
    readonly start: number;
    readonly end: number;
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
