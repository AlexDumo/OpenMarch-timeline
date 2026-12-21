import type { PresenceStateV1 } from "@/collab/presence";
import {
    playbackStartInfoRef,
    getLivePlaybackPosition,
    getLivePlaybackRate,
} from "@/components/timeline/audio/AudioPlayer";
import { useIsPlayingStore } from "@/stores/IsPlayingStore";
import { useSelectedMarchersStore } from "@/stores/SelectedMarchersStore";
import {
    fieldBeat,
    useTimelineSelectionStore,
} from "@/stores/TimelineSelectionStore";
import type { CountClock } from "@/timeline/countGrid";
import { pageAtPlayhead, type FlagPage } from "@/timeline/timelinePlayhead";
import { elementToField, useFieldViewStore } from "@/field/three/fieldView";
import { selectionForPresence, type PresenceActivity } from "@/collab/presence";
import { localClaim, useClaimsStore } from "@/collab/claims/claimsStore";
import { isWatchingOnly } from "@/collab/session/watchMode";

/**
 * This person's own state, as the publisher sends it: read from the stores the app already has,
 * never written to them.
 */

/** Where this person's pointer is over the field (field units), set by the field's presence layer */
let pointer: { x: number; y: number } | null = null;
const pointerListeners = new Set<() => void>();

export const localFieldPointer = {
    get: () => pointer,
    set(next: { x: number; y: number } | null) {
        if (next === pointer) return;
        if (next && pointer && next.x === pointer.x && next.y === pointer.y)
            return;
        pointer = next;
        for (const listener of [...pointerListeners]) listener();
    },
    subscribe(listener: () => void) {
        pointerListeners.add(listener);
        return () => {
            pointerListeners.delete(listener);
        };
    },
};

/** Your playhead now (spec beats): the live position while you play, else the beat the field shows */
export function localPlayhead(clock: CountClock | null): {
    playing: boolean;
    beat: number;
} {
    const playing = useIsPlayingStore.getState().isPlaying;
    if (playing && clock && playbackStartInfoRef.current) {
        const beat = clock.beatAtTime(getLivePlaybackPosition());
        if (Number.isFinite(beat)) return { playing, beat: Math.max(beat, 0) };
    }
    return {
        playing,
        beat: fieldBeat(useTimelineSelectionStore.getState()),
    };
}

/** Rounds field and beat numbers, so a state is small and a sub-pixel jitter isn't news */
const round = (value: number, places: number) => {
    const f = 10 ** places;
    return Math.round(value * f) / f;
};

/** The part of the field on screen, or undefined when the field isn't */
function localView(): PresenceStateV1["view"] {
    const view = useFieldViewStore.getState();
    if (view.width <= 0 || view.height <= 0 || view.zoom <= 0) return undefined;
    const middle = elementToField(view, view.width / 2, view.height / 2);
    const turned = view.turn % 2 === 1;
    const across = view.width / view.zoom;
    const down = view.height / view.zoom;
    return {
        x: round(middle.x, 1),
        y: round(middle.y, 1),
        width: round(turned ? down : across, 1),
        height: round(turned ? across : down, 1),
    };
}

export function samplePresence({
    clock,
    pages,
    activity,
    following,
}: {
    readonly clock: CountClock | null;
    readonly pages: readonly FlagPage[];
    readonly activity: PresenceActivity;
    readonly following: string | null;
}): PresenceStateV1 {
    const { playing, beat } = localPlayhead(clock);
    const timeline = useTimelineSelectionStore.getState();
    const edit =
        timeline.selection.kind === "range"
            ? { start: timeline.selection.start, end: timeline.selection.end }
            : null;
    const range = timeline.loop
        ? { start: timeline.loop.start, end: timeline.loop.end }
        : edit;
    const speed = playing ? getLivePlaybackRate() : 1;
    const cursor = localFieldPointer.get();
    const view = localView();
    const selected = useSelectedMarchersStore
        .getState()
        .selectedMarchers.map((marcher) => marcher.id);
    // A watcher only reads: selecting performers to look at them claims nothing
    const claim = isWatchingOnly()
        ? null
        : localClaim.claim(selected, activity);
    const busy = useClaimsStore.getState().ownBusy;
    return {
        v: 1,
        time: {
            at: round(beat, 3),
            pageId: pageAtPlayhead(pages, beat)?.id ?? null,
        },
        playing,
        ...(playing && speed !== 1 ? { speed } : {}),
        range,
        selection: selectionForPresence(selected),
        cursor: cursor
            ? { x: round(cursor.x, 2), y: round(cursor.y, 2) }
            : null,
        ...(view ? { view } : {}),
        activity,
        following,
        ...(claim ? { claim } : {}),
        ...(busy ? { busy: { what: "timing" } as const } : {}),
    };
}
