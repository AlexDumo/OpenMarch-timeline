import { z } from "zod";
import {
    createResolver,
    type SpanInfo,
    type TimelineSnapshot,
} from "@openmarch/core";
import tolgee from "@/global/singletons/Tolgee";
import { db } from "@/global/database/db";
import { ReadableCoords } from "@/global/classes/ReadableCoords";
import { refuse } from "@/commands/runCommand";
import { atSchema, playheadOfAt } from "@/commands/cueAt";
import { AGENT_HOLD_STYLES } from "@/commands/holds";
import { performerIds } from "@/commands/paths";
import { readPlacedShapesAt } from "@/commands/shapeHelpers";
import { withTimelineWriteLock } from "@/db-functions/history";
import {
    isInsideHeldMark,
    readHeldMarks,
} from "@/db-functions/timelineHeldArrival";
import { marcherStateAt, readMarcherState } from "@/timeline/marcherState";
import { readShowTiming } from "@/timeline/showTiming";
import { resolverSpans } from "@/timeline/timelineStore";
import { timelineStepSize } from "@/timeline/timelinePaths";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { readTimelineTablesSnapshot } from "@/timeline/timelineRows";
import { encodeId } from "../agentIds";
import { agentRefusal } from "../agentResults";
import {
    checkAgentParams,
    jsonSchemaOf,
    listingOf,
    readResultSchema,
    type AgentToolSpec,
} from "../agentTool";
import { fieldProperties, spotOf } from "./readTools";
import { momentForBeat } from "./shapeTools";

/**
 * `get_motion` (agent gap audit R2): where performers stand at any count, and what the timeline
 * says about them there, read the way the person's timeline and Inspector read it: positions from
 * the resolver, Defined / Moving / Held / Not defined from `marcherState.ts` with the Held marks,
 * the hold style from the mark the count is inside (`useSelectionHoldStyle`), the shape from the
 * placed shapes standing there (`list_shapes`), and the step size of the page's move
 * (`timelineStepSize`, the Inspector's). Opens no history step.
 */

/** Rows one call returns when `performers` is left out; name performers to read the rest */
export const MOTION_ROW_CAP = 300;

const params = z
    .object({
        at: atSchema,
        performers: performerIds(
            1,
            "Optional: only these marchers and props, by id like m_41. Left out, everyone (at most 300).",
        ).optional(),
    })
    .strict();

const STATES = {
    defined: "defined",
    moving: "moving",
    held: "held",
    notDefined: "not_defined",
} as const;

const PATHS = ["straight", "arc", "drawn", "group", "exact", "follow"] as const;

const span = { start_beat: z.number(), end_beat: z.number() };

const output = readResultSchema({
    at: z
        .object({
            beat: z.number(),
            page_id: z.string().nullable(),
            page_name: z.string().nullable(),
            count: z.number().nullable(),
        })
        .strict(),
    performers: z.array(
        z
            .object({
                id: z.string(),
                x_steps: z.number(),
                y_steps: z.number(),
                coordinate: z.string(),
                state: z.enum(Object.values(STATES)),
                move: z
                    .object({ ...span, path: z.enum(PATHS) })
                    .strict()
                    .optional(),
                hold: z
                    .object({
                        ...span,
                        style: z.enum(
                            Object.keys(AGENT_HOLD_STYLES) as [
                                keyof typeof AGENT_HOLD_STYLES,
                            ],
                        ),
                    })
                    .strict()
                    .optional(),
                shape: z.string().optional(),
                step_size: z.number().optional(),
            })
            .strict(),
    ),
    more: z.number().int().optional(),
});

/** The move a span belongs to (its transition) and how it walks: its style, or its lane's path */
function moveOf(host: TimelineSnapshot, s: SpanInfo) {
    const transition =
        s.transitionId === null ? undefined : host.transitions[s.transitionId];
    if (!transition) return undefined;
    const lane = Object.values(host.lanes ?? {}).find(
        (l) => l.transition === transition.id && l.slot === s.slot,
    );
    const path: (typeof PATHS)[number] =
        transition.style === "follow_the_leader"
            ? "follow"
            : lane
              ? host.routes?.[lane.route]?.exact
                  ? "exact"
                  : lane.offset !== null
                    ? "group"
                    : "drawn"
              : transition.style === "arc"
                ? "arc"
                : "straight";
    return { start_beat: transition.start, end_beat: transition.end, path };
}

const styleName = (style: unknown) =>
    (Object.keys(AGENT_HOLD_STYLES) as (keyof typeof AGENT_HOLD_STYLES)[]).find(
        (name) => AGENT_HOLD_STYLES[name] === (style ?? null),
    ) ?? "show_setting";

