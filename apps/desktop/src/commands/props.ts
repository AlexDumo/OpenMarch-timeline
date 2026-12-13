import { z } from "zod";
import { eq, inArray } from "drizzle-orm";
import {
    FieldProperties,
    validateDestination,
    validateHome,
    type XY,
} from "@openmarch/core";
import tolgee from "@/global/singletons/Tolgee";
import { schema } from "@/global/database/db";
import { queryClient } from "@/global/queryClient";
import { idSchema } from "@/agents/agentIds";
import {
    createItemsInTransaction,
    type NewItemArgs,
} from "@/db-functions/items";
import { removeMarchersInTransaction } from "@/db-functions/marcher";
import { applyPitPresetInTransaction } from "@/db-functions/pitPreset";
import { getShowAssets } from "@/db-functions/showAssets";
import type { DbConnection, DbTransaction } from "@/db-functions/types";
import { cueKeys } from "@/hooks/queries/useCues";
import { itemGeometryKeys, itemKeys } from "@/hooks/queries/useItems";
import { marcherKeys } from "@/hooks/queries/useMarchers";
import { tagKeys } from "@/hooks/queries/tags/queries";
import {
    ITEM_OUTLINES,
    PIXELS_PER_METER,
    type DrawnOutline,
} from "@/items/itemOutlines";
import { outlineWriteBeat } from "@/items/itemOutlineTimeline";
import {
    equipmentRotationAt,
    newEquipment,
    nextEquipmentName,
} from "@/items/newEquipment";
import {
    FLOOR_PROP_MAX_HEIGHT_M,
    newImportedProp,
} from "@/items/newImportedProp";
import { newPropFromDrawing } from "@/items/newPropFromDrawing";
import { storedPropColor } from "@/items/propColor";
import { rotationOfFacing } from "@/items/propTurns";
import { libraryModels, type LibraryModel } from "@/showAssets/libraryModels";
import { pitPresetApplyArgs } from "@/components/frontEnsemble/pitPresetArgs";
import {
    PIT_MODEL_IDS,
    pitFamily,
    pitVariant,
} from "@/view3d/core/pit/catalog";
import { PIT_PRESET_SIZES } from "@/view3d/core/pit/presets";
import { readShowTiming } from "@/timeline/showTiming";
import { pageFlags } from "@/timeline/timelinePlayhead";
import { atSchema, momentOfIndex, playheadOfAt, type CueAt } from "./cueAt";
import { stepPointSchema, toFieldPoint } from "./shapeHelpers";
import { refuse, succeed } from "./runCommand";
import { RefusedInWrite, writeStep } from "./writeStep";
import type { CommandRefusal, CommandResult } from "./result";
import type { CommandContext, CommandDefinition } from "./types";

/**
 * **Add props**, **Add pit equipment**, **Apply pit preset**, and **Remove props** (fork #1505 / #357):
 *
 * - `addPropsCommand` (`add_props`): adds drawn props (rectangle, circle, polygon, arc, freehand)
 *   and already-imported 3D model props through `ITEM_OUTLINES`, `newPropFromDrawing`,
 *   `newImportedProp`, and `createItemsInTransaction`.
 * - `addPitEquipmentCommand` (`add_pit_equipment`): places front ensemble equipment and podiums
 *   from the built-in 3D pit catalog (`PIT_MODEL_IDS`) through `newEquipment`,
 *   `equipmentRotationAt`, `nextEquipmentName`, and `createItemsInTransaction`.
 * - `applyPitPresetCommand` (`apply_pit_preset`): applies a Small, Medium, or Large pit preset
 *   through `pitPresetApplyArgs` and `applyPitPresetInTransaction`.
 * - `removePropsCommand`: removes props and/or pit equipment in one undo step through
 *   `removeMarchersInTransaction`, verifying the approved snapshot inside the transaction. Agents
 *   reach it only through the person-confirm request card (`remove_props`), never silently.
 */

const MAX_ADD_ITEMS = 100;
const MAX_REMOVE_TOTAL = 500;
const METERS = z.number().min(0.01).max(1000);

const invalid = (param: string, expected: string): CommandRefusal =>
    refuse(
        "invalid_params",
        tolgee.t("commands.refusals.invalidParams", { param }),
        { param, expected },
    );

const optionalText = (value: string | null | undefined): string | null => {
    if (value === undefined || value === null) return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
};

async function readFieldProperties(
    conn: DbConnection | DbTransaction,
): Promise<FieldProperties | null> {
    const row = await conn
        .select({ json_data: schema.field_properties.json_data })
        .from(schema.field_properties)
        .get();
    return row ? new FieldProperties(JSON.parse(row.json_data)) : null;
}

