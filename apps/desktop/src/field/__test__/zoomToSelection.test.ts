import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FieldRect } from "@/field/editor/selectionArea";
import { MAX_FRAME_ZOOM, zoomToSelection } from "../zoomToSelection";

const state = {
    bounds: null as FieldRect | null,
    editor: true,
    editMode: false,
};
const glideTo = vi.fn();
const glideToFit = vi.fn();

vi.mock("@/field/editor/activeFieldEditor", () => ({
    activeFieldEditor: () =>
        state.editor ? { selectionBounds: () => state.bounds } : null,
}));
vi.mock("@/field/editMode/fieldEditModeStore", () => ({
    fieldEditMode: { isActive: () => state.editMode },
}));
vi.mock("../three/fieldNavigation", () => ({
    glideTo: (...args: unknown[]) => glideTo(...args),
    glideToFit: () => glideToFit(),
}));
vi.mock("../three/fieldView", () => ({
    useFieldViewStore: {
        getState: () => ({
            width: 1000,
            height: 600,
            zoom: 1,
            panX: 0,
            panY: 0,
            baseZoom: 0.5,
        }),
    },
}));

beforeEach(() => {
    state.bounds = null;
    state.editor = true;
    state.editMode = false;
});
afterEach(() => {
    glideTo.mockReset();
    glideToFit.mockReset();
});

describe("zoomToSelection (#443)", () => {
    it("glides to frame the selection, centered", () => {
        state.bounds = { left: 100, top: 100, right: 300, bottom: 200 };
        zoomToSelection();
        expect(glideToFit).not.toHaveBeenCalled();
        const to = glideTo.mock.calls[0]![0];
        expect(to.panX + 200 * to.zoom).toBeCloseTo(500);
        expect(to.panY + 150 * to.zoom).toBeCloseTo(300);
    });

    it("zooms in no further than its cap past the base zoom, for one marcher", () => {
        state.bounds = { left: 50, top: 50, right: 50, bottom: 50 };
        zoomToSelection();
        expect(glideTo.mock.calls[0]![0].zoom).toBe(0.5 * MAX_FRAME_ZOOM);
    });

    it("glides to the fit with nothing selected", () => {
        zoomToSelection();
        expect(glideToFit).toHaveBeenCalledOnce();
        expect(glideTo).not.toHaveBeenCalled();
    });

    it("leaves the view alone in the Edit field mode", () => {
        state.editMode = true;
        state.bounds = { left: 0, top: 0, right: 10, bottom: 10 };
        zoomToSelection();
        expect(glideTo).not.toHaveBeenCalled();
        expect(glideToFit).not.toHaveBeenCalled();
    });
});
