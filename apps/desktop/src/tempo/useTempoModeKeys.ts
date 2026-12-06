/**
 * Tempo mode's keys, for as long as the editor's timeline is on screen: the toggleTempoMode
 * action (Shift+T, as the user bound it; the palette; the touch transport's "…") turns tempo mode
 * ("Edit music") on and off, and while it's on, a capture-phase guard leaves only navigation keys
 * on (`installTempoKeyGuard`). They used to live in the Edit music button, which the touch
 * transport doesn't show (tablet 3.5, #888): mounted from the timeline panel, they work whichever
 * control turned tempo mode on. Shift+T was a raw listener until #1061 made it the action's key,
 * so the shortcut list shows it and Settings can change it.
 */
import { useEffect } from "react";
import { useActionHandler } from "@/shortcuts/useActionHandler";
import { useTempoModeStore } from "./tempoModeStore";
import { dialogHasKeys, installTempoKeyGuard } from "./tempoShortcuts";

const toggle = () => useTempoModeStore.getState().toggle();

export function useTempoModeKeys(): void {
    // Tempo mode leaves only navigation keys on (and its own)
    useEffect(() => installTempoKeyGuard(), []);
    useActionHandler("toggleTempoMode", toggle, {
        // The key isn't for tempo mode behind a dialog (the palette and buttons still run it)
        onPress: () => {
            if (!dialogHasKeys(document.activeElement)) toggle();
        },
    });
}
