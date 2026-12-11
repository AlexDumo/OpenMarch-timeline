import { z } from "zod";
import type { FieldProperties, Resolver } from "@openmarch/core";
import tolgee from "@/global/singletons/Tolgee";
import { queryClient } from "@/global/queryClient";
import { dbMarcherToMarcher } from "@/global/classes/Marcher";
import { idSchema } from "@/agents/agentIds";
import { showRevision } from "@/agents/showRevision";
import { getMarcherRowsIncludingItems } from "@/db-functions/marcher";
import { readShapeRecipesOf } from "@/db-functions/shapeRecipes";
import { readTimelineEndBeats } from "@/db-functions/timelines";
import { lockedItemMarcherIdsInTransaction } from "@/db-functions/lockedItems";
import type { TimelineMoveResult } from "@/db-functions/timelineMoves";
import type { DbTransaction } from "@/db-functions/types";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { withoutLockedMarchers } from "@/timeline/basicLocks";
import { basicLockedRefusal } from "@/timeline/timelineEditRefusals";
import { editingPositionAt } from "@/timeline/timelineIsolationPlan";
import {
    planCanvasEdit,
    TimelineNotReadyError,
} from "@/timeline/timelineCoordinateWrites";
import {
    timelineResolverSettled,
    useTimelineResolverStore,
} from "@/timeline/timelineStore";
import { boxTool } from "@/shapes/box/boxTool";
import { filesBox, ranksOf } from "@/shapes/box/boxGeometry";
import { circleTool } from "@/shapes/circle/circleTool";
import { intervalFor, outlineCircle } from "@/shapes/circle/circleGeometry";
import {
    assignMarchersOf,
    shapeContextAt,
} from "@/shapes/field/shapeFieldContext";
import { boxesAt } from "@/shapes/placed/placedBox";
import { planShape } from "@/shapes/tool/headlessPlacement";
import {
    nobodyMovesIn,
    standsAsPlaced,
    writePlacementIn,
    type PlacementWritten,
    type ShapePlacement,
} from "@/shapes/tool/shapePlacement";
import type { AnyToolKind } from "@/shapes/tool/toolKind";
import type { XY } from "@/shapes/types";
import { warningFor } from "./positionEdit";
import { refuse, succeed } from "./runCommand";
import { timelineRefusal } from "./timelineRefusals";
import { resolveWhen, targetOf, whenSchema } from "./when";
import { N_TO_5_HINT } from "./spacing";
import type { CommandRefusal, CommandResult, CommandWarning } from "./result";
import type { CommandContext, CommandDefinition } from "./types";

/**
 * **Place a shape** for agents (fork #1600, shapes step 1): a circle or a box on the marchers an
 * agent names, written exactly as the person's Shape tool writes it when they press Place. The
 * shape opens already drawn from the agent's numbers (`planShape`), so who goes where (least
 * travel) and the recipe are the tool's own; `writePlacementIn` then writes the members' spots and
 * saves the recipe (ADR 0006) in one undo step, so the person can select and edit the shape like
 * one they placed.
 *
 * Nothing is read from the screen or the person's timeline: the field from its properties, where
 * the marchers stand from the resolver at the `when` the agent names, the marchers from the show.
 * The write is quiet and checked against the show's revision from when the call arrived, as every
 * agent position edit is (`positionEdit.ts`).
 */

/** A point in steps from the center front, as agents give positions */
const point = z
    .object({
        x_steps: z
            .number()
            .min(-500)
            .max(500)
            .describe(
                "Steps from the center (the 50 yard line) toward side 2.",
            ),
        y_steps: z
            .number()
            .min(-500)
            .max(500)
            .describe(
                "Steps from the front sideline toward the back (the front sideline is 0).",
            ),
    })
    .strict();

const rotation = z
    .number()
    .min(-360)
    .max(360)
    .optional()
    .describe(
        "Turns the shape clockwise as seen from above with the front sideline at the bottom, in degrees. 0 (default): square to the field.",
    );

