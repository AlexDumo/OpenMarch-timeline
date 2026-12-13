/**
 * Rules about Held holds that the writes and the displays both read, kept free of the database so
 * the timeline's bars can't disagree with what an edit does (holds, fork #476).
 */
import { getLabVariant, useLabVariant } from "@/lab/labVariant";

/**
 * **What an edit inside a hold does** (fork #1460, ADR 0012 §8.4). TEMPORARY: both rules are in
 * the build behind the lab's Version switch (`lab/shape-holds/experiment.md`) until the owner
 * picks one. This is the only place that reads the switch; delete the losing rule here and in
 * `windowWinsOverHold`, `basicEditWindowStart` and their tests.
 *
 * - `holdMoves` (A, ADR 0012 §8.4 as written, and the default with no version picked): an edit
 *   of a Held marcher moves its whole hold, so the spot changes on the earlier pages too.
 * - `walks` (B): an edit never changes anything at or before its start (Basic: the page's
 *   start). The hold ends there, the marcher walks to its new spot, and the rest of the hold
 *   goes on from the new spot (`heldRestAfter`). Editing the hold's first page moves it whole.
 */
export type HeldEditRule = "holdMoves" | "walks";

/** The lab version that picks B; any other (or none) is A */
export const WALKS_VARIANT = "walks";

const ruleOf = (variant: string | null): HeldEditRule =>
    variant === WALKS_VARIANT ? "walks" : "holdMoves";

/** The rule edits follow now (outside React) */
export const heldEditRule = (): HeldEditRule => ruleOf(getLabVariant());

/** The rule edits follow now, for a component that redraws when it changes */
export const useHeldEditRule = (): HeldEditRule => ruleOf(useLabVariant());

/**
 * **An Expert window over a Held hold** (holds decision 6, review R2, demo M6; owner confirmed,
 * 2026-11-09): whether a window starting at `windowStart`, ending inside `hold`, **wins** over it.
 * When it wins, the marcher's edit becomes the window's move, and the hold ends at the start
 * flag. When it loses, the edit sets the move the hold grows out of, so the whole hold moves.
 * This goes for every window, a page's ordinary window on a later page of a multi-page hold too.
 *
 * - A (`holdMoves`): it wins when it starts after the hold's start (inside it).
 * - B (`walks`): it wins when it starts at or after the hold's start, so the spot at the start
 *   flag never changes; only a window starting before the hold moves it whole.
 *
 * Read by the write (`splitHeldEditsInTransaction`) and the bars' drag lighting (`dragLitRanges`).
 * Basic's window is `basicEditWindowStart`.
 */
export const windowWinsOverHold = (
    windowStart: number,
    hold: { readonly start: number },
    rule: HeldEditRule = heldEditRule(),
): boolean =>
    rule === "walks" ? windowStart >= hold.start : windowStart > hold.start;

/**
 * The window a Basic edit on the page box starting at `boxStart` has over holds: none under A,
 * so a Basic edit always moves the whole hold; the page's start under B, so it never changes
 * anything at or before it.
 */
export const basicEditWindowStart = (
    boxStart: number,
    rule: HeldEditRule = heldEditRule(),
): number | undefined => (rule === "walks" ? boxStart : undefined);
