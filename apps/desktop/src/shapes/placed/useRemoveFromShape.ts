import { useQueryClient } from "@tanstack/react-query";
import tolgee from "@/global/singletons/Tolgee";
import { activeFieldEditor } from "@/field/editor/activeFieldEditor";
import { queueHistoryStep } from "@/shortcuts/handlers/historyQueue";
import { useActionHandler } from "@/shortcuts/useActionHandler";
import {
    displayedBeat,
    isolatedTimeline,
    useTimelineSelectionStore,
} from "@/stores/TimelineSelectionStore";
import {
    planCanvasEdit,
    timelinePositionsSettled,
} from "@/timeline/timelineCoordinateWrites";
import { currentShapeField, shapeContextFor } from "../field/shapeFieldContext";
import { toolEnvFor } from "../tool/toolEnv";
import { useShapeToolStore } from "../tool/shapeToolStore";
import { useBoxSelectionStore } from "./boxSelectionStore";
import { shapeInIsolatedMove, type IsolatedMove } from "./isolatedShape";
import type { PlacedBox } from "./placedBox";
import { placedBoxesAt, placedBoxesRead } from "./placedBoxStore";
import { writeRemoveFromShape } from "./removeFromShape";
import { shapeEditPlan } from "./shapeEditPlan";
import { isolatedShapeReason } from "./shapeLock";
import { recipeCount } from "./recipeCount";

/** The shapes drawn now whose open spots hold any of `ids`, each with those marchers */
export function openSpotsOf(
    ids: readonly number[],
    boxes: readonly PlacedBox[] = placedBoxesAt(
        displayedBeat(useTimelineSelectionStore.getState()),
    ),
): { box: PlacedBox; marcherIds: number[] }[] {
    if (ids.length === 0) return [];
    const wanted = new Set(ids);
    return boxes.flatMap((box) => {
        const marcherIds = box.open
            .map((o) => o.marcherId)
            .filter((id) => wanted.has(id));
        return marcherIds.length > 0 ? [{ box, marcherIds }] : [];
    });
}

const selectedNow = (): readonly number[] =>
    activeFieldEditor()?.selected() ?? [];

/** Why Remove from shape can't run on `found` now, or `null` when it can */
export type RemoveFromShapeRefusal = "needsOpenSpot" | "oneShape" | "isolated";

/**
 * Whether Remove from shape can take `found` (from `openSpotsOf`) out, and if not, why. While a
 * move is isolated, only a shape the isolated move holds can lose a member (ADR 0006 §4,
 * "Isolates"; ADR 0012 §8): isolation promises edits stay in one move.
 */
export function removeFromShapeRefusal(
    found: readonly { box: PlacedBox }[],
    isolated: IsolatedMove | null,
): RemoveFromShapeRefusal | null {
    if (found.length === 0) return "needsOpenSpot";
    if (found.length > 1) return "oneShape";
    if (isolated && !shapeInIsolatedMove(found[0]!.box, isolated))
        return "isolated";
    return null;
}

const refusalNow = (): RemoveFromShapeRefusal | null =>
    removeFromShapeRefusal(
        openSpotsOf(selectedNow()),
        isolatedTimeline(useTimelineSelectionStore.getState()),
    );

/**
 * **Remove from shape** (`shapeRemoveFromShape`, ADR 0006 §9.1): the selected marchers whose spots
 * in one shape drawn at the playhead are open, taken out of it (`writeRemoveFromShape`), as one
 * undo step. The field's menu offers it on an open spot's ring and on such a marcher; the palette
 * has it too. Greyed out, with the reason, while no selected marcher has an open spot, they are in
 * two shapes, or a move is isolated and the shape has marchers in other moves
 * (`removeFromShapeRefusal`). Off while the Shape tool is open.
 */
export function useRemoveFromShapeAction(): void {
    const queryClient = useQueryClient();
    const toolOpen = useShapeToolStore((s) => s.tool !== null);
    const enabled = useBoxSelectionStore((s) => s.enabled);
    const ready = enabled && !toolOpen;
    useActionHandler(
        "shapeRemoveFromShape",
        () => {
            if (refusalNow() !== null) return;
            const found = openSpotsOf(selectedNow());
            const { box, marcherIds } = found[0]!;
            const field = currentShapeField();
            if (!field) return;
            const plan = shapeEditPlan(
                recipeCount(box.recipe),
                planCanvasEdit(),
            );
            void queueHistoryStep(async () => {
                await timelinePositionsSettled();
                await placedBoxesRead();
                await writeRemoveFromShape({
                    box,
                    marcherIds,
                    env: toolEnvFor(field),
                    ctx: shapeContextFor(field),
                    queryClient,
                    plan,
                });
            }, undefined);
        },
        {
            enabled: () => ready && refusalNow() === null,
            ignoreRepeat: true,
            disabledReason: () => {
                if (!ready) return undefined;
                switch (refusalNow()) {
                    case "oneShape":
                        return tolgee.t(
                            "shapes.placed.removeFromShape.oneShape",
                            "Select open spots in one shape at a time",
                        );
                    case "isolated":
                        // The words every locked shape says (`shapeLock`)
                        return isolatedShapeReason();
                    case "needsOpenSpot":
                        return tolgee.t(
                            "shapes.placed.removeFromShape.needsOpenSpot",
                            "Select a marcher whose spot in a shape is open",
                        );
                    default:
                        return undefined;
                }
            },
        },
    );
}