const circle = z
    .object({
        kind: z.literal("circle"),
        center: point.describe("The circle's center."),
        radius_steps: z
            .number()
            .min(0.25)
            .max(500)
            .optional()
            .describe(
                "The circle's radius in steps, center to marcher. Give this or spacing_steps, not both.",
            ),
        spacing_steps: z
            .number()
            .min(0.5)
            .max(100)
            .optional()
            .describe(
                `Steps between neighbors around the circle (the circle's size follows from the count). 2 when neither this nor radius_steps is given. ${N_TO_5_HINT}`,
            ),
        rotation_degrees: rotation,
    })
    .strict()
    .describe(
        "A circle with the marchers spaced evenly around it, the first at the front.",
    );

const box = z
    .object({
        kind: z.literal("box"),
        center: point.describe("The box's center."),
        columns: z
            .number()
            .int()
            .min(1)
            .max(1000)
            .optional()
            .describe(
                "Marchers side to side (files). Rows follow from the count, a short last rank at the back. When left out, from `rows`, else as near a square as the count allows.",
            ),
        rows: z
            .number()
            .int()
            .min(1)
            .max(1000)
            .optional()
            .describe(
                "Marchers front to back (ranks). With `columns`, it must be the rows the count makes; refused otherwise.",
            ),
        spacing_steps: z
            .number()
            .min(0.5)
            .max(100)
            .optional()
            .describe(
                `Steps between neighbors side to side. 2 by default. ${N_TO_5_HINT}`,
            ),
        depth_steps: z
            .number()
            .min(0.5)
            .max(100)
            .optional()
            .describe(
                `Steps between ranks front to back. spacing_steps by default. ${N_TO_5_HINT}`,
            ),
        rotation_degrees: rotation,
    })
    .strict()
    .describe("A block of marchers in files and ranks (the Box shape).");

const params = z
    .object({
        performers: z
            .union([
                z
                    .array(idSchema("m"))
                    .min(1)
                    .max(1000)
                    .refine((ids) => new Set(ids).size === ids.length, {
                        message: "each marcher once",
                    }),
                z
                    .object({
                        section: z
                            .string()
                            .min(1)
                            .max(100)
                            .describe(
                                "A section's name as get_show_summary lists it, like Trumpet: every marcher in it.",
                            ),
                    })
                    .strict(),
            ])
            .describe(
                "Who stands in the shape: marchers and props by id like m_41, or a whole section.",
            ),
        when: whenSchema.describe(
            "Where: a page (by id), or the person's time selection as you read it with get_context (its `context` token). The marchers arrive on their spots at the end of that page.",
        ),
        shape: z
            .discriminatedUnion("kind", [circle, box])
            .describe(
                "The shape and where it goes. Positions and sizes are in steps (8 to 5), from the field's center front.",
            ),
    })
    .strict();

export type PlaceShapeParams = z.infer<typeof params>;
type ShapeSpec = PlaceShapeParams["shape"];

/** The write found the show changed since the read */
class ChangedSinceRead extends Error {
    constructor() {
        super("The show changed between reading positions and writing them");
        this.name = "ChangedSinceRead";
    }
}

/** The marchers a timeline write changed: homes and slots set */
const changedMarchers = (written: TimelineMoveResult | undefined): number[] =>
    written
        ? [
              ...new Set([
                  ...written.homes,
                  ...written.slots.map((s) => s.marcherId),
              ]),
          ].sort((a, b) => a - b)
        : [];

const shapeParam = (key: string) => `shape.${key}`;

const invalid = (param: string, expected: string): CommandRefusal =>
    refuse(
        "invalid_params",
        tolgee.t("commands.refusals.invalidParams", { param }),
        { param, expected },
    );

