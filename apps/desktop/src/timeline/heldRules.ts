/**
 * Rules about Held holds that the writes and the displays both read, kept free of the database so
 * the timeline's bars can't disagree with what an edit does (holds, fork #476).
 */

/**
 * **An edit's window over a Held hold** (holds decision 6, review R2, demo M6; walks, fork #1460,
 * ADR 0012 §8.4, owner decided 2026-12-13): whether a window starting at `windowStart`, ending
 * inside `hold`, **wins** over it. An edit never changes anything at or before its start, so the
 * window wins when it starts at or after the hold's start: the marcher walks to its new spot during
 * the window, the hold ends at the start flag, and the rest of the hold goes on from the new spot
 * (`walkOutOfHoldsInTransaction`). Only a window starting before the hold loses: the edit sets the
 * move the hold grows out of, so the whole hold moves (editing the hold's first page). This goes
 * for every window, a page's ordinary window on a later page of a multi-page hold too.
 *
 * Expert's window starts at the start flag; a Basic edit's at its page box's start. Read by the
 * write (`splitHeldEditsInTransaction`), Basic's locks (`basicEditMovesHold`) and the bars' drag
 * lighting (`dragLitRanges`).
 */
export const windowWinsOverHold = (
    windowStart: number,
    hold: { readonly start: number },
): boolean => windowStart >= hold.start;
