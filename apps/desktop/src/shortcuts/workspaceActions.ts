import { create } from "zustand";
import tolgee from "@/global/singletons/Tolgee";
import { isPreviewMode } from "@/stores/PreviewModeStore";
import { getActionDefinition, type ActionId } from "./definitions";
import { isTempoModeOn, TEMPO_MODE_ACTIONS } from "@/tempo/tempoShortcuts";
import { directorModeActive } from "@/cameraLane/directorModeStore";
import { previewCanStep } from "@/cameraLane/previewUndo";

/**
 * What still works in Preview, which edits nothing: files, exports, page and beat navigation,
 * playback (but the loop: Preview always plays on), go-to, and the app's own windows and lists.
 * Everything else, the selection and undo included, is off.
 */
const PREVIEW_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>([
    "launchLoadFileDialogue",
    "launchSaveFileDialogue",
    "launchNewFileDialogue",
    "closeFile",
    "openExportDialog",
    "exportCoordinateSheets",
    "exportDrillCharts",
    "exportVideo",
    "exportToMobile",
    "nextPage",
    "lastPage",
    "previousPage",
    "firstPage",
    "nextBeat",
    "previousBeat",
    "playPause",
    "playPage",
    "playOn",
    "holdFasterPlayback",
    "holdSlowerPlayback",
    "nextPlaybackSpeed",
    "previousPlaybackSpeed",
    "resetPlaybackSpeed",
    "toggleMetronome",
    "timelineGoTo",
    "timelineZoomIn",
    "timelineZoomOut",
    "timelineFit",
    "openSettings",
    "checkForUpdates",
    "openView3d",
    "showShortcuts",
    "openCommandPalette",
    "togglePreview",
]);

/**
 * What acts on the selected marchers: their categories (moves, nudges, alignment, Clear this page
 * and holds, cues and facings, shapes, pathways) and a few others, less the toggles and views among
 * them
 */
const SELECTION_EDIT_CATEGORIES: ReadonlySet<string> = new Set([
    "batchEdit",
    "movement",
    "alignment",
    "shape",
    "path",
]);
const SELECTION_EDIT_ACTIONS: ReadonlySet<ActionId> = new Set<ActionId>([
    "editSelectedItem",
    "unlockSelectedItem",
    "lockSelectedItem",
    "resizeSelectedItem",
    "pasteFormation",
    "pasteAsPositions",
    "pasteFormationInPlace",
    "pasteMirrored",
    "timelineUnsetHere",
    "timelineUnsetHereAndFollowing",
    "timelineCreateSubsetAtPlayhead",
    "splitSelectedIntoNewMove",
]);
const NOT_SELECTION_EDITS: ReadonlySet<ActionId> = new Set<ActionId>([
    "lockX",
    "lockY",
    "toggleSnap",
    "shapeEnterBox",
    "shapeHideMarchers",
    "followPreview",
    "toggleMarcherOrder",
]);

/** Whether `id` acts on the selected marchers (`setSelectionLock`) */
export const editsSelection = (id: ActionId): boolean =>
    !NOT_SELECTION_EDITS.has(id) &&
    (SELECTION_EDIT_ACTIONS.has(id) ||
        SELECTION_EDIT_CATEGORIES.has(getActionDefinition(id)?.category ?? ""));

/** Why the selection can't be edited now, or undefined (`setSelectionLock`), for views to follow */
export const useSelectionLockStore = create<{ readonly reason?: string }>(
    () => ({}),
);

/** Why the selection can't be edited now (`setSelectionLock`), or undefined when it can */
export const selectionLockReason = (): string | undefined =>
    useSelectionLockStore.getState().reason;

/**
 * Says the selection can't be edited now, and why (`reason`), or that it can again (undefined):
 * a locked shape selected whole while a move is isolated, faded members included (owner,
 * 2026-12-11, ADR 0006 §3 "Isolates"). Every action that acts on the selected marchers is off
 * then, from a key, the palette, a menu or a button, and says why, so nothing edits marchers
 * outside the isolated move. Returns whether that changed, for the caller to tell the buttons.
 */
export function setSelectionLock(reason: string | undefined): boolean {
    if (reason === selectionLockReason()) return false;
    useSelectionLockStore.setState({ reason });
    return true;
}

/** Whether tempo mode turns `id` off: it leaves only navigation on (`TEMPO_MODE_ACTIONS`) */
const offInTempoMode = (id: ActionId): boolean =>
    isTempoModeOn() && !TEMPO_MODE_ACTIONS.has(id);

/**
 * Whether the workspace on screen turns `id` off, from a key, the palette or a button: Preview
 * edits nothing, so only `PREVIEW_ACTIONS` work there. A locked shape selected
 * (`setSelectionLock`) turns off what acts on the selection.
 */
export function isActionOffInWorkspace(id: ActionId): boolean {
    if (isPreviewMode()) {
        // Preview changes only the Cameras lane: its Undo and Redo take back camera cuts only
        const step = historyStep(id);
        if (step && directorModeActive()) return !previewCanStep(step);
        return !PREVIEW_ACTIONS.has(id);
    }
    if (offInTempoMode(id)) return true;
    return selectionLockReason() !== undefined && editsSelection(id);
}

/**
 * Why the workspace on screen turns `id` off (`isActionOffInWorkspace`), for every place that
 * shows it greyed out: Preview edits nothing, Edit music leaves only navigation on, and a locked
 * shape selected says why it can't be edited.
 */
export function workspaceOffReason(id: ActionId): string | undefined {
    if (!isActionOffInWorkspace(id)) return undefined;
    if (isPreviewMode() && historyStep(id) && directorModeActive())
        return tolgee.t("commandPalette.previewUndoCutsOnly");
    if (isPreviewMode()) return tolgee.t("commandPalette.offInPreview");
    if (offInTempoMode(id)) return tolgee.t("commandPalette.offInEditMusic");
    return selectionLockReason();
}

/** Which history stack an action steps, if it is Undo or Redo. */
const historyStep = (id: ActionId): "undo" | "redo" | null =>
    id === "performUndo" ? "undo" : id === "performRedo" ? "redo" : null;
