import { useEffect } from "react";
import { visibleAt } from "@openmarch/core";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import type { FieldMarchers } from "@/field/three/fieldMarchers";
import type { FieldDimming } from "@/field/three/fieldDimming";
import { cueClockAtBeat } from "./fieldFacing";
import { facingMarcherIds, type EditorCues } from "./useShowCues";

/**
 * Who's on the 2D field at each beat drawn, from the show's Visible cues (fork #1245): a marcher
 * or prop that's off isn't drawn or hit, as in the 3D View, unless Show on field › Hidden is on or
 * it's selected; then it's drawn faint and can be pressed. `show` is the field's one compile
 * (`useShowCues`). A show with no Visible cue puts nobody off, at no cost per frame.
 */
export function useFieldPresence(
    marchers: FieldMarchers,
    dimming: FieldDimming,
    show: EditorCues | null,
): void {
    const beats = useTimingObjects()?.beats;
    const showHidden = useUiSettingsStore(
        (s) => s.uiSettings.showHiddenOnField === true,
    );
    useEffect(() => {
        if (!show || !beats || !show.cues.some((c) => c.type === "visible")) {
            marchers.setPresence(null);
            return;
        }
        const takers = new Set(facingMarcherIds(show));
        marchers.setPresence({
            showHidden,
            offAt: (id, beat) =>
                takers.has(id) &&
                !visibleAt(
                    show.compiled,
                    id,
                    cueClockAtBeat(beats, show.countOfBeat, beat),
                ),
        });
    }, [marchers, show, beats, showHidden]);
    // Draw the off-but-shown ones faint, in every layer that reads the dimming
    useEffect(() => {
        const push = () => dimming.setFaint(marchers.faintIds);
        push();
        return marchers.subscribe(push);
    }, [marchers, dimming]);
    useEffect(() => () => marchers.setPresence(null), [marchers]);
}

/** Show on field › Hidden on or off (its switch and the palette's action). */
export function toggleHiddenOnField(): void {
    const { uiSettings, setUiSettings } = useUiSettingsStore.getState();
    setUiSettings({
        ...uiSettings,
        showHiddenOnField: uiSettings.showHiddenOnField !== true,
    });
}
