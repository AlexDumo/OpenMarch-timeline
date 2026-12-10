import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import {
    allItemsQueryOptions,
    itemGeometryQueryOptions,
} from "@/hooks/queries";
import { allCuesQueryOptions } from "@/hooks/queries/useCues";
import { showAssetsQueryOptions } from "@/hooks/queries/useShowAssets";
import { libraryModels } from "@/showAssets/libraryModels";
import {
    beatIndexesById,
    itemOutlineChanges,
} from "@/items/itemOutlineTimeline";
import { propColorsByMarcher } from "@/items/propColor";
import { usePropTurns } from "@/items/usePropTurns";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import type { FieldItems } from "./fieldItems";

/** What {@link FieldItems.set} takes: the show's items as the field draws them. */
export type FieldItemsData = Parameters<FieldItems["set"]>[0];

/** The show's items for a field to draw, and each one's label. */
export interface ShowFieldItems {
    data: FieldItemsData;
    /**
     * Each item's label by marcher id: its name (or drill number) when names are shown, else
     * nothing. It takes the place of the drill number a marcher is labelled with.
     */
    labels: ReadonlyMap<number, string>;
    /** Whether the items, their Outlines and the cues that turn them have all loaded. */
    loaded: boolean;
    /** Whether reading any of them failed: then `data` is missing or misses turns. */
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
    const items = useQuery(allItemsQueryOptions());
    const geometry = useQuery(itemGeometryQueryOptions());
    const cues = useQuery(allCuesQueryOptions());
    const itemRows = items.data;
    // A prop's turn is its Facing (ADR 0015, 2026-12-05)
    const turns = usePropTurns(itemRows);
    const { data: assets } = useQuery(showAssetsQueryOptions());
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
    const data = useMemo((): FieldItemsData => {
        const rows = itemRows ?? [];
        return {
            itemIds: new Set(rows.map((item) => item.marcher_id)),
            changes: itemOutlineChanges({
                items: rows,
                geometry: geometry.data ?? [],
                beatIndexes: beatIndexesById(beats ?? []),
            }),
            turns,
            hidden: new Set(
                rows
                    .filter((item) => hidden[item.id])
                    .map((item) => item.marcher_id),
            ),
            colors: propColorsByMarcher(rows),
            locked: new Set(
                rows.filter((item) => item.locked).map((i) => i.marcher_id),
            ),
            models: new Map(
                rows.flatMap((item) =>
                    item.model ? [[item.marcher_id, item.model] as const] : [],
                ),
            ),
            library,
        };
    }, [itemRows, geometry.data, turns, beats, hidden, library]);
    const labels = useMemo(
        () =>
            new Map(
                (itemRows ?? []).map((item) => [
                    item.marcher_id,
                    (propNameOverrides[item.id] ?? showPropNames)
                        ? item.marcher.name ||
                          `${item.marcher.drill_prefix}${item.marcher.drill_order}`
                        : "",
                ]),
            ),
        [itemRows, showPropNames, propNameOverrides],
    );
    const hasError = items.isError || geometry.isError || cues.isError;
    // A failed read is fetched too: loaded means each one succeeded
    const loaded =
        items.isSuccess &&
        geometry.isSuccess &&
        cues.isSuccess &&
        beats !== undefined;
    return { data, labels, loaded, hasError };
}

const NONE_HIDDEN: Record<string, boolean> = {};
