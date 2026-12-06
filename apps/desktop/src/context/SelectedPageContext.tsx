import { ReactNode, useEffect } from "react";
import { useTimingObjects } from "@/hooks";
import {
    putSelectedPage,
    selectedPageSync,
    useSelectedPageStore,
} from "@/stores/SelectedPageStore";

/**
 * Keeps the page selection store (`SelectedPageStore`) in step with the open show: hands it the
 * latest page list, refreshes the selected page when the list changes, selects a page asked for
 * before it was listed, and clears the selection when the show closes (this unmounts).
 */
export function SelectedPageProvider({ children }: { children: ReactNode }) {
    const { pages } = useTimingObjects();
    // The latest page list, for a setter called through an older render's closure
    selectedPageSync.pages = pages;

    // A show that closes takes its selection with it, as the old React state did
    useEffect(
        () => () => {
            selectedPageSync.pages = [];
            selectedPageSync.pageToSelect = null;
            putSelectedPage(null);
        },
        [],
    );

    // Update the selected page if the pages list changes. This refreshes the information of the selected page
    useEffect(() => {
        let pageWasSet = false;
        const pageToSelect = selectedPageSync.pageToSelect;
        if (
            pageToSelect?.expires !== undefined &&
            Date.now() > pageToSelect.expires
        )
            selectedPageSync.pageToSelect = null;
        else if (pageToSelect) {
            const page = pages.find((p) => p.id === pageToSelect.id);
            if (page) {
                putSelectedPage(page);
                pageWasSet = true;
                selectedPageSync.pageToSelect = null;
            }
        }
        // From the latest selection, not this render's: a child's effect may have selected a
        // page in this same commit (the timeline page bridge selecting a page + just added), and
        // refreshing the page this render saw would undo that
        if (!pageWasSet) {
            const current = useSelectedPageStore.getState().selectedPage;
            if (current)
                putSelectedPage(
                    pages.find((page) => page.id === current.id) || null,
                );
        }
    }, [pages]);

    return children;
}

/** The selected page and its setters, from `SelectedPageStore`. */
export function useSelectedPage() {
    return useSelectedPageStore();
}
