import { useUiSettingsStore } from "@/stores/UiSettingsStore";

/** Shows or hides every sticky note on the field (saved with the UI settings) */
export function setStickyNotesShown(shown: boolean): void {
    const { uiSettings, setUiSettings } = useUiSettingsStore.getState();
    if (uiSettings.stickyNotes !== shown)
        setUiSettings({ ...uiSettings, stickyNotes: shown });
}
