import tolgee from "@/global/singletons/Tolgee";
import { resolveContextToken } from "@/agents/contextToken";
import {
    useTimelineSelectionStore,
    type TimelineEditSelection,
} from "@/stores/TimelineSelectionStore";
import { TimelineEditRefusedError } from "@/timeline/timelineEditRefusals";
import { useIsolationPlanStore } from "@/timeline/timelineIsolationPlan";
import { refuse } from "./runCommand";
import { timelineRefusal } from "./timelineRefusals";
import { contextRefusal, type TimeSelection } from "./when";
import type { CommandRefusal } from "./result";
import type { AnyCommand } from "./types";

/**
 * The sender's half of a session entry's parameters (ADR 0026 §5.1 step 2, §13). Everything a
 * command reads from the sender's window while it runs on the person's or the agent's surface is
 * written into its parameters here, before the entry is sent, so every client runs the same
 * thing on the `session` surface:
 *
 * - a `when` naming a context token (only this client knows it) becomes the time selection the
 *   token froze, `{ selection, window_move }`;
 * - a position edit that leaves `when` to the person's timeline (arrange, move, place, swap from a
 *   key or the palette) gets the timeline's time selection;
 * - then the command's own `forSession` (a setting, a name in the app's language).
 *
 * The engine calls it with the parameters `runCommand` parsed on the sender's surface, and sends
 * (and runs) what it returns. A refusal means the edit can't be shared as it stands: the engine
 * says so and sends nothing.
 */
export async function paramsForSession<P extends Record<string, unknown>>(
    command: AnyCommand,
    params: P,
): Promise<{ params: P } | { refusal: CommandRefusal }> {
    let out: P = params;
    const when = out.when as Record<string, unknown> | undefined;
    if (when && typeof when.context === "string") {
        const written = writtenContext(when.context);
        if ("refusal" in written) return written;
        out = { ...out, when: written.when };
    } else if (when === undefined && takesWhenFromTimeline(command)) {
        const written = writtenTimeline();
        if ("refusal" in written) return written;
        out = { ...out, when: written.when };
    }
    if (command.forSession) {
        const filled = (await command.forSession(out)) as
            | P
            | { refusal: CommandRefusal };
        if (isRefusal(filled)) return { refusal: filled.refusal };
        out = filled;
    }
    return { params: out };
}

const isRefusal = (value: object): value is { refusal: CommandRefusal } =>
    "refusal" in value &&
    typeof (value as { refusal: unknown }).refusal === "object";

/**
 * The commands whose `when` the person's surfaces may leave out, to edit where their timeline
 * selects (`runPositionEdit`): those that list `when` as required for agents only
 */
function takesWhenFromTimeline(command: AnyCommand): boolean {
    return command.forAgents?.required?.includes("when") === true;
}

/** A time selection written out; none can't be (nothing is selected) */
function writtenSelection(
    time: TimelineEditSelection,
): TimeSelection | { refusal: CommandRefusal } {
    if (time.kind === "home") return "home";
    if (time.kind === "range") return { start: time.start, end: time.end };
    return {
        refusal: timelineRefusal(new TimelineEditRefusedError("noTimeline")),
    };
}

/** A context token's time selection, written out as the token froze it */
function writtenContext(
    token: string,
): { when: Record<string, unknown> } | { refusal: CommandRefusal } {
    const resolved = resolveContextToken(token);
    if (!resolved.ok) return { refusal: contextRefusal(resolved) };
    const { time, windowMoveId, isolatedMoveId } = resolved.snapshot;
    if (isolatedMoveId !== null) return { refusal: isolatedRefusal() };
    const selection = writtenSelection(time);
    if (typeof selection === "object" && "refusal" in selection)
        return selection;
    return { when: { selection, window_move: windowMoveId } };
}

/** The person's timeline selection now, written out */
function writtenTimeline():
    | { when: Record<string, unknown> }
    | { refusal: CommandRefusal } {
    const timeline = useTimelineSelectionStore.getState();
    if (timeline.isolation || useIsolationPlanStore.getState().current)
        return { refusal: isolatedRefusal() };
    const selection = writtenSelection(timeline.selection);
    if (typeof selection === "object" && "refusal" in selection)
        return selection;
    return {
        when: { selection, window_move: timeline.windowTimelineId },
    };
}

/**
 * An edit inside an isolated move reads the move's plan, which only this window has: it can't be
 * shared until isolation ends
 */
function isolatedRefusal(): CommandRefusal {
    return refuse(
        "edit_refused",
        tolgee.t("commands.refusals.isolatedNotShared"),
        { param: "when" },
    );
}
