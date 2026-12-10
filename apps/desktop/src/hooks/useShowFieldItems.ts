import { useMemo } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import {
    allItemsQueryOptions,
    itemGeometryQueryOptions,
} from "@/hooks/queries";
import { allCuesQueryOptions } from "@/hooks/queries/useCues";
import { showAssetsQueryOptions } from "@/hooks/queries/useShowAssets";
import type { DatabaseCue } from "@/db-functions/cues";
import type { DatabaseItemGeometry, getItems } from "@/db-functions/items";
import type { ShowAsset } from "@/db-functions/showAssets";
import { libraryModels } from "@/showAssets/libraryModels";
import {
    beatIndexesById,
    itemOutlineChanges,
} from "@/items/itemOutlineTimeline";
import { propColorsByMarcher } from "@/items/propColor";
import { usePropTurns } from "@/items/usePropTurns";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import type { FieldItemsData } from "@/field/three/fieldItems";

type ItemRow = Awaited<ReturnType<typeof getItems>>[number];

/** The reads the field's items are made from, as `_combineShowFieldItemsQueries` combines them. */
export type ShowFieldItemsQueries = {
    itemRows: readonly ItemRow[];
    geometry: readonly DatabaseItemGeometry[];
    assets: readonly ShowAsset[] | undefined;
    /** Some read hasn't answered yet. */
    isLoading: boolean;
    /** The items or their Outlines couldn't be read, and there's nothing read before to use. */
    hasError: boolean;
};

const NO_ITEMS: readonly ItemRow[] = [];
const NO_GEOMETRY: readonly DatabaseItemGeometry[] = [];

/** Whether a read is still waiting for its first answer. */
const pending = (result: UseQueryResult<unknown>) =>
    result.data === undefined && !result.isError;

/**
 * The items, their Outlines, the cues and the show's imported models, as one read.
 *
 * Data already read is used even when a later refetch fails (TanStack keeps it), so one failed
 * refetch never takes the props away. Only the items and their Outlines are needed: a failed cues
 * read means no Facing cues, as everywhere else (`useShowCues`, `usePropTurns`), and a failed
 * assets read means no imported models (props drawn as their Outlines).
 */
export const _combineShowFieldItemsQueries = (
    results: [
        UseQueryResult<ItemRow[]>,
        UseQueryResult<DatabaseItemGeometry[]>,
        UseQueryResult<DatabaseCue[]>,
        UseQueryResult<ShowAsset[]>,
    ],
): ShowFieldItemsQueries => {
    const [items, geometry, , assets] = results;
    const missing = (result: UseQueryResult<unknown>) =>
        result.isError && result.data === undefined;
    return {
        itemRows: items.data ?? NO_ITEMS,
        geometry: geometry.data ?? NO_GEOMETRY,
        assets: assets.data,
        isLoading: results.some(pending),
        hasError: missing(items) || missing(geometry),
    };
};

/** The show's items for a field to draw, and each one's label. */
export interface ShowFieldItems {
    data: FieldItemsData;
    /**
     * Each item's label by marcher id: its name (or drill number) when names are shown, else
     * nothing. It takes the place of the drill number a marcher is labelled with.
     */
    labels: ReadonlyMap<number, string>;
    /** Some read hasn't answered yet, or the beats aren't known yet. */
    isLoading: boolean;
    /** The items or their Outlines couldn't be read (`_combineShowFieldItemsQueries`). */
    hasError: boolean;
}

/**
 * The show's items (C2.1) as a field draws them, for the editor's field and the video export's
 * (#1265): which marchers rows are items, their Outline changes by beat, their turns (Facing),
 * colors, models and labels. `hideHidden` leaves out the props the user hid on the field
 * (`hiddenPropIds`); an export draws every prop, as the show has it.
 */
export function useShowFieldItems(
    beats: readonly { id: number; index: number }[] | undefined,
    { hideHidden }: { hideHidden: boolean },
): ShowFieldItems {
    const reads = useQueries({
        queries: [
            allItemsQueryOptions(),
            itemGeometryQueryOptions(),
            allCuesQueryOptions(),
            showAssetsQueryOptions(),
        ],
        combine: _combineShowFieldItemsQueries,
    });
    const { itemRows, geometry, assets } = reads;
    // A prop's turn is its Facing (ADR 0015, 2026-12-05)
    const turns = usePropTurns(itemRows);
    const library = useMemo(() => libraryModels(assets), [assets]);
    const { hiddenPropIds, showPropNames, propNameOverrides } =
        useUiSettingsStore(
            useShallow((s) => ({
                hiddenPropIds: s.uiSettings.hiddenPropIds,
                showPropNames: s.uiSettings.showPropNames,
                propNameOverrides: s.uiSettings.propNameOverrides,
            })),
        );
    const hidden = hideHidden ? hiddenPropIds : NONE_HIDDEN;
    const data = useMemo(
        (): FieldItemsData => ({
            itemIds: new Set(itemRows.map((item) => item.marcher_id)),
            changes: itemOutlineChanges({
                items: itemRows,
                geometry,
                beatIndexes: beatIndexesById(beats ?? []),
            }),
            turns,
            hidden: new Set(
                itemRows
                    .filter((item) => hidden[item.id])
                    .map((item) => item.marcher_id),
            ),
            colors: propColorsByMarcher(itemRows),
            locked: new Set(
                itemRows.filter((item) => item.locked).map((i) => i.marcher_id),
            ),
            models: new Map(
                itemRows.flatMap((item) =>
                    item.model ? [[item.marcher_id, item.model] as const] : [],
                ),
            ),
            library,
        }),
        [itemRows, geometry, turns, beats, hidden, library],
    );
    const labels = useMemo(
        () =>
            new Map(
                itemRows.map((item) => [
                    item.marcher_id,
                    (propNameOverrides[item.id] ?? showPropNames)
                        ? item.marcher.name ||
                          `${item.marcher.drill_prefix}${item.marcher.drill_order}`
                        : "",
                ]),
            ),
        [itemRows, showPropNames, propNameOverrides],
    );
    return {
        data,
        labels,
        isLoading: reads.isLoading || beats === undefined,
        hasError: reads.hasError,
    };
}

const NONE_HIDDEN: Record<string, boolean> = {};
