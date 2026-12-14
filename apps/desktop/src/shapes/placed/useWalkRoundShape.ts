import { useQueryClient } from "@tanstack/react-query";
import tolgee from "@/global/singletons/Tolgee";
import { db } from "@/global/database/db";
import { walkShapeRound, walkStartOf } from "@/db-functions/timelineShapeWalk";
import { historyKeys } from "@/hooks/queries/useHistory";
import { useIsPlaying } from "@/context/IsPlayingContext";
import { queueHistoryStep } from "@/shortcuts/handlers/historyQueue";
import { useActionHandler } from "@/shortcuts/useActionHandler";
import { useTimelineSelectionStore } from "@/stores/TimelineSelectionStore";
import {
    planCanvasEdit,
    timelinePositionsSettled,
    type CanvasEditPlan,
} from "@/timeline/timelineCoordinateWrites";
import { toastTimelineError } from "@/timeline/timelineErrorMessages";
import { loopSpots } from "../geometry/loopWalk";
import { useShapeToolStore } from "../tool/shapeToolStore";
import { useBoxSelectionStore } from "./boxSelectionStore";
import { invalidatePlacedBoxes, usePlacedBoxStore } from "./placedBoxStore";
import type { PlacedBox, PlacedRecipe } from "./placedBox";

/**
 * **Walk round shape** (`shapeWalkRound`, bean council P5, #1208), the palette's way to try a
 * walk round a shape until the slide gesture (P7) replaces it: every member of the selected placed
 * shape goes once round its outline (one lap) over the edit window ending at the playhead (the page
 * in Basic, the window in Expert) and lands back on its own spot, along the outline's corners and
 * arcs, as one undo step (`walkShapeRound`). Only for shapes whose outline is a loop: a circle, a
 * box in Outline, a closed line, arc or curve. Greyed out, with the reason, while playing, while the
 * Shape tool is open, inside isolation, with no shape selected, for a shape with no loop, on page 1
 * (no move to walk in), and on a page where the shape changes (a walk goes round the shape as it
 * stands).
 */

/** Why the action can't run, or null when it can */
export type WalkRoundBlock =
    | "playing"
    | "toolOpen"
    | "isolated"
    | "noShape"
    | "noLoop"
    | "pageOne"
    | "changesHere";

/** Spots once round the selected box's outline, or null when it has none */
export function lapOf(box: Pick<PlacedBox, "kind" | "params" | "spots">) {
    const loop = box.kind.loop?.(box.params, box.spots);
    return loop ? loopSpots(loop) : null;
}

/**
 * Why `box` can't be walked round over `plan` now, or null when it can. `recipes` are the show's
 * marks, to tell a page where the shape changes.
 */
export function walkRoundBlock(
    state: {
        readonly isPlaying: boolean;
        readonly toolOpen: boolean;
        readonly isolated: boolean;
    },
    box: PlacedBox | null,
    plan: CanvasEditPlan,
    recipes: readonly Pick<PlacedRecipe, "beat" | "shapeKey">[],
): WalkRoundBlock | null {
    if (state.isPlaying) return "playing";
    if (state.toolOpen) return "toolOpen";
    if (!box) return "noShape";
    if (state.isolated) return "isolated";
    if (lapOf(box) === null) return "noLoop";
    if (plan.ok) {
        const start = walkStartOf(plan.target);
        // Page 1, the starting spots: no move to walk in
        if (start === null) return "pageOne";
        if (
            recipes.some(
                (r) =>
                    r.shapeKey === box.recipe.shapeKey &&
                    r.beat > start + 1e-9 &&
                    r.beat <= plan.beat + 1e-9,
            )
        )
            return "changesHere";
    }
    return null;
}

/** The reason shown for `block`, translated */
export function walkRoundReason(block: WalkRoundBlock): string {
    switch (block) {
        case "playing":
            return tolgee.t(
                "shapes.placed.walkRound.playing",
                "Pause to walk the shape round",
            );
        case "toolOpen":
            return tolgee.t(
                "shapes.placed.walkRound.toolOpen",
                "Place or discard the open shape first",
            );
        case "isolated":
            return tolgee.t(
                "shapes.placed.walkRound.isolated",
                "Leave the isolated move to walk the shape round",
            );
        case "noShape":
            return tolgee.t(
                "shapes.placed.walkRound.noShape",
                "Select a shape first",
            );
        case "noLoop":
            return tolgee.t(
                "shapes.placed.walkRound.noLoop",
                "Only a shape whose outline closes, like a circle or a box outline, can be walked round",
            );
        case "pageOne":
            return tolgee.t(
                "shapes.placed.walkRound.pageOne",
                "Page 1 has no move to walk round in. Go to a later page",
            );
        case "changesHere":
            return tolgee.t(
                "shapes.placed.walkRound.changesHere",
                "The shape changes on this page. Go to a later page to walk it round",
            );
    }
}

const blockNow = (isPlaying: boolean) => {
    const timeline = useTimelineSelectionStore.getState();
    return walkRoundBlock(
        {
            isPlaying,
            toolOpen: useShapeToolStore.getState().tool !== null,
            isolated: timeline.isolation !== null,
        },
        useBoxSelectionStore.getState().selected,
        planCanvasEdit(),
        usePlacedBoxStore.getState().recipes,
    );
};

/** Registers `shapeWalkRound` for the selected shape at the playhead, in the command palette */
export function useWalkRoundShapeAction(): void {
    const queryClient = useQueryClient();
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    useActionHandler(
        "shapeWalkRound",
        () => {
            if (blockNow(isPlaying) !== null) return;
            const box = useBoxSelectionStore.getState().selected;
            const lap = box && lapOf(box);
            if (!box || lap === null) return;
            const failure = tolgee.t(
                "shapes.placed.walkRound.error",
                "Couldn't walk the shape round",
            );
            const plan = planCanvasEdit();
            if (!plan.ok) {
                toastTimelineError(plan.error, failure);
                return;
            }
            void queueHistoryStep(async () => {
                await timelinePositionsSettled();
                try {
                    await walkShapeRound({
                        db,
                        target: plan.target,
                        shapeKey: box.recipe.shapeKey,
                        spots: lap,
                    });
                } catch (e) {
                    toastTimelineError(e, failure);
                    return;
                } finally {
                    invalidatePlacedBoxes();
                }
                void queryClient.invalidateQueries({
                    queryKey: historyKeys.all(),
                });
            }, undefined);
        },
        {
            enabled: () => blockNow(isPlaying) === null,
            ignoreRepeat: true,
            disabledReason: () => {
                const block = blockNow(isPlaying);
                return block === null ? undefined : walkRoundReason(block);
            },
        },
    );
}
