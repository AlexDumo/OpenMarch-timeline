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
