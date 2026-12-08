import { useLayoutEffect, useRef, useState } from "react";
import { ArrowDownIcon } from "@phosphor-icons/react";
import { T } from "@tolgee/react";
import type { FieldProperties } from "@openmarch/core";
import { fieldToElement, shownDirection, useFieldViewStore } from "./fieldView";

/** The room the checkpoint labels take past the front sideline, in field units (`fieldPlan.ts`) */
const LABEL_ROOM = 28;
/** The gap past the labels, and the least room kept from the pane's edges, in CSS pixels */
const GAP = 8;
const EDGE = 8;

/**
 * Where the audience is, while the field is turned (`fieldViewTurns.ts`): a chip off the field
 * past the front sideline's labels, its arrow pointing at the audience. It keeps inside the pane, so
 * with the front sideline scrolled away it waits at the pane's edge on the audience's side. The
 * audience's own view has no chip: the audience is where it always is, below.
 */
export function AudienceChip({
    fieldProperties,
}: {
    fieldProperties: FieldProperties;
}) {
    const view = useFieldViewStore();
    const chip = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    const shown = view.turn !== 0 && view.width > 0;
    useLayoutEffect(() => {
        const el = chip.current;
        if (!el) return;
        const measure = () =>
            setSize({ width: el.offsetWidth, height: el.offsetHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [shown]);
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

    return (
        <div
            ref={chip}
            className="border-stroke bg-modal shadow-modal text-body text-text backdrop-blur-32 pointer-events-none absolute z-10 flex items-center gap-6 rounded-full border px-10 py-4 whitespace-nowrap"
            style={{
                left: x - size.width / 2,
                top: y - size.height / 2,
                visibility: size.width ? "visible" : "hidden",
            }}
            data-testid="fieldAudienceChip"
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
