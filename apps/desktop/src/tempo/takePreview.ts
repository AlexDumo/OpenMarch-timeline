/**
 * Tap along's review plays the take (fork #1555; owner, 2026-12-08: "the fermata didn't hold
 * … until I pressed Keep"). While a take is reviewed, playback, the metronome and the field read
 * its count lengths and music offset from the queries' cache. The file is untouched until Keep.
 *
 * A reload while the review is open (the window coming back, undo, a dialog opening) would put
 * the file's values back under it, so a reload already on its way is cancelled and each one that
 * lands gets the take put back on it.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { DatabaseBeat } from "@/db-functions/beat";
import { beatKeys } from "@/hooks/queries/useBeats";
import { tempoSettingsKey } from "./audioOffset";

export interface TakePreview {
    /** Count lengths by spec beat, as Keep would write them */
    durations: readonly number[];
    /** The music offset Keep would write, when the take moves the music */
    audioOffset?: number;
}

type SettingsRow = Record<string, unknown> | null;

/** Put the take on the queries until the returned stop is called */
export function previewTake(
    client: QueryClient,
    take: TakePreview,
): () => void {
    const beatsKey = beatKeys.all();
    let live = true;
    const applyBeats = () => {
        const beats = client.getQueryData<DatabaseBeat[]>(beatsKey);
        if (!beats) return;
        let changed = false;
        const next = beats.map((beat, i) => {
            const length = take.durations[i];
            if (i < 1 || length === undefined || beat.duration === length)
                return beat;
            changed = true;
            return { ...beat, duration: length };
        });
        if (changed) client.setQueryData(beatsKey, next);
    };
    const applyOffset = () => {
        if (take.audioOffset === undefined) return;
        const row = client.getQueryData<SettingsRow>(tempoSettingsKey);
        if (row?.audio_offset_seconds === take.audioOffset) return;
        client.setQueryData<SettingsRow>(tempoSettingsKey, {
            ...(row ?? { id: 0 }),
            audio_offset_seconds: take.audioOffset,
        });
    };
    const apply = () => {
        if (!live) return;
        applyBeats();
        applyOffset();
    };
    void Promise.all([
        client.cancelQueries({ queryKey: beatsKey, exact: true }),
        client.cancelQueries({ queryKey: tempoSettingsKey, exact: true }),
    ]).then(apply);
    apply();
    const watched = new Set([
        JSON.stringify(beatsKey),
        JSON.stringify(tempoSettingsKey),
    ]);
    const unsubscribe = client.getQueryCache().subscribe((event) => {
        if (
            event.type === "updated" &&
            event.action.type === "success" &&
            watched.has(JSON.stringify(event.query.queryKey))
        )
            apply();
    });
    return () => {
        live = false;
        unsubscribe();
    };
}

/** The review is over: read the file's count lengths and music offset again */
export function endTakePreview(client: QueryClient): void {
    void client.invalidateQueries({ queryKey: beatKeys.all(), exact: true });
    void client.invalidateQueries({ queryKey: tempoSettingsKey, exact: true });
}