// eslint-disable-next-line max-lines-per-function -- one read, top to bottom
async function runGetMotion(args: Record<string, unknown>) {
    const parsed = checkAgentParams(params, args);
    if ("refusal" in parsed) return { result: parsed.refusal };
    const field = await fieldProperties();
    // One moment: every write started before this has committed
    const read = await withTimelineWriteLock(async () => {
        const { pages } = await readShowTiming(db);
        const flags = pageFlags(pages);
        const head = playheadOfAt(parsed.data.at, flags);
        if ("refusal" in head) return head;
        const { snapshot: host } = await readTimelineTablesSnapshot(db);
        const resolver = createResolver(host);
        const [marks, shapes] = await Promise.all([
            readHeldMarks(db, parsed.data.performers),
            readPlacedShapesAt(db, head.playhead, resolver),
        ]);
        return {
            pages,
            flags,
            beat: head.playhead,
            host,
            resolver,
            marks,
            shapes,
        };
    });
    if ("refusal" in read)
        return { result: agentRefusal(read.refusal, params) };
    const { pages, flags, beat, host, resolver, marks, shapes } = read;

    const everyone = resolver.marcherIds();
    const known = new Set(everyone);
    const unknown = (parsed.data.performers ?? []).filter(
        (id) => !known.has(id),
    );
    if (unknown.length > 0)
        return {
            result: agentRefusal(
                refuse(
                    "not_found",
                    tolgee.t("commands.refusals.notFound", {
                        param: "performers",
                    }),
                    { param: "performers", ids: unknown },
                ),
                params,
            ),
        };
    const asked = parsed.data.performers ?? everyone;
    const ids = asked.slice(0, MOTION_ROW_CAP);
    const shapeOf = new Map(
        shapes.flatMap((box) =>
            box.recipe.members.map(
                (m) => [m.marcherId, box.recipe.id] as const,
            ),
        ),
    );
    // The page `beat` is a count of, for its move's step size: none on the first page (Home)
    const index = flags.findIndex(
        (f) => f.range && f.range.start < beat && beat <= f.range.end,
    );
    ReadableCoords.setFieldProperties(field);
    const performers = ids.map((id) => {
        const spans = resolverSpans(resolver, id);
        const own = marks.filter((m) => m.marcherId === id);
        const state =
            index < 0 && beat <= 1
                ? "defined" // the starting spots: everyone is Defined there, always
                : marcherStateAt(readMarcherState(spans, own), beat);
        const [x, y] = resolver.positionAt(id, beat);
        const moving = spans.find(
            (s) =>
                s.kind !== "hold" &&
                Number.isFinite(s.end) &&
                s.start < beat &&
                beat <= s.end,
        );
        const move =
            (state === "defined" || state === "moving") && moving
                ? moveOf(host, moving)
                : undefined;
        const mark =
            state === "held"
                ? own.find((m) => isInsideHeldMark(m, beat))
                : undefined;
        const stepSize =
            index > 0
                ? timelineStepSize({
                      resolver,
                      marcherId: id,
                      page: pages[index]!,
                      previousPage: pages[index - 1],
                      fieldProperties: field,
                  })?.stepsPerFiveYards
                : undefined;
        const shape = shapeOf.get(id);
        return {
            id: encodeId("m", id),
            ...spotOf(field, x, y),
            state: STATES[state],
            ...(move ? { move } : {}),
            ...(mark
                ? {
                      hold: {
                          start_beat: mark.start,
                          end_beat: mark.end,
                          style: styleName(mark.style),
                      },
                  }
                : {}),
            ...(shape === undefined ? {} : { shape: encodeId("sh", shape) }),
            // A hold (no distance) or no counts has no step size
            ...(stepSize !== undefined && Number.isFinite(stepSize)
                ? { step_size: Math.round(stepSize * 10) / 10 }
                : {}),
        };
    });
    const more = asked.length - ids.length;
    return {
        result: {
            ok: true,
            summary: tolgee.t(
                more > 0
                    ? "agents.tools.motion.summaryCapped"
                    : "agents.tools.motion.summary",
                { count: performers.length, more },
            ),
            at: momentForBeat(beat, flags),
            performers,
            ...(more > 0 ? { more } : {}),
        },
    };
}

export function getMotionTool(): AgentToolSpec {
    return {
        listing: listingOf({
            name: "get_motion",
            titleKey: "agents.tools.motion.title",
            descriptionKey: "agents.tools.motion.description",
            input: jsonSchemaOf(params, "input"),
            output,
            readOnly: true,
            idempotent: true,
        }),
        output,
        takesShow: false,
        run: runGetMotion,
    };
}