/** The kind and its params in field units for `n` marchers, or why the numbers don't make one */
function shapeOf(
    spec: ShapeSpec,
    n: number,
    field: FieldProperties,
): { kind: AnyToolKind; params: unknown } | { refusal: CommandRefusal } {
    const step = field.pixelsPerStep;
    const center: XY = {
        x: field.centerFrontPoint.xPixels + spec.center.x_steps * step,
        y: field.centerFrontPoint.yPixels - spec.center.y_steps * step,
    };
    const turn = ((spec.rotation_degrees ?? 0) * Math.PI) / 180;
    if (spec.kind === "circle") {
        if (spec.radius_steps !== undefined && spec.spacing_steps !== undefined)
            return {
                refusal: invalid(
                    shapeParam("radius_steps"),
                    "radius_steps or spacing_steps, not both",
                ),
            };
        const interval =
            spec.radius_steps !== undefined
                ? intervalFor(spec.radius_steps * step, n)
                : (spec.spacing_steps ?? 2) * step;
        return {
            kind: circleTool,
            params: outlineCircle(center, interval, turn),
        };
    }
    const columns =
        spec.columns ??
        (spec.rows !== undefined
            ? Math.ceil(n / spec.rows)
            : Math.ceil(Math.sqrt(n)));
    if (columns > n)
        return {
            refusal: invalid(
                shapeParam("columns"),
                `at most ${n}, the number of performers`,
            ),
        };
    const across = (spec.spacing_steps ?? 2) * step;
    const deep = (spec.depth_steps ?? spec.spacing_steps ?? 2) * step;
    const made = filesBox(columns, across, deep, center, turn);
    const rows = ranksOf(made, n);
    if (spec.rows !== undefined && spec.rows !== rows)
        return {
            refusal: invalid(
                shapeParam("rows"),
                spec.columns === undefined
                    ? `rows that ${n} performers fill, front to back`
                    : `${columns} columns of ${n} performers make ${rows} rows`,
            ),
        };
    return { kind: boxTool, params: made };
}

/** The marchers named, or every marcher in the section; or why they can't be placed */
async function performersOf(
    who: PlaceShapeParams["performers"],
    ctx: CommandContext,
): Promise<
    | {
          ids: number[];
          rows: Awaited<ReturnType<typeof getMarcherRowsIncludingItems>>;
      }
    | { refusal: CommandRefusal }
> {
    const rows = await getMarcherRowsIncludingItems({ db: ctx.db });
    if (!Array.isArray(who)) {
        const ids = rows
            .filter((r) => r.type !== "item" && r.section === who.section)
            .map((r) => r.id);
        if (ids.length === 0)
            return {
                refusal: refuse(
                    "not_found",
                    tolgee.t("commands.placeShape.noSuchSection"),
                    { param: "performers.section" },
                ),
            };
        return { ids, rows };
    }
    const known = new Set(rows.map((r) => r.id));
    const unknown = who.filter((id) => !known.has(id));
    if (unknown.length > 0)
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.refusals.notFound", {
                    param: "performers",
                }),
                { param: "performers", ids: unknown },
            ),
        };
    // A locked item stays put: naming one is refused rather than half done
    const locked = await lockedItemMarcherIdsInTransaction(
        ctx.db as unknown as DbTransaction,
        who,
    );
    if (locked.size > 0)
        return {
            refusal: refuse("locked", tolgee.t("commands.refusals.locked"), {
                param: "performers",
                ids: [...locked],
            }),
        };
    return { ids: [...who], rows };
}

/**
 * Whether `placement` changes nothing for the marchers it would move (`placing`: Basic leaves its
 * locked ones where they are): each stands on its spot, and they already stand as one placed shape
 * of its kind. Read from the show the command writes to, so a call straight after another sees
 * what that one wrote; the person's field may not have read it back yet.
 */
