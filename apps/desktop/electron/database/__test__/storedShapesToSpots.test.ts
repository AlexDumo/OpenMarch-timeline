// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
    convertStoredShapesToSpots,
    sampleStoredShape,
    storedShapesPending,
    type StoredShape,
} from "../storedShapesToSpots";

/**
 * Stored shapes become plain end spots (ADR 0012 §8.8, fork #505): the sampler gives each slot the
 * spot the resolver gave it (R-13), and the conversion writes those spots before migration 0033
 * drops `timeline_shapes` and `dest_shape_id`.
 */

type XY = readonly [number, number];

const near = (actual: readonly XY[], expected: readonly XY[]) => {
    expect(actual).toHaveLength(expected.length);
    actual.forEach((p, i) => {
        expect(p[0]).toBeCloseTo(expected[i]![0], 9);
        expect(p[1]).toBeCloseTo(expected[i]![1], 9);
    });
};

const LINE: StoredShape = {
    kind: "line",
    geometry: {
        points: [
            [0, 0],
            [10, 0],
        ],
    },
};

describe("sampleStoredShape (R-13)", () => {
    it("samples a line evenly, end to end", () => {
        expect(sampleStoredShape(LINE, 3)).toEqual([
            [0, 0],
            [5, 0],
            [10, 0],
        ]);
        expect(sampleStoredShape(LINE, 1)).toEqual([[0, 0]]);
    });

    it("fills a block row by row", () => {
        expect(
            sampleStoredShape(
                {
                    kind: "block",
                    geometry: {
                        origin: [0, 0],
                        rows: 2,
                        cols: 2,
                        spacing: [2, 3],
                    },
                },
                3,
            ),
        ).toEqual([
            [0, 0],
            [2, 0],
            [0, 3],
        ]);
    });

    it("spaces a circle's slots around it from the start angle", () => {
        near(
            sampleStoredShape(
                {
                    kind: "circle",
                    geometry: {
                        center: [0, 0],
                        radius: 10,
                        start_angle: 0,
                        clockwise: false,
                    },
                },
                4,
            ),
            [
                [10, 0],
                [0, 10],
                [-10, 0],
                [0, -10],
            ],
        );
    });

    it("walks a box's outline from its origin, wrapping around", () => {
        near(
            sampleStoredShape(
                {
                    kind: "box",
                    geometry: { origin: [0, 0], width: 4, height: 2 },
                },
                3,
            ),
            [
                [0, 0],
                [4, 0],
                [2, 2],
            ],
        );
    });

    it("refuses a kind it doesn't know", () => {
        expect(() =>
            sampleStoredShape({ kind: "star", geometry: {} }, 2),
        ).toThrow(/star/);
    });
});

/** The tables the conversion reads, as they were before migration 0033. */
const fileWithShapes = () => {
    const db = new DatabaseSync(":memory:");
    db.exec(`
        CREATE TABLE timeline_shapes (id integer PRIMARY KEY, kind text, geometry text);
        CREATE TABLE timeline_transitions (
            id integer PRIMARY KEY,
            dest_shape_id integer,
            path_style text NOT NULL DEFAULT 'direct',
            path_params text,
            route_id integer,
            slot_count integer NOT NULL,
            CONSTRAINT "timeline_transitions_ftl_shape_check" CHECK(dest_shape_id IS NOT NULL OR route_id IS NOT NULL OR path_style <> 'follow_the_leader')
        );
        CREATE TABLE timeline_slot_destinations (
            id integer PRIMARY KEY,
            transition_id integer NOT NULL,
            slot_index integer NOT NULL,
            x real NOT NULL,
            y real NOT NULL
        );
    `);
    db.prepare(
        "INSERT INTO timeline_shapes (id, kind, geometry) VALUES (1, 'line', ?)",
    ).run(JSON.stringify(LINE.geometry));
    return db;
};

const spotsOf = (db: DatabaseSync, transitionId: number) =>
    (
        db
            .prepare(
                "SELECT x, y FROM timeline_slot_destinations WHERE transition_id = ? ORDER BY slot_index",
            )
            .all(transitionId) as { x: number; y: number }[]
    ).map((r): XY => [r.x, r.y]);

describe("convertStoredShapesToSpots", () => {
    it("writes each slot's spot, clears the link, and leaves other moves alone", () => {
        const db = fileWithShapes();
        db.exec(`
            INSERT INTO timeline_transitions (id, dest_shape_id, slot_count) VALUES (1, 1, 3);
            INSERT INTO timeline_transitions (id, dest_shape_id, slot_count) VALUES (2, NULL, 1);
            INSERT INTO timeline_slot_destinations (transition_id, slot_index, x, y)
                VALUES (2, 0, 7, 7);
        `);
        expect(storedShapesPending(db)).toBe(true);

        const done = convertStoredShapesToSpots(db);

        expect(done).toEqual({ transitions: [1], followToDirect: [] });
        expect(spotsOf(db, 1)).toEqual([
            [0, 0],
            [5, 0],
            [10, 0],
        ]);
        expect(spotsOf(db, 2)).toEqual([[7, 7]]);
        expect(
            db
                .prepare(
                    "SELECT count(*) AS n FROM timeline_transitions WHERE dest_shape_id IS NOT NULL",
                )
                .get(),
        ).toEqual({ n: 0 });
        expect(storedShapesPending(db)).toBe(false);
        // Running it again changes nothing
        expect(convertStoredShapesToSpots(db)).toEqual({
            transitions: [],
            followToDirect: [],
        });
        db.close();
    });

    it("turns a follow-the-leader move with no trail direct, and keeps one with a trail", () => {
        const db = fileWithShapes();
        db.exec(`
            INSERT INTO timeline_transitions (id, dest_shape_id, path_style, path_params, slot_count)
                VALUES (1, 1, 'follow_the_leader', '{"waypoints":[]}', 2);
            INSERT INTO timeline_transitions (id, dest_shape_id, path_style, path_params, route_id, slot_count)
                VALUES (2, 1, 'follow_the_leader', '{"waypoints":[]}', 5, 2);
        `);

        const done = convertStoredShapesToSpots(db);

        expect(done).toEqual({ transitions: [1, 2], followToDirect: [1] });
        expect(
            db
                .prepare(
                    "SELECT id, path_style, path_params FROM timeline_transitions ORDER BY id",
                )
                .all(),
        ).toEqual([
            { id: 1, path_style: "direct", path_params: null },
            {
                id: 2,
                path_style: "follow_the_leader",
                path_params: '{"waypoints":[]}',
            },
        ]);
        db.close();
    });

    it("does nothing to a file that has no stored-shape column", () => {
        const db = new DatabaseSync(":memory:");
        db.exec(
            "CREATE TABLE timeline_transitions (id integer PRIMARY KEY, slot_count integer)",
        );
        expect(storedShapesPending(db)).toBe(false);
        expect(convertStoredShapesToSpots(db)).toEqual({
            transitions: [],
            followToDirect: [],
        });
        db.close();
    });
});
