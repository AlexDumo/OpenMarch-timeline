import { create } from "zustand";
import type Marcher from "@/global/classes/Marcher";

/**
 * The marchers (and props) selected in the open show. A store rather than React state, so code
 * outside React (commands, agents) can read and set the selection (fork #376).
 *
 * `SelectedMarchersProvider` keeps it in step with the show while a show is open: it drops
 * marchers that are deleted or hidden at the shown beat, and clears the selection when the show
 * closes. So a write from outside React should read the selection back.
 */
interface SelectedMarchersState {
    readonly selectedMarchers: Marcher[];
    readonly setSelectedMarchers: (marchers: Marcher[]) => void;
}

export const useSelectedMarchersStore = create<SelectedMarchersState>(
    (set) => ({
        selectedMarchers: [],
        // The same array again changes nothing and re-renders no one, as React state did
        setSelectedMarchers: (selectedMarchers) =>
            set((state) =>
                state.selectedMarchers === selectedMarchers
                    ? state
                    : { selectedMarchers },
            ),
    }),
);

/** The current selection, outside React. */
export const getSelectedMarchers = (): Marcher[] =>
    useSelectedMarchersStore.getState().selectedMarchers;

/** Replaces the selection, outside React. */
export const setSelectedMarchers = (marchers: Marcher[]): void =>
    useSelectedMarchersStore.getState().setSelectedMarchers(marchers);