function checkHome(home: XY, param: string): CommandRefusal | null {
    if (!validateHome(home).ok || !validateDestination(home).ok) {
        return invalid(param, "a position on or near the field");
    }
    return null;
}

async function resolveOutlineAt(
    at: CueAt | undefined,
    conn: DbConnection | DbTransaction,
): Promise<
    | {
          beatId: number;
          target: { beat: number; page?: number | null; count?: number };
      }
    | { refusal: CommandRefusal }
> {
    const { beats, pages } = await readShowTiming(conn);
    const flags = pageFlags(pages);
    const head = at ? playheadOfAt(at, flags, "at") : { playhead: 0 };
    if ("refusal" in head) return head;
    const write = outlineWriteBeat(beats, head.playhead);
    if (!write) {
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.cues.noCounts"),
                { param: "at" },
            ),
        };
    }
    const moment = momentOfIndex(write.index, flags);
    return {
        beatId: write.id,
        target: {
            beat: moment.beat,
            ...(moment.pageId === null
                ? {}
                : { page: moment.pageId, count: moment.count ?? undefined }),
        },
    };
}

async function existingItemNames(
    conn: DbConnection | DbTransaction,
): Promise<(string | null)[]> {
    const rows = await conn
        .select({ name: schema.marchers.name })
        .from(schema.marchers)
        .where(eq(schema.marchers.type, "item"))
        .all();
    return rows.map((r) => r.name);
}

interface CreatedPropSummary {
    id: number;
    drill_number: string;
    name: string | null;
    kind: "prop" | "equipment";
    model: string | null;
}

async function readCreatedProps(
    tx: DbTransaction,
    itemIds: readonly number[],
): Promise<CreatedPropSummary[]> {
    if (itemIds.length === 0) return [];
    const rows = await tx
        .select({
            itemId: schema.items.id,
            marcherId: schema.items.marcher_id,
            kind: schema.items.kind,
            model: schema.items.model,
            name: schema.marchers.name,
            drillPrefix: schema.marchers.drill_prefix,
            drillOrder: schema.marchers.drill_order,
        })
        .from(schema.items)
        .innerJoin(
            schema.marchers,
            eq(schema.items.marcher_id, schema.marchers.id),
        )
        .where(inArray(schema.items.id, [...itemIds]))
        .all();
    const byItemId = new Map(rows.map((r) => [r.itemId, r]));
    return itemIds.map((itemId) => {
        const row = byItemId.get(itemId)!;
        return {
            id: row.marcherId,
            drill_number: `${row.drillPrefix}${row.drillOrder}`,
            name: row.name ?? null,
            kind: row.kind,
            model: row.model ?? null,
        };
    });
}

async function invalidateItemsQueries(includeTags = false): Promise<void> {
    await queryClient.invalidateQueries({ queryKey: marcherKeys.all() });
    await queryClient.invalidateQueries({ queryKey: itemKeys.all() });
    await queryClient.invalidateQueries({ queryKey: itemGeometryKeys.all() });
    await queryClient.invalidateQueries({ queryKey: cueKeys.all() });
    if (includeTags) {
        await queryClient.invalidateQueries({
            queryKey: tagKeys.allMarcherTags(),
        });
        await queryClient.invalidateQueries({
            queryKey: tagKeys.marcherIdsByTagIdMap(),
        });
    }
}

// ---------------------------------------------------------------------------------------------
// add_props

