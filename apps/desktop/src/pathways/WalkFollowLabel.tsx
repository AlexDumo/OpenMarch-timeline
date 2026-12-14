import { useMemo, useState } from "react";
import clsx from "clsx";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { CaretDownIcon, LinkBreakIcon } from "@phosphor-icons/react";
import tolgee from "@/global/singletons/Tolgee";
import { Tip } from "@/components/ui/Tip";
import { runAction } from "@/shortcuts/registry";
import { KEEP_MENU_EVENTS } from "@/components/timeline/TimelineRangeMenu";
import {
    MENU_CONTENT_CLASS,
    MENU_ITEM_CLASS,
} from "@/components/ui/popupClasses";
import { useIsBasicMode } from "@/stores/EditorModeStore";
import { useTimingObjects } from "@/hooks/useTimingObjects";
import { pageAtBeatOfFlags, pageFlags } from "@/timeline/timelinePlayhead";
import { usePlacedBoxStore } from "@/shapes/placed/placedBoxStore";
import type { PlacedRecipe } from "@/shapes/placed/placedBox";
import { recipeKindName } from "@/shapes/placed/shapeKindName";
import type { WalkFollow } from "./pathTarget";

/**
 * **The link's label** (bean council D6, #1208): on the path bar of a marcher walking round a shape,
 * which shape the walk follows and where it starts: "Follows Circle (page 14)", or "(count 37)" in
 * Expert. Editing that shape there works the walk out again. A line rippled onto a shape (P10)
 * shows the same label for the shape its trail leads onto, with a tip of its own. Its menu holds
 * Unlink from shape,
 * which keeps the path as it plays and stops it following. The same in Basic and Expert but for
 * where it names.
 */

/**
 * The name of `shapeKey`'s kind where its mark in force at `beat` is, as the field names it
 * (`shapeKindName`); null when the shape has no mark there this app reads
 */
export function walkShapeName(
    recipes: readonly PlacedRecipe[],
    shapeKey: number,
    beat: number,
): string | null {
    let mark: PlacedRecipe | undefined;
    for (const r of recipes)
        if (
            r.shapeKey === shapeKey &&
            r.beat <= beat + 1e-9 &&
            (!mark || r.beat > mark.beat)
        )
            mark = r;
    return mark ? recipeKindName(mark) : null;
}

/** The label's words: the shape's kind (`walkShapeName`) and where its walk starts */
export function walkFollowText(
    name: string | null,
    where: { readonly page: string } | { readonly count: number },
): string {
    const shape = name ?? tolgee.t("pathways.walk.shape", "Shape");
    return "page" in where
        ? tolgee.t(
              "pathways.walk.followsPage",
              "Follows {shape} (page {page})",
              {
                  shape,
                  page: where.page,
              },
          )
        : tolgee.t(
              "pathways.walk.followsCount",
              "Follows {shape} (count {count})",
              { shape, count: where.count },
          );
}

/** The label's tip: what a walk round the shape is, or a line's trail onto it (P10) */
export function walkFollowTip(walk: WalkFollow): string {
    return walk.onto
        ? tolgee.t(
              "pathways.walk.ontoTip",
              "This trail leads the line onto the shape and along its outline. Change the shape there and the trail follows it",
          )
        : tolgee.t(
              "pathways.walk.followsTip",
              "This path walks round the shape. Change the shape there and the walk follows it",
          );
}

/** The label and its menu, for the walk `walk` (one marcher's, or every selected one's) */
export function WalkFollowLabel({ walk }: { walk: WalkFollow }) {
    const [open, setOpen] = useState(false);
    const basic = useIsBasicMode();
    const { pages } = useTimingObjects();
    const recipes = usePlacedBoxStore((s) => s.recipes);
    const page = useMemo(
        () => pageAtBeatOfFlags(pageFlags(pages), walk.start)?.name ?? null,
        [pages, walk.start],
    );
    const text = walkFollowText(
        walkShapeName(recipes, walk.shapeKey, walk.start),
        basic && page !== null ? { page } : { count: walk.start },
    );
    const tip = walkFollowTip(walk);
    return (
        <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
            <Tip label={tip}>
                <DropdownMenu.Trigger asChild>
                    <button
                        type="button"
                        className={clsx(
                            "rounded-4 flex min-h-24 items-center gap-2 px-4",
                            open
                                ? "bg-accent/15 text-accent"
                                : "hover:text-accent",
                        )}
                        data-testid="path-walk-follows"
                    >
                        {text}
                        <CaretDownIcon size={12} aria-hidden />
                    </button>
                </DropdownMenu.Trigger>
            </Tip>
            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    align="start"
                    side="bottom"
                    sideOffset={6}
                    collisionPadding={8}
                    onCloseAutoFocus={(event) => event.preventDefault()}
                    {...KEEP_MENU_EVENTS}
                    className={MENU_CONTENT_CLASS}
                    data-testid="path-walk-menu"
                >
                    <DropdownMenu.Item
                        className={MENU_ITEM_CLASS}
                        onSelect={() => runAction("unlinkFromShape")}
                        data-testid="path-walk-unlink"
                    >
                        <LinkBreakIcon size={14} aria-hidden />
                        {tolgee.t(
                            "actions.path.unlinkFromShape",
                            "Unlink from shape",
                        )}
                    </DropdownMenu.Item>
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}
