/**
 * Hiding a prop and showing its name are per-user settings keyed by item id
 * (`UiSettingsStore.hiddenPropIds`, `propNameOverrides`). Replace with a 3D prop makes a new item,
 * so the new id takes the old one's settings. An undo frees the new id, and SQLite hands it to the
 * next prop made, so the settings carried to it go once the items show it gone or on another drill.
 */
import { useUiSettingsStore, type UiSettings } from "@/stores/UiSettingsStore";

export type PropDisplaySettings = Pick<
    UiSettings,
    "hiddenPropIds" | "propNameOverrides"
>;

/**
 * Each new prop takes the old one's settings. The old one's stay, for an undo that brings it back.
 */
export function carryPropDisplaySettings(
    settings: PropDisplaySettings,
    pairs: readonly { from: number; to: number }[],
): PropDisplaySettings {
    const hiddenPropIds = { ...settings.hiddenPropIds };
    const propNameOverrides = { ...settings.propNameOverrides };
    for (const { from, to } of pairs) {
        if (from in settings.hiddenPropIds)
            hiddenPropIds[to] = settings.hiddenPropIds[from]!;
        if (from in settings.propNameOverrides)
            propNameOverrides[to] = settings.propNameOverrides[from]!;
    }
    return { hiddenPropIds, propNameOverrides };
}

/** A replace's new prop: the item id its settings were carried to, on its drill */
interface Carried {
    to: number;
    marcherId: number;
    /** `carriedVersion()` once it was carried */
    version: number;
}

// For this show only: opening another show reloads the window
let carried: Carried[] = [];
let version = 0;

/** Counts carries, so items read before one can't undo it (`dropUndoneCarries`) */
export const carriedVersion = () => version;

/** After a replace: each new prop takes the settings of the prop it replaced */
export function carryReplacedPropSettings(
    pairs: readonly { from: number; to: number; marcherId: number }[],
) {
    if (pairs.length === 0) return;
    const { uiSettings, setUiSettings } = useUiSettingsStore.getState();
    setUiSettings({
        ...uiSettings,
        ...carryPropDisplaySettings(uiSettings, pairs),
    });
    version += 1;
    for (const { to, marcherId } of pairs)
        carried.push({ to, marcherId, version });
}

/**
 * With the items as read after `readAfter` (a `carriedVersion()`): a new prop that isn't there on
 * its drill any more, after an undo or a delete, loses the settings carried to it.
 */
export function dropUndoneCarries(
    items: readonly { id: number; marcher_id: number }[],
    readAfter: number,
) {
    if (carried.length === 0) return;
    const drillOf = new Map(items.map((item) => [item.id, item.marcher_id]));
    const gone = carried.filter(
        (c) => c.version <= readAfter && drillOf.get(c.to) !== c.marcherId,
    );
    if (gone.length === 0) return;
    carried = carried.filter((c) => !gone.includes(c));
    const { uiSettings, setUiSettings } = useUiSettingsStore.getState();
    const hiddenPropIds = { ...uiSettings.hiddenPropIds };
    const propNameOverrides = { ...uiSettings.propNameOverrides };
    for (const { to } of gone) {
        delete hiddenPropIds[to];
        delete propNameOverrides[to];
    }
    setUiSettings({ ...uiSettings, hiddenPropIds, propNameOverrides });
}