const addPropEntrySchema = z
    .object({
        outline: z
            .enum(schema.OUTLINE_TYPES)
            .optional()
            .describe(
                'Drawn outline shape: "rectangle" (default), "circle", "polygon", "arc", or "freehand". Omit when placing an imported `model`.',
            ),
        model: z
            .string()
            .min(1)
            .max(300)
            .optional()
            .describe(
                "Optional already-imported 3D model ref from list_props's `imported_models` (`library:...`). Uses the model's footprint and height (omit width_m, depth_m, height_m, and points; resize afterwards with edit_props).",
            ),
        position: stepPointSchema
            .optional()
            .describe(
                "Center position in steps from center front (required for rectangle, circle, and imported models; omit for polygon, arc, and freehand).",
            ),
        width_m: METERS.optional().describe(
            "Width across in meters (required for rectangle and circle; omit for polygon, arc, freehand, and imported models).",
        ),
        depth_m: METERS.optional().describe(
            "Depth front to back in meters (required for rectangle; optional for circle, defaulting to width_m).",
        ),
        height_m: z
            .number()
            .min(0)
            .max(1000)
            .optional()
            .describe(
                "Height in meters (default 0 for drawn props; omit for imported models).",
            ),
        points: z
            .array(stepPointSchema)
            .min(3)
            .max(500)
            .optional()
            .describe(
                "Outline points in steps from center front: 3+ corners for polygon or freehand, or 3 points [start, control, end] for arc.",
            ),
        name: z
            .string()
            .max(200)
            .nullable()
            .optional()
            .describe(
                "Optional prop name. Defaults to none (shows drill number PROP1, …) for drawn props, or the numbered model name for imported models.",
            ),
        surface: z
            .enum(schema.SURFACE_TYPES)
            .optional()
            .describe(
                'Prop surface: "floor" (performers walk over it), "platform" (they stand on it), or "obstacle". Defaults to "floor" when flat (< 0.05 m) or "obstacle" when taller.',
            ),
        color: z
            .string()
            .max(40)
            .nullable()
            .optional()
            .describe(
                'Optional color as "#rrggbb", 8-digit hex with alpha, or "rgba(r, g, b, a)".',
            ),
        locked: z
            .boolean()
            .optional()
            .describe(
                "Whether the prop starts locked against field selection/moves (default false).",
            ),
        facing_degrees: z
            .number()
            .min(-360)
            .max(360)
            .optional()
            .describe(
                "Initial facing angle in degrees (0 front, 90 side 2, 180 back, -90/270 side 1; default 0). Stored as a Facing cue, matching set_facing.",
            ),
        rolls_out_from: z
            .enum(schema.LEADING_EDGES)
            .nullable()
            .optional()
            .describe(
                "Floor props only: the edge it rolls out from, or null for no roll-out.",
            ),
    })
    .strict();

const addPropsParams = z
    .object({
        props: z
            .array(addPropEntrySchema)
            .min(1)
            .max(MAX_ADD_ITEMS)
            .describe(
                "One or more props to add in one undo step (at most 100).",
            ),
        at: atSchema
            .optional()
            .describe(
                "When the props' first Outline starts (default beat 0 / Home, on field from the start of the show).",
            ),
    })
    .strict();

export type AddPropsParams = z.infer<typeof addPropsParams>;
type AddPropEntry = AddPropsParams["props"][number];

function parseOptionalColor(
    raw: string | null | undefined,
    param: string,
): { color: string | null } | { refusal: CommandRefusal } {
    if (raw === undefined || raw === null) return { color: null };
    const parsed = storedPropColor(raw);
    if (parsed === undefined) {
        return {
            refusal: invalid(
                param,
                'a color as "#rrggbb", an 8-digit hex with alpha or "rgba(r, g, b, a)", or null',
            ),
        };
    }
    return { color: parsed };
}

function planImportedModelProp(
    entry: AddPropEntry,
    index: number,
    ctx: {
        field: FieldProperties;
        beatId: number;
        models: ReadonlyMap<string, LibraryModel>;
        existingNames: (string | null)[];
        color: string | null;
        rotation: number;
    },
): { item: NewItemArgs } | { refusal: CommandRefusal } {
    const p = (k: string) => `props.${index}.${k}`;
    if (entry.outline !== undefined && entry.outline !== "rectangle")
        return {
            refusal: invalid(p("outline"), 'omitted or "rectangle" with model'),
        };
    if (entry.points !== undefined)
        return { refusal: invalid(p("points"), "omitted when model is set") };
    for (const side of ["width_m", "depth_m", "height_m"] as const) {
        if (entry[side] !== undefined)
            return { refusal: invalid(p(side), "omitted when model is set") };
    }
    if (!entry.position)
        return { refusal: invalid(p("position"), "a position in steps") };
    const model = ctx.models.get(entry.model!);
    if (!model) {
        return {
            refusal: refuse(
                "not_found",
                tolgee.t("commands.addProps.modelNotFound"),
                { param: p("model") },
            ),
        };
    }
    const center = toFieldPoint(ctx.field, entry.position);
    const home: XY = [center.x, center.y];
    const homeErr = checkHome(home, p("position"));
    if (homeErr) return { refusal: homeErr };

    const name =
        optionalText(entry.name) ??
        nextEquipmentName(model.name, ctx.existingNames);
    ctx.existingNames.push(name);
    const base = newImportedProp({
        modelValue: model.value,
        footprint: model.sidecar.sizeM,
        name,
        home,
        beatId: ctx.beatId,
        rotation: ctx.rotation,
    });
    const surfaceType = entry.surface ?? base.surfaceType!;
    if (entry.rolls_out_from && surfaceType !== "floor") {
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.editProps.rollOutFloorOnly"),
                { param: p("rolls_out_from") },
            ),
        };
    }
    return {
        item: {
            ...base,
            surfaceType,
            color: ctx.color,
            locked: entry.locked ?? false,
            geometry: {
                ...base.geometry,
                rollsOutFrom: entry.rolls_out_from ?? null,
            },
        },
    };
}

