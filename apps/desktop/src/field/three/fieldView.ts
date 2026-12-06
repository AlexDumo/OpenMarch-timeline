import { create } from "zustand";
import type { OrthographicCamera } from "three";
import type { FieldSize, FieldView } from "@/field/editor/view";
import type { FieldPointer } from "@/field/editor/fieldEditor";
import { pointerKindOf } from "@/field/editor/pointerThresholds";

export type { FieldView } from "@/field/editor/view";

/**
 * The new field's view store: the one shared view (ADR 0005 D-2.4). The WebGL
 * camera, the field test API and the SVG overlay all read it, so they can't
 * drift apart. Navigation (`fieldNavigation.ts`) writes it, following the
 * rules in `src/field/editor/view.ts`.
 */
export type FieldViewState = FieldView & {
    /**
     * The zoom shown as 100% in the zoom controls: the zoom the field was last
     * centered at. Kept, so resizing the panes doesn't change the percentage.
     */
    baseZoom: number;
    /** A right- or middle-drag pan is in progress. */
    panning: boolean;
    /** The size of the field shown, in field units, for the pan limit. */
    field: FieldSize;
    /**
     * Seen from the performers' side (`fieldViewFrom.ts`): the field is drawn turned half a turn
     * about the middle of the area shown (`field`), the front sideline at the top.
     */
    turned: boolean;
};

/**
 * A view that may be turned: the store's. Pan and zoom place the turned field, so the pan
 * limits, fitting and zooming at a point work the same either way; only the field point a
 * spot on screen shows changes ({@link turnedPoint}).
 */
export type MaybeTurnedView = FieldView & {
    turned?: boolean;
    field?: FieldSize;
};

/**
 * The center the field turns about when seen from the performers' side, in field units: the
 * middle of the area shown, so the turned area covers the same rectangle.
 */
export function turnCenter(field: FieldSize): { x: number; y: number } {
    return { x: field.width / 2, y: (field.top ?? 0) + field.height / 2 };
}

/**
 * Where a field point is drawn in the turned view, in field units, or the field point drawn at a
 * turned spot: a half turn about {@link turnCenter}, its own inverse. Unturned, the point itself.
 */
export function turnedPoint(
    view: MaybeTurnedView,
    x: number,
    y: number,
): { x: number; y: number } {
    if (!view.turned || !view.field) return { x, y };
    const c = turnCenter(view.field);
    return { x: 2 * c.x - x, y: 2 * c.y - y };
}

/**
 * A direction on the field as drawn: reversed in the turned view. For directions given on
 * screen, such as an arrow key's, too.
 */
export function turnedDirection(
    view: MaybeTurnedView,
    x: number,
    y: number,
): { x: number; y: number } {
    return view.turned && view.field ? { x: -x, y: -y } : { x, y };
}

/** A field point's position in the element, in CSS pixels. */
export function fieldToElement(
    view: MaybeTurnedView,
    x: number,
    y: number,
): { x: number; y: number } {
    const p = turnedPoint(view, x, y);
    return { x: view.panX + p.x * view.zoom, y: view.panY + p.y * view.zoom };
}

/** The field point at a position in the element, in CSS pixels: the inverse of {@link fieldToElement}. */
export function elementToField(
    view: MaybeTurnedView,
    x: number,
    y: number,
): { x: number; y: number } {
    return turnedPoint(
        view,
        (x - view.panX) / view.zoom,
        (y - view.panY) / view.zoom,
    );
}

/**
 * The SVG transform that draws field units in the element: for overlays that draw in field
 * units under one transform, turned with the view.
 */
export function fieldSvgTransform(view: MaybeTurnedView): string {
    const base = `translate(${view.panX} ${view.panY}) scale(${view.zoom})`;
    if (!view.turned || !view.field) return base;
    const c = turnCenter(view.field);
    return `${base} rotate(180 ${c.x} ${c.y})`;
}

/** The parts of a pointer event the editor hears about. */
export type FieldPointerEvent = Pick<
    PointerEvent,
    | "clientX"
    | "clientY"
    | "button"
    | "pointerType"
    | "shiftKey"
    | "altKey"
    | "ctrlKey"
    | "metaKey"
>;

/**
 * A pointer event as the field editor hears it (ADR 0005 D-2): where it is on
 * `element` (the element the field draws into) and on the field, in the
 * current view, with its button, kind and modifiers.
 */
export function fieldPointerAt(
    element: Element,
    event: FieldPointerEvent,
): FieldPointer {
    const rect = element.getBoundingClientRect();
    const screen = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
    };
    return {
        field: elementToField(useFieldViewStore.getState(), screen.x, screen.y),
        screen,
        button: event.button,
        kind: pointerKindOf(event.pointerType),
        shift: event.shiftKey,
        alt: event.altKey,
        ctrl: event.ctrlKey,
        meta: event.metaKey,
    };
}

/**
 * The orthographic camera bounds, in field units, that draw `view`. `top` is
 * less than `bottom` because field y grows downward on screen.
 */
export function cameraBounds(view: FieldView) {
    const { width, height, zoom, panX, panY } = view;
    return {
        left: -panX / zoom,
        right: (width - panX) / zoom,
        top: -panY / zoom,
        bottom: (height - panY) / zoom,
    };
}

/**
 * Points an orthographic camera at `view`. Turned, it sits over {@link turnCenter} and is
 * turned half a turn about its view axis, with its bounds taken from there.
 */
export function aimFieldCamera(
    camera: Pick<
        OrthographicCamera,
        "left" | "right" | "top" | "bottom" | "position" | "rotation"
    > & { updateProjectionMatrix(): void; updateMatrixWorld(): void },
    view: MaybeTurnedView,
): void {
    const bounds = cameraBounds(view);
    if (view.turned && view.field) {
        const c = turnCenter(view.field);
        camera.left = bounds.left - c.x;
        camera.right = bounds.right - c.x;
        camera.top = bounds.top - c.y;
        camera.bottom = bounds.bottom - c.y;
        camera.position.x = c.x;
        camera.position.y = c.y;
        camera.rotation.z = Math.PI;
    } else {
        Object.assign(camera, bounds);
        camera.position.x = 0;
        camera.position.y = 0;
        camera.rotation.z = 0;
    }
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
}

export const useFieldViewStore = create<FieldViewState>(() => ({
    width: 0,
    height: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    baseZoom: 1,
    panning: false,
    field: { width: 0, height: 0 },
    turned: false,
}));
