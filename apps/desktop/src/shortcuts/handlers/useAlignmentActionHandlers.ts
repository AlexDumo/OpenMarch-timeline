import { useTranslate } from "@tolgee/react";
import {
    setCoordinateRoundingStep,
    useUiSettingsStore,
} from "@/stores/UiSettingsStore";
import { useRecordModeLock } from "@/pathways/recordModeLock";
import type { ActionArgs } from "../definitions";
import { askActionParams } from "../palette/actionSource";
import * as CoordinateActions from "@/utilities/CoordinateActions";
import { activeFieldEditor } from "@/field/editor/activeFieldEditor";
import { anchorPoint } from "@/field/editor/selectionPivot";
import { boundsOf } from "@/field/editor/groupTransform";
import { nearestLine } from "@/field/editor/linePull";
import { runCommand } from "@/commands/runCommand";
import { swapMarchersCommand } from "@/commands/swapMarchers";
import { toastTimelineError } from "@/timeline/timelineErrorMessages";
import { useActionHandler } from "../useActionHandler";
import { useEditorReadiness } from "./useEditorReadiness";
import { useUpdateCoordinates } from "./useUpdateCoordinates";

/**
 * What Flip mirrors the marchers at `pages` about: the selection's pivot when it was moved off the
 * center (the Arrange section's pivot grid, or dragged onto a marcher or a spot), worked out from
 * the positions being flipped; undefined for their own center. A marcher outside the selection
 * stays where the field draws it.
 */
function pivotOf(
    pages: readonly { marcher_id: number; x: number; y: number }[],
): { x: number; y: number } | undefined {
    const editor = activeFieldEditor();
    const anchor = editor?.selectionPivotAnchor();
    const box = boundsOf(pages);
    if (!editor || !anchor || !box) return undefined;
    const byId = new Map(pages.map((p) => [p.marcher_id, p]));
    return anchorPoint(
        anchor,
        box,
        (id) => byId.get(id) ?? editor.selectionPivot()?.at,
    );
}

/**
 * What Flip mirrors the marchers at `pages` about (`pivotOf`). A pivot set on a cell of the box is
 * pinned to that spot on the field first, so it stays put: flipping again, or undoing, goes about
 * the same line rather than the far edge of the flipped box.
 */
function flipPivot(
    pages: readonly { marcher_id: number; x: number; y: number }[],
): { x: number; y: number } | undefined {
    const around = pivotOf(pages);
    const editor = activeFieldEditor();
    if (around && editor?.selectionPivotAnchor()?.kind === "box")
        editor.pinSelectionPivot(around);
    return around;
}

