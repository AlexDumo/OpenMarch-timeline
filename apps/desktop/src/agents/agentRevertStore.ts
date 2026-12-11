import { create } from "zustand";

/**
 * In-memory log of non-undo changes an agent made in this session (settings now; playback, view
 * and selection in later steps). Shown in the Revert drawer on `AgentIndicator` so the person can
 * reverse any change that doesn't have an undo step in one click.
 */

export type AgentRevertCategory = "setting" | "playback" | "view" | "selection";

/** Plain primitive value displayed as before → after in the Revert drawer (never user prose). */
export type RevertDisplayValue = string | number | boolean | null;

export interface AgentRevertEntry {
    readonly id: string;
    readonly category: AgentRevertCategory;
    /** Sanitized agent display name (e.g. "Claude Desktop" or "An agent") */
    readonly agent: string;
    readonly madeAt: number;
    /** Tolgee key naming what changed (e.g. a setting name) */
    readonly labelKey: string;
    readonly labelParams?: Readonly<Record<string, string | number>>;
    /** Optional before/after display values for settings or numeric tweaks */
    readonly fromValue?: RevertDisplayValue;
    readonly toValue?: RevertDisplayValue;
    readonly reverted: boolean;
    /** Restores the previous state; throws or rejects only if reverting failed */
    readonly revert: () => Promise<void> | void;
}

export type NewAgentRevertEntry = Omit<AgentRevertEntry, "id" | "reverted">;

const MAX_REVERT_ENTRIES = 50;

let nextEntryId = 0;

interface AgentRevertStoreState {
    /** Newest first */
    readonly entries: readonly AgentRevertEntry[];
    /** Entry ids currently running their async revert callback */
    readonly revertingIds: readonly string[];
    record: (entry: NewAgentRevertEntry) => string;
    revertEntry: (id: string) => Promise<boolean>;
    revertAll: () => Promise<void>;
    reset: () => void;
}

export const useAgentRevertStore = create<AgentRevertStoreState>(
    (set, get) => ({
        entries: [],
        revertingIds: [],

        record: (entry) => {
            const id = `rv_${++nextEntryId}`;
            const full: AgentRevertEntry = { ...entry, id, reverted: false };
            set((state) => ({
                entries: [full, ...state.entries].slice(0, MAX_REVERT_ENTRIES),
            }));
            return id;
        },

        revertEntry: async (id) => {
            const state = get();
            const entry = state.entries.find((item) => item.id === id);
            if (!entry || entry.reverted || state.revertingIds.includes(id))
                return false;
            set((s) => ({ revertingIds: [...s.revertingIds, id] }));
            try {
                await entry.revert();
                set((s) => ({
                    entries: s.entries.map((item) =>
                        item.id === id ? { ...item, reverted: true } : item,
                    ),
                    revertingIds: s.revertingIds.filter((r) => r !== id),
                }));
                return true;
            } catch (error) {
                console.error("Reverting agent change failed", error);
                set((s) => ({
                    revertingIds: s.revertingIds.filter((r) => r !== id),
                }));
                return false;
            }
        },

        revertAll: async () => {
            // Entries are stored newest-first, so walking in order unwinds stacked edits to the
            // same setting back to the original value.
            const targets = get()
                .entries.filter((item) => !item.reverted)
                .map((item) => item.id);
            for (const id of targets) {
                await get().revertEntry(id);
            }
        },

        reset: () => {
            nextEntryId = 0;
            set({ entries: [], revertingIds: [] });
        },
    }),
);

export const recordAgentRevertEntry = (entry: NewAgentRevertEntry): string =>
    useAgentRevertStore.getState().record(entry);

export const resetAgentRevertEntries = (): void =>
    useAgentRevertStore.getState().reset();