async function placesNothingFor(
    placement: ShapePlacement,
    placing: readonly number[],
    beat: number,
    resolver: Pick<Resolver, "positionAt">,
    ctx: CommandContext,
): Promise<boolean> {
    const at = (id: number): XY | undefined => {
        try {
            const [x, y] = editingPositionAt(resolver, id, beat);
            return { x, y };
        } catch {
            return undefined;
        }
    };
    if (!nobodyMovesIn(placement, at, placing)) return false;
    if (placement.plain) return true;
    // A member Basic leaves where it is isn't asked about: a recipe it's in stands without it
    const moving = new Set(placing);
    const stays = new Set(
        placement.members
            .map((m) => m.marcherId)
            .filter((id) => !moving.has(id)),
    );
    const recipes = (
        await readShapeRecipesOf({ db: ctx.db, marcherIds: placing })
    ).map((r) => ({
        ...r,
        members: r.members.filter((m) => !stays.has(m.marcherId)),
    }));
    const ends = await readTimelineEndBeats(
        ctx.db,
        recipes.flatMap((r) => (r.timelineId === null ? [] : [r.timelineId])),
    );
    return standsAsPlaced(
        placement,
        boxesAt({
            recipes,
            endBeatOf: (id) => (id === null ? 0 : ends.get(id)),
            beat,
            positionOf: at,
        }),
        placing,
    );
}

/** The shape tool's checks as warnings naming marchers */
const ISSUE_KEYS: Record<string, string> = {
    same_spot: "commands.placeShape.warnings.sameSpot",
    too_close: "commands.placeShape.warnings.tooClose",
    off_field: "commands.placeShape.warnings.offField",
    big_steps: "commands.placeShape.warnings.bigSteps",
};