function buildPointOutline(
    outlineType: "polygon" | "arc" | "freehand",
    entry: AddPropEntry,
    index: number,
    field: FieldProperties,
): { drawn: DrawnOutline } | { refusal: CommandRefusal } {
    const p = (k: string) => `props.${index}.${k}`;
    for (const k of ["position", "width_m", "depth_m"] as const) {
        if (entry[k] !== undefined) {
            return {
                refusal: invalid(
                    p(k),
                    "omitted when points define the outline",
                ),
            };
        }
    }
    if (!entry.points)
        return { refusal: invalid(p("points"), "at least 3 points in steps") };
    if (outlineType === "arc" && entry.points.length !== 3) {
        return {
            refusal: invalid(
                p("points"),
                "exactly 3 points [start, control, end]",
            ),
        };
    }

    const pts = entry.points.map((pt) => toFieldPoint(field, pt));
    // `ITEM_OUTLINES.arc.finalize` takes click order [end1, end2, control] and stores [end1, control, end2]
    const finalizePts =
        outlineType === "arc" ? [pts[0]!, pts[2]!, pts[1]!] : pts;
    const drawn = ITEM_OUTLINES[outlineType].finalize({
        startPoint: null,
        points: finalizePts,
    });
    if (!drawn) {
        return {
            refusal: invalid(
                p("points"),
                "points spanning at least 0.3 m in width and depth",
            ),
        };
    }
    const homeErr = checkHome([drawn.centerX, drawn.centerY], p("points"));
    return homeErr ? { refusal: homeErr } : { drawn };
}

function buildDrawnOutline(
    entry: AddPropEntry,
    index: number,
    field: FieldProperties,
): { drawn: DrawnOutline } | { refusal: CommandRefusal } {
    const outlineType = entry.outline ?? "rectangle";
    if (outlineType !== "rectangle" && outlineType !== "circle") {
        return buildPointOutline(outlineType, entry, index, field);
    }
    const p = (k: string) => `props.${index}.${k}`;
    if (entry.points !== undefined) {
        return {
            refusal: invalid(p("points"), "only for polygon, arc, or freehand"),
        };
    }
    if (!entry.position)
        return { refusal: invalid(p("position"), "a position in steps") };
    if (entry.width_m === undefined)
        return { refusal: invalid(p("width_m"), "a width in meters") };
    const depthM =
        outlineType === "circle"
            ? (entry.depth_m ?? entry.width_m)
            : entry.depth_m;
    if (depthM === undefined)
        return { refusal: invalid(p("depth_m"), "a depth in meters") };
    const center = toFieldPoint(field, entry.position);
    const homeErr = checkHome([center.x, center.y], p("position"));
    if (homeErr) return { refusal: homeErr };
    return {
        drawn: {
            outlineType,
            centerX: center.x,
            centerY: center.y,
            widthPixels: entry.width_m * PIXELS_PER_METER,
            depthPixels: depthM * PIXELS_PER_METER,
        },
    };
}

function planDrawnProp(
    entry: AddPropEntry,
    index: number,
    ctx: {
        field: FieldProperties;
        beatId: number;
        color: string | null;
        rotation: number;
    },
): { item: NewItemArgs } | { refusal: CommandRefusal } {
    const built = buildDrawnOutline(entry, index, ctx.field);
    if ("refusal" in built) return built;
    const base = newPropFromDrawing(built.drawn, ctx.beatId);
    const height = entry.height_m ?? 0;
    const surfaceType =
        entry.surface ??
        (height < FLOOR_PROP_MAX_HEIGHT_M ? "floor" : "obstacle");
    if (entry.rolls_out_from && surfaceType !== "floor") {
        return {
            refusal: refuse(
                "edit_refused",
                tolgee.t("commands.editProps.rollOutFloorOnly"),
                { param: `props.${index}.rolls_out_from` },
            ),
        };
    }
    return {
        item: {
            ...base,
            name: optionalText(entry.name),
            surfaceType,
            color: ctx.color,
            locked: entry.locked ?? false,
            geometry: {
                ...base.geometry,
                height,
                rotation: ctx.rotation,
                rollsOutFrom: entry.rolls_out_from ?? null,
            },
        },
    };
}

