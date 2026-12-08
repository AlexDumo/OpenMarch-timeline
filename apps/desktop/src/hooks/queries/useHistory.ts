import {
    getRedoStackLength,
    getUndoStackLength,
    performHistoryAction,
} from "@/db-functions";
import { db } from "@/global/database/db";
import { useEffect } from "react";
import {
    QueryClient,
    queryOptions,
    useMutation,
    useQuery,
    useQueryClient,
} from "@tanstack/react-query";
import { safelyInvalidateQueries } from "./utils";
import { takeStoredCounts } from "@/db-functions/endlessCounts";
import { subscribeHistoryChanges } from "@/db-functions/history";
import { invalidatePageQueries } from "./usePages";
import { measureKeys } from "./useMeasures";
import { allMarcherRowsQueryOptions } from "./useMarchers";
import { useSelectedMarchers } from "@/context/SelectedMarchersContext";
import { useSelectedPage } from "@/context/SelectedPageContext";
import { useTimingObjects } from "../useTimingObjects";
import { toast } from "sonner";
import tolgee from "@/global/singletons/Tolgee";
import { useMarcherOrderStore } from "@/pathways/marcherOrderStore";
import { undoInOrderSweep } from "@/pathways/orderSweepRoom";
import type Marcher from "@/global/classes/Marcher";
import { getSelectedPage } from "@/stores/SelectedPageStore";
import {
    getSelectedMarchers,
    setSelectedMarchers as setStoreSelectedMarchers,
} from "@/stores/SelectedMarchersStore";
import {
    type HistoryIssue,
    setPendingHistoryFocus,
    useHistoryFocusStore,
} from "@/stores/HistoryFocusStore";

const KEY_BASE = "history";

export const historyKeys = {
    all: () => [KEY_BASE] as const,
    canUndo: () => [KEY_BASE, "canUndo"] as const,
    canRedo: () => [KEY_BASE, "canRedo"] as const,
};

export const canUndoQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: historyKeys.canUndo(),
        queryFn: async () => {
            const undoStackLength = await getUndoStackLength(db);
            return undoStackLength > 0;
        },
        enabled,
    });

export const canRedoQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: historyKeys.canRedo(),
        queryFn: async () => {
            const redoStackLength = await getRedoStackLength(db);
            return redoStackLength > 0;
        },
        enabled,
    });

/**
 * Refreshes the beats, pages and measures after an edit that stored counts past the last one
 * (endless counts, docs/timeline/endless-counts.md EC-13): a move or a page flag can store counts
 * now, whatever queries the edit itself refreshes. Returns the unsubscribe.
 */
export const refreshAfterStoredCounts = (qc: QueryClient): (() => void) =>
    subscribeHistoryChanges(() => {
        if (takeStoredCounts())
            void invalidatePageQueries(qc).then(() =>
                qc.invalidateQueries({ queryKey: measureKeys.all() }),
            );
    });

/** Messages for an undo or redo that didn't apply, as Tolgee keys with English defaults */
export const HISTORY_FAILURE_MESSAGES = {
    error: {
        undo: {
            key: "actions.edit.undoFailed",
            defaultMessage: "The undo couldn't be applied, so nothing changed.",
        },
        redo: {
            key: "actions.edit.redoFailed",
            defaultMessage: "The redo couldn't be applied, so nothing changed.",
        },
    },
} as const;

type HistoryActionFailure = NonNullable<
    Awaited<ReturnType<typeof performHistoryAction>>["failure"]
>;

/**
 * Tells the user an undo or redo didn't apply. A failure leaves the stacks alone.
 */
export const toastHistoryActionFailure = (
    type: "undo" | "redo",
    failure: HistoryActionFailure,
) => {
    const { key, defaultMessage } =
        HISTORY_FAILURE_MESSAGES[failure.kind][type];
    const message = tolgee.t(key, defaultMessage);
    console.error(`${type} failed:`, failure.message);
    toast.error(message);
};

