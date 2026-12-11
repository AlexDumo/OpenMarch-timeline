import { create } from "zustand";

/**
 * Temporary field highlight set by an agent (`show_on_field` in default `"highlight"` mode).
 * Drawn on top of the 2D field without touching `SelectedMarchersStore`, and cleared on the
 * person's next click/tap or when a show opens/closes.
 */

export interface AgentFieldHighlight {
    /** Marcher and prop ids currently highlighted on the field (deduplicated, in request order). */
    readonly marcherIds: readonly number[];
    /** Sanitized agent display name shown in the highlight badge (e.g. "Claude Desktop"). */
    readonly agent: string;
    /** Monotonic counter so repeated highlights replay their brief entrance fade. */
    readonly token: number;
}

let highlightSeq = 0;

interface AgentHighlightState {
    readonly highlight: AgentFieldHighlight | null;
    readonly setHighlight: (
        marcherIds: readonly number[],
        agent: string,
    ) => void;
    readonly clear: () => void;
}

export const useAgentHighlightStore = create<AgentHighlightState>((set) => ({
    highlight: null,
    setHighlight: (marcherIds, agent) => {
        if (marcherIds.length === 0) {
            set((state) =>
                state.highlight === null ? state : { highlight: null },
            );
            return;
        }
        set({
            highlight: {
                marcherIds: [...marcherIds],
                agent,
                token: ++highlightSeq,
            },
        });
    },
    clear: () =>
        set((state) =>
            state.highlight === null ? state : { highlight: null },
        ),
}));

/** Sets (or clears, when `marcherIds` is empty) the temporary agent field highlight. */
export const setAgentHighlight = (
    marcherIds: readonly number[],
    agent: string,
): void => useAgentHighlightStore.getState().setHighlight(marcherIds, agent);

/** Clears any active temporary agent field highlight. */
export const clearAgentHighlight = (): void =>
    useAgentHighlightStore.getState().clear();