async function planAddProps(
    p: AddPropsParams,
    conn: DbConnection | DbTransaction,
): Promise<
    | {
          newItems: NewItemArgs[];
          target: { beat: number; page?: number | null; count?: number };
      }
    | { refusal: CommandRefusal }
> {
    const field = await readFieldProperties(conn);
    if (!field) {
        return {
            refusal: refuse(
                "not_ready",
                tolgee.t("commands.addProps.fieldNotReady"),
            ),
        };
    }
    const resolved = await resolveOutlineAt(p.at, conn);
    if ("refusal" in resolved) return resolved;

    const needsModels = p.props.some((e) => e.model !== undefined);
    const [models, names] = await Promise.all([
        needsModels
            ? getShowAssets({ db: conn }).then(libraryModels)
            : Promise.resolve(new Map<string, LibraryModel>()),
        needsModels ? existingItemNames(conn) : Promise.resolve([]),
    ]);

    const newItems: NewItemArgs[] = [];
    for (let i = 0; i < p.props.length; i++) {
        const entry = p.props[i]!;
        const parsedColor = parseOptionalColor(entry.color, `props.${i}.color`);
        if ("refusal" in parsedColor) return parsedColor;
        const rotation =
            entry.facing_degrees !== undefined
                ? rotationOfFacing(entry.facing_degrees)
                : 0;
        const planned =
            entry.model !== undefined
                ? planImportedModelProp(entry, i, {
                      field,
                      beatId: resolved.beatId,
                      models,
                      existingNames: names,
                      color: parsedColor.color,
                      rotation,
                  })
                : planDrawnProp(entry, i, {
                      field,
                      beatId: resolved.beatId,
                      color: parsedColor.color,
                      rotation,
                  });
        if ("refusal" in planned) return planned;
        newItems.push(planned.item);
    }
    return { newItems, target: resolved.target };
}

async function runCreateItems(
    ctx: CommandContext,
    stepName: string,
    plan: (conn: DbConnection | DbTransaction) => Promise<
        | {
              newItems: NewItemArgs[];
              target: { beat: number; page?: number | null; count?: number };
          }
        | { refusal: CommandRefusal }
    >,
    keys: { summary: string; summaryDryRun: string },
): Promise<CommandResult> {
    const planned = await plan(ctx.db);
    if ("refusal" in planned) return planned.refusal;
    if (ctx.dryRun) {
        return succeed(
            tolgee.t(keys.summaryDryRun, { count: planned.newItems.length }),
            { target: planned.target, dryRun: true },
        );
    }

    const written = await writeStep(ctx, stepName, async (tx) => {
        const now = await plan(tx);
        if ("refusal" in now) throw new RefusedInWrite(now.refusal);
        const created = await createItemsInTransaction({
            tx,
            newItems: now.newItems,
        });
        const summaries = await readCreatedProps(
            tx,
            created.map((i) => i.id),
        );
        return { summaries, target: now.target };
    });
    if ("refusal" in written) return written.refusal;

    await invalidateItemsQueries();
    const { summaries, target } = written.result;
    return succeed(tolgee.t(keys.summary, { count: summaries.length }), {
        target,
        changed: { props: summaries.map((s) => s.id) },
        new_props: summaries,
    });
}

export const addPropsCommand: CommandDefinition<AddPropsParams> = {
    id: "addProps",
    params: addPropsParams,
    writes: true,
    forAgents: {
        name: "add_props",
        titleKey: "commands.addProps.title",
        descriptionKey: "commands.addProps.description",
        destructive: false,
        idempotent: false,
    },
    stepLabel: ({ props }) =>
        tolgee.t("commands.addProps.step", { count: props.length }),
    run: (p, ctx) =>
        runCreateItems(ctx, "addProps", (conn) => planAddProps(p, conn), {
            summary: "commands.addProps.summary",
            summaryDryRun: "commands.addProps.summaryDryRun",
        }),
};

// ---------------------------------------------------------------------------------------------
// add_pit_equipment