/** What an undo or redo found and where it asks to go. */
type PerformHistoryActionResponse = Awaited<
    ReturnType<typeof performHistoryAction>
>;

/** What an undo or redo reads and sets as it goes to the page it changed. */
export interface HistoryFocusPorts {
    /** The selected page's id, when the action starts */
    readonly currentPageId: () => number | undefined;
    readonly setSelectedMarchers: (marchers: Marcher[]) => void;
    /** Marcher rows to select from when the query cache has none */
    readonly marchers?: () => Marcher[] | undefined;
}

/** The selection stores: an undo or redo run outside React. */
const storeFocusPorts: HistoryFocusPorts = {
    currentPageId: () => getSelectedPage()?.id,
    setSelectedMarchers: setStoreSelectedMarchers,
};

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
 * Presses and key presses since the first undo or redo. Not a lone modifier, and not a held key's
 * repeats: holding Ctrl+Z repeats the undo it began, it doesn't choose anything else.
 */
let userInputs = 0;
let countingUserInputs = false;
const countUserInputs = () => {
    if (countingUserInputs || typeof window === "undefined") return;
    countingUserInputs = true;
    const count = (event: Event) => {
        if (
            event instanceof KeyboardEvent &&
            (event.repeat || MODIFIER_KEYS.has(event.key))
        )
            return;
        userInputs++;
    };
    // In the capture phase, so it is counted before a handler acts on it or stops it
    window.addEventListener("pointerdown", count, true);
    window.addEventListener("keydown", count, true);
};

/** The selection stores' marcher ids, comparable between two moments */
const selectionKey = () =>
    getSelectedMarchers()
        .map((m) => m.id)
        .sort((a, b) => a - b)
        .join(",");

/** What the user has as an undo or redo begins (after the press that asked for it). */
const issueHistoryAction = (): HistoryIssue => {
    countUserInputs();
    return {
        inputs: userInputs,
        pageId: getSelectedPage()?.id,
        selection: selectionKey(),
    };
};

/**
 * Whether the user chose a page or a selection after the undo or redo began (fork #1547): they
 * pressed or typed since, and the selected page or marchers differ from then. Their choice wins
 * over where the action goes. Changes with no input since (the action's own refresh moving the
 * playhead's page, deleted marchers leaving the selection) don't count.
 */
const userActedSince = (issued: HistoryIssue): boolean =>
    userInputs > issued.inputs &&
    (getSelectedPage()?.id !== issued.pageId ||
        selectionKey() !== issued.selection);

const selectHistoryMarchers = (
    ids: Set<number>,
    qc: QueryClient,
    ports: HistoryFocusPorts,
) => {
    // The marchers as fetched again after the action, so restored marchers can be selected
    const current =
        qc.getQueryData(allMarcherRowsQueryOptions().queryKey) ??
        ports.marchers?.();
    if (current)
        ports.setSelectedMarchers(current.filter((m) => ids.has(m.id)));
};

/** Undoes or redoes one step in the database (an open Set order closes instead). */
const startHistoryAction = async (
    type: "undo" | "redo",
    ports: HistoryFocusPorts,
): Promise<PerformHistoryActionResponse> => {
    // Set order open: undo and redo only close it (and bring back a shape tool it put
    // away), whichever control asked, the title bar's or a toast's as much as the keys
    if (useMarcherOrderStore.getState().sweep) {
        undoInOrderSweep(type === "redo");
        return {
            pageIdToGoTo: undefined,
            marcherIdsToSelect: undefined,
            queriesToInvalidate: undefined,
            tableNames: new Set<string>(),
        };
    }
    return performHistoryAction(type, db, {
        currentPageId: ports.currentPageId(),
    });
};

