import { useMemo } from "react";
import {
    useQuery,
    useQueryClient,
    type QueryClient,
} from "@tanstack/react-query";
import tolgee from "@/global/singletons/Tolgee";
import { describePerformers } from "@/cues/cueLabel";
import { allMarchersQueryOptions } from "@/hooks/queries/useMarchers";
import { useIsPlaying } from "@/context/IsPlayingContext";
import { queueHistoryStep } from "@/shortcuts/handlers/historyQueue";
import { useActionHandler } from "@/shortcuts/useActionHandler";
import {
    displayedBeat,
    useTimelineSelectionStore,
} from "@/stores/TimelineSelectionStore";
import {
    planCanvasEdit,
    timelinePositionsSettled,
} from "@/timeline/timelineCoordinateWrites";
import { useShapeToolStore } from "../tool/shapeToolStore";
import { useBoxSelectionStore } from "./boxSelectionStore";
import { writeMatchPreviousPage } from "./matchPreviousPage";
import { placedBoxesRead, usePlacedBoxStore } from "./placedBoxStore";
import type { PlacedRecipe } from "./placedBox";
import { sameCount } from "./recipeCount";
import { shapeEditPlan } from "./shapeEditPlan";
import {
    matchPreviousRefusal,
    previousShapeMark,
    shapeMarkAt,
    type MatchPreviousRefusal,
} from "./shapeMarks";

/**
 * **Make shape match previous page** (`shapeMatchPreviousPage`, ADR 0006 §8.5) as the app runs it:
 * for the selected shape at the playhead's count, or for a timeline diamond's shape at its count
 * (`useMatchPreviousPageMenu`), the mark there is deleted and its members go back to the spots
 * the shape's previous mark carries them to (`writeMatchPreviousPage`), as one undo step. Greyed
 * out, with the reason, while playing, while the Shape tool is open, inside isolation, and on a
 * count where the shape has no mark of its own or none before it (owner rule: no dead clicks).
 */

/** Why the action can't run, or null when it can */
export type MatchPreviousBlock =
    | MatchPreviousRefusal
    | "playing"
    | "toolOpen"
    | "isolated";

/** What the app's state allows, before the shape's marks are asked */
interface MatchPreviousState {
    readonly isPlaying: boolean;
    readonly toolOpen: boolean;
    readonly isolated: boolean;
}

/** Why shape `shapeKey` can't match its previous mark at `beat` now, or null when it can */
export function matchPreviousBlock(
    state: MatchPreviousState,
    shapeKey: number | null,
    beat: number,
    recipes: readonly Pick<
        PlacedRecipe,
        "beat" | "shapeKey"
    >[] = usePlacedBoxStore.getState().recipes,
): MatchPreviousBlock | null {
    if (state.isPlaying) return "playing";
    if (state.toolOpen) return "toolOpen";
    const refusal = matchPreviousRefusal(recipes, shapeKey, beat);
    // Without a shape there's nothing to explain; isolation only matters once there is one
    if (refusal === "noShape") return refusal;
    if (state.isolated) return "isolated";
    return refusal;
}

/** The reason shown for `block`, translated */
export function matchPreviousReason(block: MatchPreviousBlock): string {
    switch (block) {
        case "playing":
            return tolgee.t(
                "shapes.placed.matchPrevious.playing",
                "Pause to change the shape",
            );
        case "toolOpen":
            return tolgee.t(
                "shapes.placed.matchPrevious.toolOpen",
                "Place or discard the open shape first",
            );
        case "isolated":
            return tolgee.t(
                "shapes.placed.matchPrevious.isolated",
                "Leave the isolated move to match the previous page",
            );
        case "noShape":
            return tolgee.t(
                "shapes.placed.matchPrevious.noShape",
                "Select a shape first",
            );
        case "noMarkHere":
            return tolgee.t(
                "shapes.placed.matchPrevious.noMarkHere",
                "The shape doesn't change here, so it already matches the previous page",
            );
        case "firstMark":
            return tolgee.t(
                "shapes.placed.matchPrevious.firstMark",
                "This is the shape's first page, so there's no previous page to match",
            );
    }
}

/** The selected shape's key, or null when no placed shape is selected whole */
export const selectedShapeKey = (): number | null =>
    useBoxSelectionStore.getState().selected?.recipe.shapeKey ?? null;