const addEquipmentEntrySchema = z
    .object({
        model: z
            .enum(PIT_MODEL_IDS)
            .describe(
                'Built-in front ensemble or podium 3D model id (e.g. "pit/marimba-4.3", "pit/vibraphone-3.0", "pit/conductor-podium", "pit/podium-tower-6ft-black").',
            ),
        position: stepPointSchema.describe(
            "Center position in steps from center front (negative y_steps is in front of the front sideline, in the pit area).",
        ),
        name: z
            .string()
            .max(200)
            .nullable()
            .optional()
            .describe(
                'Optional item name. Omit to number automatically after existing items of that family (e.g. "Marimba 1", "Podium 1").',
            ),
        rotation_degrees: z
            .number()
            .min(-360)
            .max(360)
            .optional()
            .describe(
                "Clockwise rotation in degrees on the field. Omit for the app's default (0°, or 180° for a podium placed behind the field's center line).",
            ),
        locked: z
            .boolean()
            .optional()
            .describe(
                "Whether the equipment starts locked against field selection/moves (default true, matching Front ensemble).",
            ),
    })
    .strict();

const addPitEquipmentParams = z
    .object({
        equipment: z
            .array(addEquipmentEntrySchema)
            .min(1)
            .max(MAX_ADD_ITEMS)
            .describe(
                "One or more pieces of front ensemble equipment or podiums to add in one undo step (at most 100).",
            ),
        at: atSchema
            .optional()
            .describe(
                "When the equipment's first Outline starts (default beat 0 / Home, on field from the start of the show).",
            ),
    })
    .strict();

export type AddPitEquipmentParams = z.infer<typeof addPitEquipmentParams>;

async function planAddPitEquipment(
    p: AddPitEquipmentParams,
    conn: DbConnection | DbTransaction,
): Promise<
    | {
          newItems: NewItemArgs[];
          target: { beat: number; page?: number | null; count?: number };
      }
    | { refusal: CommandRefusal }
> {
    const field = await readFieldProperties(conn);
    if (!field) {
        return {
            refusal: refuse(
                "not_ready",
                tolgee.t("commands.addProps.fieldNotReady"),
            ),
        };
    }
    const resolved = await resolveOutlineAt(p.at, conn);
    if ("refusal" in resolved) return resolved;

    const names = await existingItemNames(conn);
    const newItems: NewItemArgs[] = [];
    for (let i = 0; i < p.equipment.length; i++) {
        const entry = p.equipment[i]!;
        const variant = pitVariant(entry.model)!;
        const family = pitFamily(entry.model)!;
        const center = toFieldPoint(field, entry.position);
        const home: XY = [center.x, center.y];
        const homeErr = checkHome(home, `equipment.${i}.position`);
        if (homeErr) return { refusal: homeErr };

        const rotation =
            entry.rotation_degrees ??
            equipmentRotationAt(variant, center, field);
        const name =
            optionalText(entry.name) ??
            nextEquipmentName(tolgee.t(family.labelKey), names);
        names.push(name);
        const base = newEquipment({
            variant,
            name,
            home,
            beatId: resolved.beatId,
            rotation,
        });
        newItems.push({ ...base, locked: entry.locked ?? true });
    }
    return { newItems, target: resolved.target };
}

export const addPitEquipmentCommand: CommandDefinition<AddPitEquipmentParams> =
    {
        id: "addPitEquipment",
        params: addPitEquipmentParams,
        writes: true,
        forAgents: {
            name: "add_pit_equipment",
            titleKey: "commands.addPitEquipment.title",
            descriptionKey: "commands.addPitEquipment.description",
            destructive: false,
            idempotent: false,
        },
        stepLabel: ({ equipment }) =>
            tolgee.t("commands.addPitEquipment.step", {
                count: equipment.length,
            }),
        run: (p, ctx) =>
            runCreateItems(
                ctx,
                "addPitEquipment",
                (conn) => planAddPitEquipment(p, conn),
                {
                    summary: "commands.addPitEquipment.summary",
                    summaryDryRun: "commands.addPitEquipment.summaryDryRun",
                },
            ),
    };

// ---------------------------------------------------------------------------------------------
// apply_pit_preset

const applyPitPresetParams = z
    .object({
        size: z
            .enum(PIT_PRESET_SIZES)
            .describe(
                'Front ensemble preset size: "small", "medium", or "large".',
            ),
        add_performers: z
            .boolean()
            .optional()
            .describe(
                "Also add a performer at each instrument's playing spot and a Drum Major on the podium (default true), skipping performers the show already has.",
            ),
    })
    .strict();

export type ApplyPitPresetParams = z.infer<typeof applyPitPresetParams>;

async function readPresetContext(conn: DbConnection | DbTransaction): Promise<
    | {
          field: FieldProperties;
          firstBeatId: number;
          target: { beat: number; page?: number; count?: number };
      }
    | { refusal: CommandRefusal }