/** Builds the shape, checks it, and writes it as one undo step */
// eslint-disable-next-line max-lines-per-function, complexity
async function runPlaceShape(
    { performers, when, shape }: PlaceShapeParams,
    ctx: CommandContext,
): Promise<CommandResult> {
    const resolved = await resolveWhen(when, ctx.db);
    if ("refusal" in resolved) return resolved.refusal;
    const target = targetOf(resolved);
    const plan = planCanvasEdit(resolved.state);
    if (!plan.ok) return timelineRefusal(plan.error);
    const who = await performersOf(performers, ctx);
    if ("refusal" in who) return who.refusal;
    const { ids, rows } = who;

    const field = await queryClient.fetchQuery(fieldPropertiesQueryOptions());
    const made = shapeOf(shape, ids.length, field);
    if ("refusal" in made) return made.refusal;

    // From before the command read anything (`runCommand`), so a change while it read is caught
    const revision = ctx.revisionAtStart ?? showRevision();
    // Every committed write has reached the resolver before positions are read from it
    await timelineResolverSettled();
    const resolver = useTimelineResolverStore.getState().resolver;
    if (!resolver) return timelineRefusal(new TimelineNotReadyError());
    const { selection } = resolved.state;
    const start = selection.kind === "range" ? selection.start : null;
    const showing = new Set(resolver.marcherIds());
    const at = new Map<number, XY>();
    const from = new Map<number, XY>();
    for (const id of ids) {
        if (!showing.has(id)) continue;
        const [x, y] = editingPositionAt(resolver, id, plan.beat);
        at.set(id, { x, y });
        if (start !== null) {
            const [fx, fy] = editingPositionAt(resolver, id, start);
            from.set(id, { x: fx, y: fy });
        }
    }
    const missing = ids.filter((id) => !at.has(id));
    if (missing.length > 0)
        return refuse(
            "not_found",
            tolgee.t("commands.refusals.notFound", { param: "performers" }),
            { param: "performers", ids: missing },
        );
    const marchers = assignMarchersOf({
        ids,
        marchers: rows.map(dbMarcherToMarcher),
        at,
        from,
        // Only a kind with an order along it (a Line) reads placed Lines; a circle and a box
        // place by least travel
        lines: [],
    });
    const counts =
        selection.kind === "range" ? selection.end - selection.start : null;
    const planned = planShape(
        made.kind,
        made.params,
        marchers,
        shapeContextAt(field, counts),
    );
    if (!planned)
        return refuse(
            "invalid_params",
            tolgee.t("commands.refusals.invalidParams", { param: "shape" }),
            { param: "shape" },
        );

    // Basic leaves a marcher it can't edit on this page where it is (V-203)
    const basicLocked = withoutLockedMarchers(
        plan.target,
        ids.map((marcherId) => ({ marcherId })),
    ).locked;
    if (basicLocked.length === ids.length)
        return {
            ...timelineRefusal(basicLockedRefusal(basicLocked)),
            param: "performers",
        };
    const planWarnings: CommandWarning[] = [
        ...warningFor(
            "expert_moves_here",
            "commands.warnings.expertMovesHere",
            basicLocked,
        ),
        // About the marchers that go to their spots: Basic's locked ones stay where they are
        ...planned.issues.flatMap((issue) =>
            ISSUE_KEYS[issue.code]
                ? warningFor(
                      issue.code,
                      ISSUE_KEYS[issue.code]!,
                      issue.marcherIds.filter(
                          (id) => !basicLocked.includes(id),
                      ),
                  )
                : [],
        ),
    ];
    const withWarnings = (warnings: CommandWarning[]) =>
        warnings.length > 0 ? { warnings } : {};
    const placing = ids.filter((id) => !basicLocked.includes(id));
    const kindName = shape.kind;
    // They already stand in this shape: nothing is written, as for the person's Place. Asked
    // first, so a dry run says so too rather than what it would place
    if (
        await placesNothingFor(
            planned.placement,
            placing,
            plan.beat,
            resolver,
            ctx,
        )
    )
        return succeed(tolgee.t("commands.placeShape.unchanged"), {
            target,
            changed: { marchers: [] },
            ...(ctx.dryRun ? { dryRun: true } : {}),
        });
    if (ctx.dryRun)
        return succeed(
            tolgee.t("commands.placeShape.summaryDryRun", {
                kind: kindName,
                count: placing.length,
            }),
            {
                target,
                changed: { marchers: placing },
                dryRun: true,
                ...withWarnings(planWarnings),
            },
        );
    let written: PlacementWritten;
    try {
        written = await writePlacementIn(planned.placement, {
            database: ctx.db,
            plan,
            // The person's playhead stays where they left it
            keepPlayhead: true,
            quiet: true,
            beforeWrite: () => {
                if (showRevision() !== revision) throw new ChangedSinceRead();
            },
        });
    } catch (error) {
        // Past the commit, the write stands: the runner says so
        if (ctx.committed()) throw error;
        if (error instanceof ChangedSinceRead)
            return refuse(
                "stale_revision",
                tolgee.t("commands.refusals.changedWhilePlanning"),
            );
        // A refusal from the write that names marchers names them by the parameter they came in
        const refusal = timelineRefusal(error);
        return refusal.ids ? { ...refusal, param: "performers" } : refusal;
    }
    if (!ctx.committed())
        return succeed(tolgee.t("commands.results.unchanged"), {
            target,
            changed: { marchers: [] },
        });
    // The next read sees the edit (ADR 0022 §4.6)
    await timelineResolverSettled();
    const changed = changedMarchers(written.result);
    const skipped = written.result?.skipped?.marcherIds ?? [];
    const warnings = [
        ...planWarnings,
        ...warningFor("kept_in_move", "commands.warnings.keptInMove", skipped),
        ...warningFor(
            "not_in_shape",
            "commands.placeShape.warnings.notInShape",
            written.leftOut,
        ),
    ];
    return succeed(
        tolgee.t("commands.placeShape.summary", {
            kind: kindName,
            count: changed.length,
        }),
        {
            target,
            changed: {
                marchers: changed,
                ...(written.recipeId !== undefined
                    ? { shapes: [written.recipeId] }
                    : {}),
            },
            ...withWarnings(warnings),
        },
    );
}

export const placeShapeCommand: CommandDefinition<PlaceShapeParams> = {
    id: "placeShape",
    params,
    writes: true,
    forAgents: {
        name: "place_shape",
        titleKey: "commands.placeShape.title",
        descriptionKey: "commands.placeShape.description",
        destructive: true,
        idempotent: true,
    },
    stepLabel: ({ shape }) =>
        tolgee.t("commands.placeShape.step", { kind: shape.kind }),
    stepPage: ({ when }) => ("page" in when ? when.page : null),
    run: runPlaceShape,
};
