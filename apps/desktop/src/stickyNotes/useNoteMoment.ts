import { useMemo } from "react";
import { useIsPlaying } from "@/context/IsPlayingContext";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import {
    fieldBeat,
    useTimelineSelectionStore,
} from "@/stores/TimelineSelectionStore";
import { endlessIdOf } from "@/timeline/endlessTimeline";
import { pageAtBeatOfFlags, pageFlags } from "@/timeline/timelinePlayhead";
import { usePlayingPage } from "@/timeline/usePlayingPage";
import {
    noteOrder,
    sameMoment,
    type NoteMoment,
    type NoteOrder,
    type NotePage,
} from "./noteModel";

/** The show's pages and beats, as the notes' rules read them */
export function useNoteOrder(): NoteOrder {
    const { pages, beats } = useTimingObjects();
    return useMemo(() => noteOrder(pages, beats), [pages, beats]);
}

/** Every page's stretch of the timeline */
export function useNotePages(): readonly (NotePage & { name: string })[] {
    const { pages } = useTimingObjects();
    return useMemo(
        () =>
            pageFlags(pages).map(({ page, range }) => ({
                id: page.id,
                name: page.name,
                start: range?.start ?? 0,
                end: range?.end ?? 0,
            })),
        [pages],
    );
}

/** Where the field is in the show: the page, and the count while it's paused */
export function useNoteMoment(): NoteMoment {
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    const { pages } = useTimingObjects();
    const playing = usePlayingPage();
    const flags = useMemo(() => pageFlags(pages), [pages]);
    const beat = useTimelineSelectionStore(fieldBeat);
    const pausedPage = pageAtBeatOfFlags(flags, beat)?.id ?? null;
    const pageId = isPlaying ? (playing?.id ?? pausedPage) : pausedPage;
    const pausedBeat = isPlaying ? null : Math.round(beat);
    return useMemo(() => ({ pageId, pausedBeat }), [pageId, pausedBeat]);
}

/**
 * The beat a note made for "this count" sits on. Past the stored counts it is an endless id, whose
 * counts the write stores first, as a cue's does.
 */
export const noteBeatId = (
    beats: readonly { readonly id: number }[],
    beat: number,
): number => {
    const index = sameMoment(beat);
    return beats[index]?.id ?? endlessIdOf(index);
};