> {
    const [field, timing] = await Promise.all([
        readFieldProperties(conn),
        readShowTiming(conn),
    ]);
    if (!field) {
        return {
            refusal: refuse(
                "not_ready",
                tolgee.t("commands.addProps.fieldNotReady"),
            ),
        };
    }
    const firstBeat = timing.beats[0];
    if (!firstBeat) {
        return {
            refusal: refuse("edit_refused", tolgee.t("commands.cues.noCounts")),
        };
    }
    const firstPage = pageFlags(timing.pages)[0];
    return {
        field,
        firstBeatId: firstBeat.id,
        target: {
            beat: 0,
            ...(firstPage ? { page: firstPage.page.id, count: 0 } : {}),
        },
    };
}

export const applyPitPresetCommand: CommandDefinition<ApplyPitPresetParams> = {
    id: "applyPitPreset",
    params: applyPitPresetParams,
    writes: true,
    forAgents: {
        name: "apply_pit_preset",
        titleKey: "commands.applyPitPreset.title",
        descriptionKey: "commands.applyPitPreset.description",
        destructive: true,
        idempotent: false,
    },
    stepLabel: ({ size }) =>
        tolgee.t("commands.applyPitPreset.step", {
            size: tolgee.t(`frontEnsemble.presets.${size}`),
        }),
    run: async (p, ctx): Promise<CommandResult> => {
        const ready = await readPresetContext(ctx.db);
        if ("refusal" in ready) return ready.refusal;
        const addPerformers = p.add_performers ?? true;
        if (ctx.dryRun) {
            const args = pitPresetApplyArgs({
                size: p.size,
                field: ready.field,
                beatId: ready.firstBeatId,
                addPerformers,
                familyName: (family) => tolgee.t(`pit.family.${family}`),
            });
            return succeed(
                tolgee.t("commands.applyPitPreset.summaryDryRun", {
                    count: args.equipment.length,
                }),
                { target: ready.target, dryRun: true },
            );
        }

        const written = await writeStep(ctx, "applyPitPreset", async (tx) => {
            const now = await readPresetContext(tx);
            if ("refusal" in now) throw new RefusedInWrite(now.refusal);
            const args = pitPresetApplyArgs({
                size: p.size,
                field: now.field,
                beatId: now.firstBeatId,
                addPerformers,
                familyName: (family) => tolgee.t(`pit.family.${family}`),
            });
            const applied = await applyPitPresetInTransaction({ tx, ...args });
            const summaries = await readCreatedProps(
                tx,
                applied.items.map((i) => i.id),
            );
            return { applied, summaries, target: now.target };
        });
        if ("refusal" in written) return written.refusal;

        await invalidateItemsQueries(true);
        const { applied, summaries, target } = written.result;
        const changed: Record<string, number[]> = {
            props: summaries.map((s) => s.id),
        };
        if (applied.performers.length > 0)
            changed.marchers = applied.performers.map((m) => m.id);
        if (applied.removedMarcherIds.length > 0)
            changed.removed_props = applied.removedMarcherIds;
        if (applied.removedPerformerIds.length > 0)
            changed.removed_marchers = applied.removedPerformerIds;

        return succeed(
            tolgee.t("commands.applyPitPreset.summary", {
                equipment: summaries.length,
                performers: applied.performers.length,
            }),
            {
                target,
                changed,
                new_props: summaries,
                ...(applied.performers.length > 0
                    ? {
                          new_marchers: applied.performers.map((m) => ({
                              id: m.id,
                              drill_number: `${m.drill_prefix}${m.drill_order}`,
                              section: m.section,
                          })),
                      }
                    : {}),
            },
        );
    },
};

// ---------------------------------------------------------------------------------------------
// removeProps (internal command called after person confirmation by `remove_props`)

const propSnapshotSchema = z
    .object({
        id: idSchema("m"),
        drill_prefix: z.string(),
        drill_order: z.number().int(),
        name: z.string().nullable(),
        kind: z.enum(schema.ITEM_KINDS),
        surface_type: z.enum(schema.SURFACE_TYPES).nullable(),
        model: z.string().nullable(),
    })
    .strict();

export type ListedPropSnapshot = z.infer<typeof propSnapshotSchema>;

const removePropsParams = z
    .object({
        props: z
            .array(idSchema("m"))
            .min(1)
            .max(MAX_REMOVE_TOTAL)
            .refine((ids) => new Set(ids).size === ids.length, {
                message: "each prop once",
            }),
        expected: z.array(propSnapshotSchema).optional(),
    })
    .strict()
    // The card lists `expected`; removing anything it didn't list would skip the person's check.
    .refine(
        ({ props, expected }) =>
            expected === undefined ||
            (expected.length === props.length &&
                expected.every((s) => props.includes(s.id))),
        {
            message: "props must be exactly the listed ids",
            path: ["props"],
        },
    );

