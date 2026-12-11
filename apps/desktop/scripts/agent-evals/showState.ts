import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Direct SQLite + config.json reader for real-model eval checkers.
 * Checkers grade the persisted show state rather than the model's transcript.
 */

export interface FieldMetrics {
    readonly centerX: number;
    readonly frontY: number;
    readonly pixelsPerStep: number;
}

export interface StepPoint {
    readonly x: number;
    readonly y: number;
    readonly xSteps: number;
    readonly ySteps: number;
}

export interface PageState {
    readonly id: number;
    readonly order: number;
    readonly startBeatId: number;
    readonly startBeatPos: number;
    readonly counts: number;
    /** Spec beat position where this page ends (1 for Home/page 0). */
    readonly endBeatPos: number;
}

export interface BeatState {
    readonly id: number;
    readonly position: number;
    readonly duration: number;
}

export interface MarcherState {
    readonly id: number;
    readonly section: string;
    readonly drillPrefix: string;
    readonly drillOrder: number;
    readonly drillNumber: string;
    readonly homeX: number;
    readonly homeY: number;
}

export interface CueState {
    readonly id: number;
    readonly type: string;
    readonly value: string;
    readonly settings: Record<string, unknown>;
    readonly beatId: number;
    readonly beatPosition: number;
    readonly length: number | null;
    readonly transition: number | null;
    readonly marcherIds: readonly number[];
}

export interface RoutePointState {
    readonly xSteps: number;
    readonly ySteps: number;
    readonly tension: number;
}

export interface RouteState {
    readonly routeId: number;
    readonly marcherIds: readonly number[];
    readonly startBeat: number;
    readonly endBeat: number;
    readonly points: readonly RoutePointState[];
}

export interface HeldMarkState {
    readonly marcherId: number;
    readonly startBeat: number;
    readonly endBeat: number;
    readonly style: string | null;
}

export interface ShapeRecipeState {
    readonly id: number;
    readonly kind: string;
    readonly timelineId: number | null;
    readonly marcherIds: readonly number[];
}

export interface ShowState {
    readonly field: FieldMetrics;
    readonly beats: readonly BeatState[];
    readonly pages: readonly PageState[];
    readonly marchers: readonly MarcherState[];
    readonly cues: readonly CueState[];
    readonly routes: readonly RouteState[];
    readonly heldMarks: readonly HeldMarkState[];
    readonly shapeRecipes: readonly ShapeRecipeState[];
    readonly appSettings: Readonly<Record<string, unknown>>;
    positionsAtPage(pageOrder: number): Map<number, StepPoint>;
}

const PIXELS_PER_INCH = 0.5;

function toStepPoint(field: FieldMetrics, x: number, y: number): StepPoint {
    return {
        x,
        y,
        xSteps: (x - field.centerX) / field.pixelsPerStep,
        ySteps: (field.frontY - y) / field.pixelsPerStep,
    };
}

