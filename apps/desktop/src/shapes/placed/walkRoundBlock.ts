import tolgee from "@/global/singletons/Tolgee";
import { loopSpots } from "../geometry/loopWalk";
import type { PlacedBox } from "./placedBox";

/**
 * A walk round a placed shape (bean council D3 and D7, #1208): which shapes have a way round, and
 * why the Follow tool's slide (`pathways/followSlide.ts`) won't go round one. Only shapes whose
 * outline is a loop: a circle, a box in Outline, a closed line, arc or curve.
 */

/** Why a shape can't be slid round */
export type WalkRoundBlock =
    | "isolated"
    | "noLoop"
    | "pageOne"
    | "changesHere"
    | "changesAtEnd";

/** Spots once round the box's outline, or null when it has none */
export function lapOf(box: Pick<PlacedBox, "kind" | "params" | "spots">) {
    const loop = box.kind.loop?.(box.params, box.spots);
    return loop ? loopSpots(loop) : null;
}

/** The reason shown for `block`, translated */
export function walkRoundReason(block: WalkRoundBlock): string {
    switch (block) {
        case "isolated":
            return tolgee.t(
                "shapes.placed.walkRound.isolated",
                "Leave the isolated move to walk the shape round",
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
        case "changesAtEnd":
            return tolgee.t(
                "shapes.placed.walkRound.changesAtEnd",
                "The shape changes where this walk ends. Choose “Make shape match previous page” there, then Follow again",
            );
    }
}
