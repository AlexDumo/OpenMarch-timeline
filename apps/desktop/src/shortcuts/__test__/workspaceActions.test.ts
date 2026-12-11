// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    actionDisabledReason,
    isActionEnabled,
    registerActionHandler,
    runAction,
} from "../registry";
import { isActionOffInWorkspace, setSelectionLock } from "../workspaceActions";
import { usePreviewModeStore } from "@/stores/PreviewModeStore";
import {
    ACTION_IDS,
    getActionDefinition,
    type ActionCategory,
    type ActionId,
} from "../definitions";

const handle = (id: ActionId) => {
    const run = vi.fn();
    const off = registerActionHandler(id, { run, isEnabled: () => true });
    return { run, off };
};

describe("Preview, which edits nothing", () => {
    afterEach(() => usePreviewModeStore.setState({ isPreview: false }));

    it("says why an edit is greyed out there, over its handler's own reason", () => {
        const off = registerActionHandler("swapMarchers", {
            run: vi.fn(),
            isEnabled: () => false,
            disabledReason: () => "Select 2 marchers to swap them",
        });
        usePreviewModeStore.setState({ isPreview: true });
        expect(actionDisabledReason("swapMarchers")).toBe(
            "Not in Preview — exit Preview to edit",
        );
        usePreviewModeStore.setState({ isPreview: false });
        expect(actionDisabledReason("swapMarchers")).toBe(
            "Select 2 marchers to swap them",
        );
        off();
    });

    it("turns off edits, undo and selecting, and keeps playback, navigation and files", () => {
        const ids: ActionId[] = [
            "moveSelectedMarchersUp",
            "performUndo",
            "selectAllMarchers",
            "toggleLoop",
            "playPause",
            "nextPage",
            "nextPlaybackSpeed",
            "launchSaveFileDialogue",
            "togglePreview",
        ];
        const handlers = ids.map(handle);
        usePreviewModeStore.setState({ isPreview: true });
        const enabled = Object.fromEntries(
            ids.map((id) => [id, isActionEnabled(id)]),
        );
        expect(enabled).toEqual({
            moveSelectedMarchersUp: false,
            performUndo: false,
            selectAllMarchers: false,
            toggleLoop: false,
            playPause: true,
            nextPage: true,
            nextPlaybackSpeed: true,
            launchSaveFileDialogue: true,
            togglePreview: true,
        });
        expect(runAction("performUndo")).toBe(false);

        usePreviewModeStore.setState({ isPreview: false });
        for (const id of ids) expect(isActionEnabled(id), id).toBe(true);
        handlers.forEach((h) => h.off());
    });

    it("turns off every moving, aligning and shape action", () => {
        usePreviewModeStore.setState({ isPreview: true });
        const offCategories = new Set<ActionCategory>([
            "movement",
            "alignment",
            "batchEdit",
            "cursor",
            "shape",
        ]);
        for (const id of ACTION_IDS)
            if (offCategories.has(getActionDefinition(id).category))
                expect(isActionOffInWorkspace(id), id).toBe(true);
    });
});

describe("a locked shape selected while a move is isolated (owner, 2026-12-11)", () => {
    const REASON =
        "This shape has marchers in other moves. Edit it outside isolation.";
    afterEach(() => setSelectionLock(undefined));

    it("turns off every action that acts on the selected marchers, saying why", () => {
        // Nudges, Align, Clear this page, Hold, Swap, Ungroup, Group, pathways, paste, moves
        const off: ActionId[] = [
            "moveSelectedMarchersUp",
            "alignVertically",
            "flipHorizontal",
            "setSelectedMarchersToPreviousPage",
            "timelineHoldFromPrevious",
            "timelineHoldOverWindow",
            "swapMarchers",
            "shapeUngroup",
            "shapeGroup",
            "shapeBlock",
            "followTrail",
            "pasteFormation",
            "timelineUnsetHere",
            "splitSelectedIntoNewMove",
            "facingFront",
        ];
        // Undo, selecting, going in, copying, navigation, playback, views and isolation's own
        const on: ActionId[] = [
            "performUndo",
            "selectAllMarchers",
            "shapeEnterBox",
            "copyFormation",
            "nextPage",
            "playPause",
            "toggleSnap",
            "toggleMarcherOrder",
            "timelineGoTo",
            "timelineSplitMoveAtPlayhead",
        ];
        const handlers = [...off, ...on].map(handle);
        expect(setSelectionLock(REASON)).toBe(true);
        expect(setSelectionLock(REASON)).toBe(false);
        for (const id of off) {
            expect(isActionEnabled(id), id).toBe(false);
            expect(actionDisabledReason(id), id).toBe(REASON);
            expect(runAction(id), id).toBe(false);
        }
        for (const id of on) expect(isActionEnabled(id), id).toBe(true);
        expect(handlers[0].run).not.toHaveBeenCalled();

        expect(setSelectionLock(undefined)).toBe(true);
        for (const id of off) expect(isActionEnabled(id), id).toBe(true);
        handlers.forEach((h) => h.off());
    });

    it("leaves Preview's reason first", () => {
        const handler = handle("alignVertically");
        setSelectionLock(REASON);
        usePreviewModeStore.setState({ isPreview: true });
        expect(actionDisabledReason("alignVertically")).toBe(
            "Not in Preview — exit Preview to edit",
        );
        usePreviewModeStore.setState({ isPreview: false });
        expect(actionDisabledReason("alignVertically")).toBe(REASON);
        handler.off();
    });
});
