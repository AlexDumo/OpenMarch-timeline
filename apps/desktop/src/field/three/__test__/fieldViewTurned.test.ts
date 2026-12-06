import { beforeEach, describe, expect, it } from "vitest";
import { OrthographicCamera, Vector3 } from "three";
import {
    aimFieldCamera,
    elementToField,
    fieldSvgTransform,
    fieldToElement,
    turnedPoint,
    useFieldViewStore,
} from "../fieldView";
import { setViewTurned } from "../fieldNavigation";
import { nudgeOnScreen } from "@/shortcuts/nudge";

/** The field seen from the performers' side: the editor's view turned half a turn */

const FIELD = { width: 400, height: 200 };
const VIEW = { width: 1000, height: 600, zoom: 2, panX: 100, panY: 50 };
const TURNED = { ...VIEW, turned: true, field: FIELD };

describe("turned view", () => {
    it("draws the front sideline at the top and side 1 on the right", () => {
        // Field (0, 200) is the front-left corner: drawn at the top right
        expect(fieldToElement(TURNED, 0, 200)).toEqual({
            x: 100 + 400 * 2,
            y: 50,
        });
        // Unturned, the same corner is bottom left
        expect(fieldToElement(VIEW, 0, 200)).toEqual({ x: 100, y: 50 + 400 });
    });

    it("reads a press back to the field point drawn there", () => {
        for (const [x, y] of [
            [0, 0],
            [37.5, 120],
            [400, 200],
        ] as const) {
            const at = fieldToElement(TURNED, x, y);
            const back = elementToField(TURNED, at.x, at.y);
            expect(back.x).toBeCloseTo(x);
            expect(back.y).toBeCloseTo(y);
        }
    });

    it("turns about the middle of the area shown, strips included", () => {
        // A strip 40 deep behind the back sideline: the area runs from y = -40 to 200
        const view = { ...TURNED, field: { ...FIELD, height: 240, top: -40 } };
        expect(turnedPoint(view, 0, -40)).toEqual({ x: 400, y: 200 });
        expect(turnedPoint(view, 200, 80)).toEqual({ x: 200, y: 80 });
    });

    it("turns the field-unit SVG overlays the same way", () => {
        expect(fieldSvgTransform(VIEW)).toBe("translate(100 50) scale(2)");
        expect(fieldSvgTransform(TURNED)).toBe(
            "translate(100 50) scale(2) rotate(180 200 100)",
        );
    });

    it("aims the camera so each field point lands where fieldToElement puts it", () => {
        const camera = new OrthographicCamera();
        camera.position.set(0, 0, 10);
        aimFieldCamera(camera, TURNED);
        for (const [x, y] of [
            [0, 0],
            [400, 200],
            [100, 30],
        ] as const) {
            const ndc = new Vector3(x, y, 0).project(camera);
            const px = ((ndc.x + 1) / 2) * VIEW.width;
            // NDC y runs up; the camera's top bound is the element's top edge
            const py = ((1 - ndc.y) / 2) * VIEW.height;
            const expected = fieldToElement(TURNED, x, y);
            expect(px).toBeCloseTo(expected.x);
            expect(py).toBeCloseTo(expected.y);
        }
        // And back, unturned
        aimFieldCamera(camera, VIEW);
        expect(camera.rotation.z).toBe(0);
        const ndc = new Vector3(0, 200, 0).project(camera);
        expect(((ndc.x + 1) / 2) * VIEW.width).toBeCloseTo(100);
        expect(((1 - ndc.y) / 2) * VIEW.height).toBeCloseTo(450);
    });
});

describe("setViewTurned", () => {
    beforeEach(() => {
        useFieldViewStore.setState({
            ...VIEW,
            baseZoom: 2,
            field: FIELD,
            turned: false,
        });
    });

    it("keeps the zoom and the field point in the middle of the pane", () => {
        const before = useFieldViewStore.getState();
        const middle = elementToField(before, 500, 300);
        setViewTurned(true);
        const after = useFieldViewStore.getState();
        expect(after.turned).toBe(true);
        expect(after.zoom).toBe(2);
        const now = elementToField(after, 500, 300);
        expect(now.x).toBeCloseTo(middle.x);
        expect(now.y).toBeCloseTo(middle.y);
    });

    it("turns back to where it was", () => {
        setViewTurned(true);
        setViewTurned(false);
        const { panX, panY, turned } = useFieldViewStore.getState();
        expect(turned).toBe(false);
        expect(panX).toBeCloseTo(VIEW.panX);
        expect(panY).toBeCloseTo(VIEW.panY);
    });
});

describe("nudgeOnScreen", () => {
    const up = { direction: "up", step: "grid", snap: true } as const;

    it("moves the way the arrow points on screen", () => {
        useFieldViewStore.setState({ turned: false });
        expect(nudgeOnScreen(up).direction).toBe("up");
        useFieldViewStore.setState({ turned: true });
        expect(nudgeOnScreen(up).direction).toBe("down");
        expect(nudgeOnScreen({ ...up, direction: "left" }).direction).toBe(
            "right",
        );
    });
});
