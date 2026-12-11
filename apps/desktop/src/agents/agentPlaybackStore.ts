import { create } from "zustand";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";

/**
 * Tracks whether playback was started by an outside AI agent (and which one), so
 * `AgentIndicator` can show "Playing · <agent>" while agent-initiated playback is running.
 * Automatically clears as soon as playback stops (from the person, the driver, or an agent)
 * or when a show opens/closes.
 */

interface AgentPlaybackState {
    /** Sanitized display name of the agent that started the current playback run, or `null`. */
    readonly playingAgent: string | null;
    readonly setPlayingAgent: (agent: string | null) => void;
    readonly clear: () => void;
}

export const useAgentPlaybackStore = create<AgentPlaybackState>((set) => ({
    playingAgent: null,
    setPlayingAgent: (playingAgent) =>
        set((state) =>
            state.playingAgent === playingAgent ? state : { playingAgent },
        ),
    clear: () =>
        set((state) =>
            state.playingAgent === null ? state : { playingAgent: null },
        ),
}));

// Whenever playback stops for any reason, clear the agent playback owner.
useIsPlayingStore.subscribe((state, prevState) => {
    if (prevState.isPlaying && !state.isPlaying) {
        useAgentPlaybackStore.getState().clear();
    }
});

/** Records which agent started playback (or `null` to clear). */
export const setAgentPlaybackOwner = (agent: string | null): void =>
    useAgentPlaybackStore.getState().setPlayingAgent(agent);

/** Clears the agent playback owner. */
export const clearAgentPlaybackOwner = (): void =>
    useAgentPlaybackStore.getState().clear();