const stateNow = (isPlaying: boolean): MatchPreviousState => {
    const timeline = useTimelineSelectionStore.getState();
    return {
        isPlaying,
        toolOpen: useShapeToolStore.getState().tool !== null,
        isolated: timeline.isolation !== null,
    };
};

/**
 * Makes shape `shapeKey` match its previous mark at count `beat`, when it can: the playhead goes to
 * that count first (a diamond away from it), so the edit is made there. Queued with undo and redo,
 * after every write before it is read back.
 */
export function matchPreviousPageAt(
    shapeKey: number,
    beat: number,
    isPlaying: boolean,
    queryClient: QueryClient,
): void {
    if (matchPreviousBlock(stateNow(isPlaying), shapeKey, beat) !== null)
        return;
    const timeline = useTimelineSelectionStore.getState();
    if (!sameCount(displayedBeat(timeline), beat)) timeline.seek(beat);
    // A drag at the count: each member's own arrival there (the count target)
    const plan = shapeEditPlan(beat, planCanvasEdit());
    if (!plan.ok || !sameCount(plan.beat, beat)) return;
    void queueHistoryStep(async () => {
        await timelinePositionsSettled();
        await placedBoxesRead();
        const { recipes } = usePlacedBoxStore.getState();
        const mark = shapeMarkAt(recipes, shapeKey, beat);
        const previous = previousShapeMark(recipes, shapeKey, beat);
        if (!mark || !previous) return;
        await writeMatchPreviousPage({
            mark,
            previous,
            plan,
            queryClient,
            failure: tolgee.t(
                "shapes.placed.matchPrevious.error",
                "Couldn't make the shape match the previous page",
            ),
        });
    }, undefined);
}

/**
 * A timeline diamond's **Make shape match previous page**: why it can't run for shape `shapeKey`
 * at `beat` (read when its menu opens), running it there, and who a shape lists by name, the way
 * a cue names its performers ("T1–T8", "Trumpet", `describePerformers`), so a numbered diamond's
 * entries tell its shapes apart
 */
export function useMatchPreviousPageMenu(): {
    readonly reasonFor: (shapeKey: number, beat: number) => string | null;
    readonly run: (shapeKey: number, beat: number) => void;
    readonly whoOf: (marcherIds: readonly number[]) => string;
} {
    const queryClient = useQueryClient();
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    const { data: marchers } = useQuery(allMarchersQueryOptions());
    return useMemo(
        () => ({
            whoOf: (marcherIds) =>
                describePerformers({
                    ids: marcherIds,
                    marchers: marchers ?? [],
                    words: {
                        performers: (count) =>
                            tolgee.t("cues.label.performers", { count }),
                    },
                }),
            reasonFor: (shapeKey, beat) => {
                const block = matchPreviousBlock(
                    stateNow(isPlaying),
                    shapeKey,
                    beat,
                );
                return block === null ? null : matchPreviousReason(block);
            },
            run: (shapeKey, beat) =>
                matchPreviousPageAt(shapeKey, beat, isPlaying, queryClient),
        }),
        [isPlaying, queryClient, marchers],
    );
}

/**
 * Registers `shapeMatchPreviousPage` for the selected shape at the playhead: the field's menu on a
 * shape and the palette. Hidden from the field's menu with no shape selected (no reason to give).
 */
export function useMatchPreviousPageAction(): void {
    const queryClient = useQueryClient();
    const isPlaying = useIsPlaying()?.isPlaying ?? false;
    const blockNow = () =>
        matchPreviousBlock(
            stateNow(isPlaying),
            selectedShapeKey(),
            displayedBeat(useTimelineSelectionStore.getState()),
        );
    useActionHandler(
        "shapeMatchPreviousPage",
        () => {
            const shapeKey = selectedShapeKey();
            if (shapeKey === null) return;
            matchPreviousPageAt(
                shapeKey,
                displayedBeat(useTimelineSelectionStore.getState()),
                isPlaying,
                queryClient,
            );
        },
        {
            enabled: () => blockNow() === null,
            ignoreRepeat: true,
            disabledReason: () => {
                const block = blockNow();
                return block === null ? undefined : matchPreviousReason(block);
            },
        },
    );
}
