import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { resolveContextToken } from "@/agents/contextToken";
import type { DbConnection, DbTransaction } from "@/db-functions/types";
import {
    useTimelineSelectionStore,
    type PageBox,
    type TimelineEditSelection,
    type TimelineSelectionState,
} from "@/stores/TimelineSelectionStore";
import { readShowTiming } from "@/timeline/showTiming";
import { useIsolationPlanStore } from "@/timeline/timelineIsolationPlan";
import { pageFlags, type PageFlag } from "@/timeline/timelinePlayhead";
import { refuse } from "./runCommand";
import type { CommandRefusal } from "./result";

/**
 * `when`: where in the show an edit acts, as a tool parameter (fork #1600, ADR 0022 amendment
 * 2026-12-10). An agent names a page, or the person's time selection as it read it with
 * `get_context` (its `context` token). The app turns it into the edit target the timeline already
 * uses (`planCanvasEdit`'s state), so the person's own timeline never moves.
 *
 * More forms (several pages, counts inside a page, beats) come with the edits that need them.
 */

export const whenSchema = z
    .union([
        z
            .object({
                page: z
                    .number()
                    .int()
                    .describe(
                        "A page's id (from the show summary or get_context): the edit acts on that page's positions. The first page is the starting positions (Home).",
                    ),
            })
            .strict(),
        z
            .object({
                context: z
                    .string()
                    .min(1)
                    .max(200)
                    .describe(
                        "The `context` token from get_context: the edit acts where the person's time selection was when you read it. Refused with `context_changed` if they have changed it since.",
                    ),
            })
            .strict(),
    ])
    .describe(
        "Where in the show the edit acts: a page, or the person's time selection as you read it.",
    );

export type When = z.infer<typeof whenSchema>;

/** What `planCanvasEdit` reads, for a `when` instead of the person's timeline */
export type WhenState = Pick<
    TimelineSelectionState,
    "selection" | "isolation" | "pageBoxes" | "windowTimelineId"
>;

export interface ResolvedWhen {
    readonly state: WhenState;
    /** The page it names, for the step's page; null for a time selection across pages */
    readonly pageId: number | null;
}

/** Every page's box after home, as the timeline store keeps them */
function boxesOf(
    flags: readonly PageFlag<{
        id: number;
        name: string;
        beats: readonly { index: number }[];
    }>[],
): PageBox[] {
    return flags.flatMap((flag) =>
        flag.range
            ? [
                  {
                      start: flag.range.start,
                      end: flag.range.end,
                      name: flag.page.name,
                  },
              ]
            : [],
    );
}

/** `when` as the timeline's edit state, or the refusal saying why it can't be */
export async function resolveWhen(
    when: When,
    db: DbConnection | DbTransaction,
): Promise<ResolvedWhen | { refusal: CommandRefusal }> {
    // While the person has a move isolated, positions are read from its plan, which an agent's
    // edit would read stale or for the wrong page: agents wait until isolation ends
    if (
        useTimelineSelectionStore.getState().isolation ||
        useIsolationPlanStore.getState().current
    )
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.refusals.moveIsolated"),
                { param: "when" },
            ),
        };
    const { pages } = await readShowTiming(db);
    const flags = pageFlags(pages);
    const pageBoxes = boxesOf(flags);
    if ("page" in when) {
        const flag = flags.find((f) => f.page.id === when.page);
        if (!flag)
            return {
                refusal: refuse(
                    "not_found",
                    tolgee.t("commands.refusals.notFound", { param: "when" }),
                    { param: "when", ids: [when.page] },
                ),
            };
        const selection: TimelineEditSelection = flag.range
            ? { kind: "range", start: flag.range.start, end: flag.range.end }
            : { kind: "home" };
        return {
            state: {
                selection,
                isolation: null,
                pageBoxes,
                windowTimelineId: null,
            },
            pageId: flag.page.id,
        };
    }
    const resolved = resolveContextToken(when.context);
    if (!resolved.ok)
        return {
            refusal: refuse(
                resolved.code,
                tolgee.t(
                    resolved.code === "context_changed"
                        ? "commands.refusals.contextChanged"
                        : "commands.refusals.unknownContext",
                ),
                { param: "when" },
            ),
        };
    // The person's context is still the one the token froze, the selected move included
    const selection = resolved.snapshot.time;
    const page =
        selection.kind === "range"
            ? flags.find(
                  (f) =>
                      f.range &&
                      f.range.start === selection.start &&
                      f.range.end === selection.end,
              )
            : selection.kind === "home"
              ? flags[0]
              : undefined;
    return {
        state: {
            selection,
            isolation: null,
            pageBoxes,
            windowTimelineId: resolved.snapshot.windowMoveId,
        },
        pageId: page?.page.id ?? null,
    };
}
