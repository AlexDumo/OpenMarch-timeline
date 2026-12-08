import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { ArrowDownIcon } from "@phosphor-icons/react";
import { T } from "@tolgee/react";
import type { FieldProperties } from "@openmarch/core";
import {
    fieldLayersIn,
    slideClear,
    subscribeFieldLayers,
    useFieldLayerRef,
    type FieldLayerKind,
    type Rect,
} from "@/components/canvas/fieldLayers";
import { fieldToElement, shownDirection, useFieldViewStore } from "./fieldView";

/** The room the checkpoint labels take past the front sideline, in field units (`fieldPlan.ts`) */
const LABEL_ROOM = 28;
/** The gap past the labels, and the least room kept from the pane's edges, in CSS pixels */
const GAP = 8;
const EDGE = 8;
/** Every other layer over the field: the chip only says something, so it gives way to them all */
const AVOIDS: readonly FieldLayerKind[] = [
    "task",
    "mover",
    "info",
    "control",
    "cover",
    "pill",
];

/** The other layers over the field (`fieldLayers.ts`), in the chip's parent's pixels, kept current */
function useOtherLayers(chip: HTMLDivElement | null): Rect[] {
    const [layers, setLayers] = useState<Rect[]>([]);
    const measure = useCallback(() => {
        const parent = chip?.parentElement;
        const next = chip && parent ? fieldLayersIn(parent, AVOIDS, chip) : [];
        setLayers((last) =>
            JSON.stringify(last) === JSON.stringify(next) ? last : next,
        );
    }, [chip]);
    // After each move of the view too: a bar that follows its path moves with it
    useLayoutEffect(measure);
    useEffect(() => {
        const off = subscribeFieldLayers(measure);
        window.addEventListener("resize", measure);
        return () => {
            off();
            window.removeEventListener("resize", measure);
        };
    }, [measure]);
    return layers;
}

/**
 * Where the audience is, while the field is turned (`fieldViewTurns.ts`): a chip off the field
 * past the front sideline's labels, its arrow pointing at the audience. It keeps inside the pane, so
 * with the front sideline scrolled away it waits at the pane's edge on the audience's side. It
 * gives way to every other layer over the field (the editing bars, the display bar, the zoom box),
 * sliding along the sideline; with nowhere clear it hides. The audience's own view has no chip: the
 * audience is where it always is, below.
 */
export function AudienceChip({
    fieldProperties,
}: {
    fieldProperties: FieldProperties;
}) {
    const view = useFieldViewStore();
    const [chip, setChip] = useState<HTMLDivElement | null>(null);
    const noteLayer = useFieldLayerRef<HTMLDivElement>({ watchSize: false });
    const ref = useCallback(
        (el: HTMLDivElement | null) => {
            setChip(el);
            noteLayer(el);
        },
        [noteLayer],
    );
    const [size, setSize] = useState({ width: 0, height: 0 });
    const shown = view.turn !== 0 && view.width > 0;
    const layers = useOtherLayers(chip);
    useLayoutEffect(() => {
        const el = chip;
        if (!el) return;
        const measure = () =>
            setSize({ width: el.offsetWidth, height: el.offsetHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [chip]);
    if (!shown) return null;

    const { centerFrontPoint, bottomLabelsVisible } = fieldProperties;
    const front = fieldToElement(
        view,
        centerFrontPoint.xPixels,
        centerFrontPoint.yPixels,
    );
    // Toward the audience on screen: the field's front
    const out = shownDirection(view, 0, 1);
    const reach =
        (Math.abs(out.x) * size.width + Math.abs(out.y) * size.height) / 2;
    const away =
        (bottomLabelsVisible ? LABEL_ROOM * view.zoom : 0) + GAP + reach;
    const keepIn = (at: number, half: number, room: number) =>
        Math.min(Math.max(at, EDGE + half), room - EDGE - half);
    const x = keepIn(front.x + out.x * away, size.width / 2, view.width);
    const y = keepIn(front.y + out.y * away, size.height / 2, view.height);
    const turn = (Math.atan2(out.y, out.x) * 180) / Math.PI - 90;
    // Along the front sideline, either way, off whatever else is there
    const spot = slideClear(
        {
            left: x - size.width / 2,
            top: y - size.height / 2,
            width: size.width,
            height: size.height,
        },
        { x: -out.y, y: out.x },
        layers,
        {
            left: EDGE,
            top: EDGE,
            width: view.width - 2 * EDGE,
            height: view.height - 2 * EDGE,
        },
    );

    return (
        <div
            ref={ref}
            className="border-stroke bg-modal shadow-modal text-body text-text backdrop-blur-32 pointer-events-none absolute z-10 flex items-center gap-6 rounded-full border px-10 py-4 whitespace-nowrap"
            style={{
                left: spot?.left ?? x - size.width / 2,
                top: spot?.top ?? y - size.height / 2,
                visibility: size.width && spot ? "visible" : "hidden",
            }}
            data-testid="fieldAudienceChip"
            data-field-layer="info"
        >
            <ArrowDownIcon
                size={14}
                weight="bold"
                style={{ transform: `rotate(${turn}deg)` }}
            />
            <T keyName="field.audienceMark" />
        </div>
    );
}
