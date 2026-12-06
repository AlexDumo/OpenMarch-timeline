import { create } from "zustand";
import type { FieldSize, FieldView } from "@/field/editor/view";
import type { FieldPoint, FieldPointer } from "@/field/editor/fieldEditor";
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
};

/** A field point's position in the element, in CSS pixels. */
export function fieldToElement(
    view: FieldView,
    x: number,
    y: number,
): { x: number; y: number } {
    return { x: view.panX + x * view.zoom, y: view.panY + y * view.zoom };
}

/** The field point at a position in the element, in CSS pixels: the inverse of {@link fieldToElement}. */
export function elementToField(
    view: FieldView,
    x: number,
    y: number,
): { x: number; y: number } {
    return { x: (x - view.panX) / view.zoom, y: (y - view.panY) / view.zoom };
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
> &
    Partial<Pick<PointerEvent, "type" | "buttons" | "getCoalescedEvents">>;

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
    const view = useFieldViewStore.getState();
    const screen = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
    };
    const samples = heldSamples(event, (e) =>
        elementToField(view, e.clientX - rect.left, e.clientY - rect.top),
    );
    return {
        field: elementToField(view, screen.x, screen.y),
        ...(samples ? { samples } : {}),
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
 * A held pointer's move, as every position the browser merged into it (#1430): it sends one
 * `pointermove` a frame, and a fast stroke between two frames is otherwise lost. Oldest first, the
 * move's own position last. Undefined when there's only the one (no button held, not a move, or
 * a browser without `getCoalescedEvents`, which isn't Baseline).
 */
function heldSamples(
    event: FieldPointerEvent,
    at: (e: Pick<PointerEvent, "clientX" | "clientY">) => FieldPoint,
): FieldPoint[] | undefined {
    if (event.type !== "pointermove" || !event.buttons) return undefined;
    const merged = event.getCoalescedEvents?.call(event);
    return merged && merged.length > 1 ? merged.map(at) : undefined;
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

export const useFieldViewStore = create<FieldViewState>(() => ({
    width: 0,
    height: 0,
    zoom: 1,
    panX: 0,
    panY: 0,
    baseZoom: 1,
    panning: false,
    field: { width: 0, height: 0 },
}));