// eslint-disable-next-line max-lines-per-function
export function useAlignmentActionHandlers() {
    const { t } = useTranslate();
    const {
        fieldProperties,
        ready,
        getSelectedMarcherPages,
        getSelectedEditablePages,
        selectedMarchers,
        selectedEditable,
    } = useEditorReadiness();
    // Read when an action runs, so a settings change (such as a timeline zoom save) doesn't
    // re-render the handlers
    const setUiSettings = useUiSettingsStore((s) => s.setUiSettings);
    const hasSelection = ready && selectedMarchers.length > 0;
    // Align, distribute and swap line up marchers and props alike; a locked item stays put
    const hasEditable = ready && selectedEditable.length > 0;
    // Why they're greyed out: nothing selected, or only locked items
    const noSelection = ready
        ? t("actions.shape.noMarchersSelected")
        : undefined;
    const noEditable =
        ready && selectedMarchers.length > 0
            ? t("actions.alignment.lockedOnly")
            : noSelection;
    const forEditable = {
        enabled: hasEditable,
        disabledReason: noEditable,
    };
    const forSelection = { enabled: hasSelection, disabledReason: noSelection };
    const updateCoordinates = useUpdateCoordinates();

    useActionHandler(
        "snapToNearestCustomFraction",
        () => {
            if (!fieldProperties) return;
            const { uiSettings } = useUiSettingsStore.getState();
            const safeDenominatorX =
                uiSettings.coordinateRounding?.nearestXSteps === 0 ||
                uiSettings.coordinateRounding?.nearestXSteps === undefined
                    ? 0
                    : 1 / uiSettings.coordinateRounding?.nearestXSteps;
            const safeDenominatorY =
                uiSettings.coordinateRounding?.nearestYSteps === 0 ||
                uiSettings.coordinateRounding?.nearestYSteps === undefined
                    ? 0
                    : 1 / uiSettings.coordinateRounding?.nearestYSteps;
            const { toLinesX, toLinesY } = uiSettings.coordinateRounding ?? {};
            const roundedCoords = CoordinateActions.getRoundCoordinates({
                marcherPages: getSelectedMarcherPages(),
                fieldProperties: fieldProperties,
                denominatorX: toLinesX ? 0 : safeDenominatorX,
                denominatorY: toLinesY ? 0 : safeDenominatorY,
                xAxis: !uiSettings.lockX,
                yAxis: !uiSettings.lockY,
            });
            // An axis rounded to the field's lines: each marcher onto the nearest one
            const lines =
                toLinesX || toLinesY
                    ? CoordinateActions.roundingLinesOf(fieldProperties)
                    : null;
            updateCoordinates(
                lines
                    ? roundedCoords.map((change) => ({
                          ...change,
                          x:
                              toLinesX && !uiSettings.lockX
                                  ? CoordinateActions.roundToThousandths(
                                        nearestLine(change.x, lines.x),
                                    )
                                  : change.x,
                          y:
                              toLinesY && !uiSettings.lockY
                                  ? CoordinateActions.roundToThousandths(
                                        nearestLine(change.y, lines.y),
                                    )
                                  : change.y,
                      }))
                    : roundedCoords,
            );
        },
        // Nothing selected, nothing to round: greyed out, saying so, not a click that does nothing
        forSelection,
    );

    useActionHandler("lockX", () => {
        const { uiSettings } = useUiSettingsStore.getState();
        setUiSettings({ ...uiSettings, lockX: !uiSettings.lockX }, "lockX");
    });

    useActionHandler("lockY", () => {
        const { uiSettings } = useUiSettingsStore.getState();
        setUiSettings({ ...uiSettings, lockY: !uiSettings.lockY }, "lockY");
    });

    useActionHandler("toggleSnap", () =>
        useUiSettingsStore.getState().setSnap(),
    );

    // #1500: the Coordinate Rounding popover's step sizes as commands, one for each axis. The
    // toolbar they sit in is inert in Record mode, so they're off there too
    const recordLock = useRecordModeLock();
    const setRoundingStep =
        (id: "setRoundingStepX" | "setRoundingStepY", axis: "X" | "Y") =>
        (args: ActionArgs | undefined) => {
            const steps = Number(args?.steps);
            // From a key: the command bar asks the step size first
            if (args?.steps === undefined || !Number.isFinite(steps)) {
                askActionParams(id);
                return;
            }
            setCoordinateRoundingStep(axis, steps);
        };
    const roundingOptions = {
        enabled: recordLock === undefined,
        disabledReason: recordLock,
    };
    useActionHandler(
        "setRoundingStepX",
        setRoundingStep("setRoundingStepX", "X"),
        roundingOptions,
    );
    useActionHandler(
        "setRoundingStepY",
        setRoundingStep("setRoundingStepY", "Y"),
        roundingOptions,
    );

    useActionHandler(
        "alignVertically",
        () => {
            const alignedCoords = CoordinateActions.alignVertically({
                marcherPages: getSelectedEditablePages(),
            });
            updateCoordinates(alignedCoords);
        },
        forEditable,
    );

    useActionHandler(
        "alignHorizontally",
        () => {
            const alignedCoords = CoordinateActions.alignHorizontally({
                marcherPages: getSelectedEditablePages(),
            });
            updateCoordinates(alignedCoords);
        },
        forEditable,
    );

    useActionHandler(
        "evenlyDistributeVertically",
        () => {
            if (!fieldProperties) return;
            const distributedCoords =
                CoordinateActions.evenlyDistributeVertically({
                    marcherPages: getSelectedEditablePages(),
                    fieldProperties,
                });
            updateCoordinates(distributedCoords);
        },
        forEditable,
    );

    useActionHandler(
        "evenlyDistributeHorizontally",
        () => {
            if (!fieldProperties) return;
            const distributedCoords =
                CoordinateActions.evenlyDistributeHorizontally({
                    marcherPages: getSelectedEditablePages(),
                    fieldProperties,
                });
            updateCoordinates(distributedCoords);
        },
        forEditable,
    );

    useActionHandler(
        "flipHorizontal",
        () => {
            const pages = getSelectedMarcherPages();
            const flippedCoords = CoordinateActions.flipHorizontal(
                pages,
                flipPivot(pages),
            );
            updateCoordinates(flippedCoords);
        },
        forSelection,
    );

    useActionHandler(
        "flipVertical",
        () => {
            const pages = getSelectedMarcherPages();
            const flippedCoords = CoordinateActions.flipVertical(
                pages,
                flipPivot(pages),
            );
            updateCoordinates(flippedCoords);
        },
        forSelection,
    );

    useActionHandler(
        "swapMarchers",
        () => {
            // Greyed out otherwise, saying why
            if (selectedEditable.length !== 2) return;
            // Each marcher takes the other's position where the selection edits: the command
            // agents call too (fork #1503), on the two selected
            void runCommand(
                swapMarchersCommand,
                {},
                { surface: "person" },
            ).then(({ result, detail }) => {
                // Refused by the selection or the timeline: say why, as the other tools do
                if (!result.ok && detail !== undefined)
                    toastTimelineError(detail, t("marcherPages.errors.move"));
            });
        },
        {
            enabled: ready && selectedEditable.length === 2,
            disabledReason: ready ? t("actions.swap.selectTwo") : undefined,
        },
    );
}