/** After the step: refreshes the queries it changed, and goes to the page and marchers it names. */
const finishHistoryAction = async (
    response: PerformHistoryActionResponse,
    type: "undo" | "redo",
    qc: QueryClient,
    ports: HistoryFocusPorts,
    issued: HistoryIssue | undefined,
) => {
    // Invalidate history query
    void qc.invalidateQueries({
        queryKey: [KEY_BASE],
    });

    if (response.failure) {
        toastHistoryActionFailure(type, response.failure);
        return;
    }

    if (response.queriesToInvalidate) {
        await safelyInvalidateQueries(response.queriesToInvalidate, qc);
    }

    // Positions need nothing: the resolver store follows the action's change batch

    // Page 0 has id 0, so compare with undefined. The page and its marchers are applied by
    // `usePerformHistoryAction`'s effect, once the page is in the page list; neither if the user
    // chose a page or marchers in the meantime.
    if (response.pageIdToGoTo != null)
        setPendingHistoryFocus({
            pageId: response.pageIdToGoTo,
            marcherIds: response.marcherIdsToSelect,
            issued,
        });
    else if (
        response.marcherIdsToSelect != null &&
        !(issued && userActedSince(issued))
    )
        selectHistoryMarchers(response.marcherIdsToSelect, qc, ports);
};

/**
 * Undo or redo outside React: the step, the queries it changed, and the page and marchers it names
 * (applied once the page is listed; see `HistoryFocusStore`). Unlike the editor's keys it doesn't go
 * through `historyQueue`, so it isn't ordered with key presses or placed-shape saves; only
 * `performHistoryAction`'s own lock orders it.
 */
export const runHistoryAction = async (
    type: "undo" | "redo",
    qc: QueryClient,
    ports: HistoryFocusPorts = storeFocusPorts,
): Promise<PerformHistoryActionResponse> => {
    const issued = issueHistoryAction();
    const response = await startHistoryAction(type, ports);
    await finishHistoryAction(response, type, qc, ports, issued);
    return response;
};

export const usePerformHistoryAction = () => {
    const qc = useQueryClient();
    const { pages } = useTimingObjects();
    // Items too: an undo can select the props it restored
    const { data: marchers } = useQuery(allMarcherRowsQueryOptions());
    const selectedMarchersContext = useSelectedMarchers();
    const setSelectedMarchers =
        selectedMarchersContext?.setSelectedMarchers ?? (() => {});
    const selectedPageContext = useSelectedPage();
    const setSelectedPage = selectedPageContext?.setSelectedPage ?? (() => {});
    const pendingFocus = useHistoryFocusStore((s) => s.pendingFocus);
    const ports: HistoryFocusPorts = {
        currentPageId: () => selectedPageContext?.selectedPage?.id,
        setSelectedMarchers,
        marchers: () => marchers,
    };

    // An action can target a page it just restored (redo "add page", undo "delete page"), which
    // the page list only has after it is fetched again. Go there, and select the marchers, once
    // it is in the list; the marchers are selected only together with that page.
    useEffect(() => {
        // The store's, not this render's: another mounted copy of this hook may have applied it
        const focus = useHistoryFocusStore.getState().pendingFocus;
        if (!focus) return;
        // The user went to a page or chose marchers since: theirs wins
        if (focus.issued && userActedSince(focus.issued)) {
            setPendingHistoryFocus(null);
            return;
        }
        const page = pages?.find((p) => p.id === focus.pageId);
        if (!page) return;
        setPendingHistoryFocus(null);
        if (selectedPageContext?.selectedPage?.id !== page.id)
            setSelectedPage(page);
        if (focus.marcherIds)
            selectHistoryMarchers(focus.marcherIds, qc, ports);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pendingFocus, pages]);

    return useMutation({
        // Before the action runs, as the press that asked for it is handled
        onMutate: () => issueHistoryAction(),
        mutationFn: (type: "undo" | "redo") => startHistoryAction(type, ports),
        onSuccess: (response, type, issued) =>
            finishHistoryAction(response, type, qc, ports, issued),
    });
};
