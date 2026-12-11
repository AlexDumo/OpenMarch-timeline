import type {
    ActionArgs,
    ActionId,
    NudgeDirection,
    NudgeStep,
} from "./definitions";

const NUDGE_DIRECTIONS: Record<string, NudgeDirection> = {
    Up: "up",
    Down: "down",
    Left: "left",
    Right: "right",
};

const NUDGE_VARIANTS: Record<string, { step: NudgeStep; snap: boolean }> = {
    "": { step: "grid", snap: true },
    Free: { step: "grid", snap: false },
    Fine: { step: "quarter", snap: false },
    Coarse: { step: "four", snap: true },
    CoarseFree: { step: "four", snap: false },
    Tenth: { step: "tenth", snap: false },
};

const EXPORT_TABS: Partial<Record<ActionId, string>> = {
    openExportDialog: "mobile",
    exportCoordinateSheets: "coordinate-sheets",
    exportDrillCharts: "drill-charts",
    exportVideo: "video",
    exportToMobile: "mobile",
};

/**
 * Returns default args for actions that define them without importing the full
 * action definitions catalog into the initial launch bundle.
 */
export function getDefaultActionArgs(id: ActionId): ActionArgs | undefined {
    const tab = EXPORT_TABS[id];
    if (tab !== undefined) return { tab };

    if (id.startsWith("timelineTapBeats")) {
        const count = Number(id.slice("timelineTapBeats".length));
        if (count >= 1 && count <= 9) return { count };
    }

    if (id.startsWith("moveSelectedMarchers")) {
        const rest = id.slice("moveSelectedMarchers".length);
        for (const [dirName, direction] of Object.entries(NUDGE_DIRECTIONS)) {
            if (rest.startsWith(dirName)) {
                const variant = NUDGE_VARIANTS[rest.slice(dirName.length)];
                if (variant) {
                    return {
                        direction,
                        step: variant.step,
                        snap: variant.snap,
                    };
                }
            }
        }
    }

    return undefined;
}