function readAppSettings(userDataDir?: string): Record<string, unknown> {
    if (!userDataDir) return {};
    const configPath = path.join(userDataDir, "config.json");
    if (!fs.existsSync(configPath)) return {};
    try {
        const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as unknown;
        return raw && typeof raw === "object" && !Array.isArray(raw)
            ? (raw as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

function readFieldMetrics(db: DatabaseSync): FieldMetrics {
    const fpRow = db
        .prepare("SELECT json_data FROM field_properties WHERE id = 1")
        .get() as { json_data: string } | undefined;
    if (!fpRow) {
        throw new Error("field_properties row id=1 missing");
    }
    const fp = JSON.parse(fpRow.json_data) as {
        centerFrontPoint: { xPixels: number; yPixels: number };
        stepSizeInches: number;
    };
    return {
        centerX: fp.centerFrontPoint.xPixels,
        frontY: fp.centerFrontPoint.yPixels,
        pixelsPerStep: fp.stepSizeInches * PIXELS_PER_INCH,
    };
}

function readPages(db: DatabaseSync): PageState[] {
    const utilityRow = db
        .prepare("SELECT last_page_counts FROM utility WHERE id = 0")
        .get() as { last_page_counts: number } | undefined;
    const lastPageCounts = utilityRow?.last_page_counts ?? 8;

    const rawPages = db
        .prepare(
            `SELECT p.id, p.start_beat AS startBeatId, b.position AS startBeatPos
             FROM pages p
             JOIN beats b ON b.id = p.start_beat
             ORDER BY b.position ASC`,
        )
        .all() as unknown as {
        id: number;
        startBeatId: number;
        startBeatPos: number;
    }[];

    return rawPages.map((p, index) => {
        if (index === 0) {
            return {
                id: p.id,
                order: 0,
                startBeatId: p.startBeatId,
                startBeatPos: p.startBeatPos,
                counts: 0,
                endBeatPos: 1,
            };
        }
        const next = rawPages[index + 1];
        const counts = next
            ? next.startBeatPos - p.startBeatPos
            : lastPageCounts;
        return {
            id: p.id,
            order: index,
            startBeatId: p.startBeatId,
            startBeatPos: p.startBeatPos,
            counts,
            endBeatPos: p.startBeatPos + counts,
        };
    });
}

function readCues(db: DatabaseSync): CueState[] {
    const rawCues = db
        .prepare(
            `SELECT c.id, c.type, c.value, c.settings_json AS settingsJson,
                    c.beat_id AS beatId, b.position AS beatPosition,
                    c.length, c.transition
             FROM cues c
             JOIN beats b ON b.id = c.beat_id
             ORDER BY b.position ASC, c.id ASC`,
        )
        .all() as unknown as {
        id: number;
        type: string;
        value: string;
        settingsJson: string;
        beatId: number;
        beatPosition: number;
        length: number | null;
        transition: number | null;
    }[];

    const cueMembers = db
        .prepare(
            "SELECT cue_id AS cueId, marcher_id AS marcherId FROM cue_marchers ORDER BY marcher_id ASC",
        )
        .all() as unknown as { cueId: number; marcherId: number }[];

    const membersByCue = new Map<number, number[]>();
    for (const row of cueMembers) {
        const list = membersByCue.get(row.cueId) ?? [];
        list.push(row.marcherId);
        membersByCue.set(row.cueId, list);
    }

    return rawCues.map((c) => ({
        id: c.id,
        type: c.type,
        value: c.value,
        settings: JSON.parse(c.settingsJson) as Record<string, unknown>,
        beatId: c.beatId,
        beatPosition: c.beatPosition,
        length: c.length,
        transition: c.transition,
        marcherIds: membersByCue.get(c.id) ?? [],
    }));
}

function readRoutes(db: DatabaseSync, field: FieldMetrics): RouteState[] {
    const routeRows = db
        .prepare(
            `SELECT r.id AS routeId, r.geometry AS geometry,
                    l.transition_id AS transitionId,
                    a.marcher_id AS marcherId,
                    t.start_beat AS startBeat,
                    t.end_beat AS endBeat
             FROM timeline_routes r
             JOIN timeline_lanes l ON l.route_id = r.id
             JOIN timeline_transitions t ON t.id = l.transition_id
             JOIN timeline_assignments a
               ON a.transition_id = l.transition_id
              AND a.slot_index = l.slot_index
             ORDER BY r.id ASC, a.marcher_id ASC`,
        )
        .all() as unknown as {
        routeId: number;
        geometry: string;
        transitionId: number;
        marcherId: number;
        startBeat: number;
        endBeat: number;
    }[];

    const routesById = new Map<
        number,
        {
            marcherIds: Set<number>;
            startBeat: number;
            endBeat: number;
            points: RoutePointState[];
        }
    >();
    for (const row of routeRows) {
        let entry = routesById.get(row.routeId);
        if (!entry) {
            const geom = JSON.parse(row.geometry) as {
                points?: { at: [number, number]; tension?: number }[];
            };
            const points = (geom.points ?? []).map((pt) => {
                const converted = toStepPoint(field, pt.at[0], pt.at[1]);
                return {
                    xSteps: converted.xSteps,
                    ySteps: converted.ySteps,
                    tension: pt.tension ?? 0,
                };
            });
            entry = {
                marcherIds: new Set<number>(),
                startBeat: row.startBeat,
                endBeat: row.endBeat,
                points,
            };
            routesById.set(row.routeId, entry);
        }
        entry.marcherIds.add(row.marcherId);
    }
    return [...routesById.entries()].map(([routeId, data]) => ({
        routeId,
        marcherIds: [...data.marcherIds].sort((a, b) => a - b),
        startBeat: data.startBeat,
        endBeat: data.endBeat,
        points: data.points,
    }));
}

function readShapeRecipes(db: DatabaseSync): ShapeRecipeState[] {
    const recipeRows = db
        .prepare(
            `SELECT id, kind, timeline_id AS timelineId
             FROM timeline_shape_recipes
             ORDER BY id ASC`,
        )
        .all() as unknown as {
        id: number;
        kind: string;
        timelineId: number | null;
    }[];
    const recipeMemberRows = db
        .prepare(
            `SELECT recipe_id AS recipeId, marcher_id AS marcherId
             FROM timeline_shape_recipe_marchers
             ORDER BY marcher_id ASC`,
        )
        .all() as unknown as { recipeId: number; marcherId: number }[];
    const membersByRecipe = new Map<number, number[]>();
    for (const row of recipeMemberRows) {
        const list = membersByRecipe.get(row.recipeId) ?? [];
        list.push(row.marcherId);
        membersByRecipe.set(row.recipeId, list);
    }
    return recipeRows.map((r) => ({
        id: r.id,
        kind: r.kind,
        timelineId: r.timelineId,
        marcherIds: membersByRecipe.get(r.id) ?? [],
    }));
}

function buildPositionsLookup(
    db: DatabaseSync,
    field: FieldMetrics,
    pages: readonly PageState[],
    marchers: readonly MarcherState[],
): (pageOrder: number) => Map<number, StepPoint> {
    const assignments = db
        .prepare(
            `SELECT a.marcher_id AS marcherId,
                    a.start_beat AS startBeat,
                    a.end_beat AS endBeat,
                    d.x AS x,
                    d.y AS y
             FROM timeline_assignments a
             JOIN timeline_slot_destinations d
               ON d.transition_id = a.transition_id
              AND d.slot_index = a.slot_index
             ORDER BY a.end_beat ASC, a.start_beat ASC`,
        )
        .all() as unknown as {
        marcherId: number;
        startBeat: number;
        endBeat: number;
        x: number;
        y: number;
    }[];

    const assignmentsByMarcher = new Map<number, typeof assignments>();
    for (const row of assignments) {
        const list = assignmentsByMarcher.get(row.marcherId) ?? [];
        list.push(row);
        assignmentsByMarcher.set(row.marcherId, list);
    }

    return (pageOrder: number): Map<number, StepPoint> => {
        const result = new Map<number, StepPoint>();
        const page = pages[pageOrder];
        if (!page) return result;
        for (const m of marchers) {
            if (pageOrder === 0) {
                result.set(m.id, toStepPoint(field, m.homeX, m.homeY));
                continue;
            }
            const endBeat = page.endBeatPos;
            const list = assignmentsByMarcher.get(m.id) ?? [];
            let posX = m.homeX;
            let posY = m.homeY;
            for (const a of list) {
                if (a.endBeat <= endBeat) {
                    posX = a.x;
                    posY = a.y;
                }
            }
            result.set(m.id, toStepPoint(field, posX, posY));
        }
        return result;
    };
}

export function readShowState(
    databasePath: string,
    userDataDir?: string,
): ShowState {
    const db = new DatabaseSync(databasePath, { readOnly: true });
    try {
        const field = readFieldMetrics(db);
        const beats = db
            .prepare(
                "SELECT id, position, duration FROM beats ORDER BY position ASC",
            )
            .all() as unknown as BeatState[];
        const pages = readPages(db);
        const marchers = (
            db
                .prepare(
                    `SELECT id, section, drill_prefix AS drillPrefix, drill_order AS drillOrder,
                            home_x AS homeX, home_y AS homeY
                     FROM marchers
                     WHERE type = 'marcher'
                     ORDER BY id ASC`,
                )
                .all() as unknown as Omit<MarcherState, "drillNumber">[]
        ).map((m) => ({
            ...m,
            drillNumber: `${m.drillPrefix}${m.drillOrder}`,
        }));

        return {
            field,
            beats,
            pages,
            marchers,
            cues: readCues(db),
            routes: readRoutes(db, field),
            heldMarks: db
                .prepare(
                    `SELECT marcher_id AS marcherId, start_beat AS startBeat,
                            end_beat AS endBeat, style
                     FROM timeline_held_marks
                     ORDER BY marcher_id ASC, start_beat ASC`,
                )
                .all() as unknown as HeldMarkState[],
            shapeRecipes: readShapeRecipes(db),
            appSettings: readAppSettings(userDataDir),
            positionsAtPage: buildPositionsLookup(db, field, pages, marchers),
        };
    } finally {
        db.close();
    }
}