export type RemovePropsParams = z.infer<typeof removePropsParams>;

export type VerifyListedPropsResult =
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: "missing"; readonly ids: number[] }
    | {
          readonly ok: false;
          readonly reason: "changed";
          readonly ids: number[];
      };

/**
 * Verifies that every prop or piece of equipment shown on the confirmation card still exists
 * and still has the same drill number, name, kind, surface, and model.
 */
export async function verifyListedProps(
    conn: DbConnection | DbTransaction,
    expected: readonly ListedPropSnapshot[],
): Promise<VerifyListedPropsResult> {
    if (expected.length === 0) return { ok: true };
    const ids = expected.map((p) => p.id);
    const rows = await conn
        .select({
            id: schema.marchers.id,
            drill_prefix: schema.marchers.drill_prefix,
            drill_order: schema.marchers.drill_order,
            name: schema.marchers.name,
            kind: schema.items.kind,
            surface_type: schema.items.surface_type,
            model: schema.items.model,
        })
        .from(schema.items)
        .innerJoin(
            schema.marchers,
            eq(schema.items.marcher_id, schema.marchers.id),
        )
        .where(inArray(schema.marchers.id, ids))
        .all();

    const byId = new Map(rows.map((r) => [r.id, r]));
    const missing = expected.filter((s) => !byId.has(s.id)).map((s) => s.id);
    if (missing.length > 0)
        return { ok: false, reason: "missing", ids: missing };

    const changed = expected
        .filter((s) => {
            const row = byId.get(s.id)!;
            return (
                row.drill_prefix !== s.drill_prefix ||
                row.drill_order !== s.drill_order ||
                (row.name ?? null) !== s.name ||
                row.kind !== s.kind ||
                (row.surface_type ?? null) !== s.surface_type ||
                (row.model ?? null) !== s.model
            );
        })
        .map((s) => s.id);
    if (changed.length > 0)
        return { ok: false, reason: "changed", ids: changed };
    return { ok: true };
}

async function verifyRemovePropsInTransaction(
    tx: DbTransaction,
    p: RemovePropsParams,
): Promise<void> {
    if (p.expected) {
        const check = await verifyListedProps(tx, p.expected);
        if (!check.ok) {
            throw new RefusedInWrite(
                refuse(
                    check.reason === "missing" ? "not_found" : "stale_revision",
                    tolgee.t("agents.tools.removeProps.listChanged"),
                    { param: "props", ids: check.ids },
                ),
            );
        }
    }
    const rows = await tx
        .select({ id: schema.items.marcher_id })
        .from(schema.items)
        .where(inArray(schema.items.marcher_id, p.props))
        .all();
    const found = new Set(rows.map((r) => r.id));
    const missing = p.props.filter((id) => !found.has(id));
    if (missing.length > 0) {
        throw new RefusedInWrite(
            refuse("not_found", tolgee.t("agents.tools.removeProps.notFound"), {
                param: "props",
                ids: missing,
            }),
        );
    }
}

export const removePropsCommand: CommandDefinition<RemovePropsParams> = {
    id: "removeProps",
    params: removePropsParams,
    writes: true,
    stepLabel: ({ props }) =>
        tolgee.t("commands.removeProps.step", { count: props.length }),
    run: async (p, ctx): Promise<CommandResult> => {
        if (p.expected) {
            const check = await verifyListedProps(ctx.db, p.expected);
            if (!check.ok) {
                return refuse(
                    check.reason === "missing" ? "not_found" : "stale_revision",
                    tolgee.t("agents.tools.removeProps.listChanged"),
                    { param: "props", ids: check.ids },
                );
            }
        }
        if (ctx.dryRun) {
            return succeed(
                tolgee.t("commands.removeProps.summaryDryRun", {
                    count: p.props.length,
                }),
                { dryRun: true },
            );
        }

        const written = await writeStep(
            ctx,
            "removeProps",
            async (tx) => {
                await verifyRemovePropsInTransaction(tx, p);
                return await removeMarchersInTransaction({
                    tx,
                    marcherIds: new Set(p.props),
                });
            },
            { marcherParam: "props" },
        );
        if ("refusal" in written) return written.refusal;

        await invalidateItemsQueries(true);
        return succeed(
            tolgee.t("commands.removeProps.summary", {
                count: written.result.length,
            }),
            { changed: { removed_props: written.result.map((m) => m.id) } },
        );
    },
};
