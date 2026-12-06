import { useActionHandler } from "@/shortcuts/useActionHandler";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import type { FieldViewFrom } from "./fieldViewFrom";

/** The side the editor shows the field from (`UiSettings.fieldViewFrom`). */
export const useFieldViewFrom = (): FieldViewFrom =>
    useUiSettingsStore((s) => s.uiSettings.fieldViewFrom ?? "audience");

/** Shows the field from `side`: the performers' turns it half a turn (`setViewTurned`). */
export function setFieldViewFrom(side: FieldViewFrom): void {
    const { uiSettings, setUiSettings } = useUiSettingsStore.getState();
    if ((uiSettings.fieldViewFrom ?? "audience") === side) return;
    setUiSettings({ ...uiSettings, fieldViewFrom: side });
}

/** Switches between the audience's and the performers' view of the field. */
export function toggleFieldViewFrom(): void {
    const now = useUiSettingsStore.getState().uiSettings.fieldViewFrom;
    setFieldViewFrom(now === "performer" ? "audience" : "performer");
}

/**
 * View field from performers (or audience): the palette, the View menu's tick and the display
 * bar's button run it. Checked while the field is seen from the performers' side. Registered by
 * the field.
 */
export function useFieldViewFromAction(): void {
    const side = useFieldViewFrom();
    useActionHandler("toggleFieldViewFrom", toggleFieldViewFrom, {
        checked: side === "performer",
    });
}
