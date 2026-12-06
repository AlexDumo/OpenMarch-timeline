/**
 * Tap tempo's key (#1061): the tapTempo action (T, as the user bound it) taps while tempo mode's
 * lanes are shown, which hold it. It was a raw listener in `TempoBand` until it became an action,
 * so the shortcut list shows it and Settings can change it.
 */
import { currentKeyPressTime } from "@/shortcuts/registry";
import { useActionHandler } from "@/shortcuts/useActionHandler";
import { dialogHasKeys } from "./tempoShortcuts";
import { useTempoUi } from "./tempoUi";

export function useTapTempoAction(): void {
    useActionHandler(
        "tapTempo",
        () => useTempoUi.getState().tap(performance.now()),
        {
            onPress: () => {
                // T is a letter a dialog may want (or that would act behind it); tap tempo's own
                // panel isn't one
                if (dialogHasKeys(document.activeElement)) return;
                // When the key went down (the same clock as performance.now), not when this runs:
                // a busy frame mustn't move the tap
                useTempoUi
                    .getState()
                    .tap(currentKeyPressTime() ?? performance.now());
            },
        },
    );
}
