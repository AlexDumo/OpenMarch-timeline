import { create } from "zustand";

/**
 * Whether the show is playing. A store rather than React state, so code outside React (commands,
 * agents) can read it and start or stop playback (fork #376). `IsPlayingProvider` clears it when
 * the show closes.
 */
interface IsPlayingState {
    readonly isPlaying: boolean;
    readonly setIsPlaying: (isPlaying: boolean) => void;
}

export const useIsPlayingStore = create<IsPlayingState>((set) => ({
    isPlaying: false,
    // The same value again changes nothing and re-renders no one, as React state did
    setIsPlaying: (isPlaying) =>
        set((state) => (state.isPlaying === isPlaying ? state : { isPlaying })),
}));

/** Whether the show is playing, outside React. */
export const getIsPlaying = (): boolean =>
    useIsPlayingStore.getState().isPlaying;

/** Starts or stops playback, outside React. */
export const setIsPlaying = (isPlaying: boolean): void =>
    useIsPlayingStore.getState().setIsPlaying(isPlaying);
