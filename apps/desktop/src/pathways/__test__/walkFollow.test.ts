import { describe, expect, it } from "vitest";
import type { MoveRoute } from "@/db-functions/timelineRoutes";
import { walkFollowOf } from "../pathTarget";
import { outlineCircle } from "@/shapes/circle/circleGeometry";
import type { PlacedRecipe } from "@/shapes/placed/placedBox";
import {
    walkFollowText,
    walkFollowTip,
    walkShapeName,
} from "../WalkFollowLabel";
import { unlinkBlock, walkRoutesOf } from "../useUnlinkFromShape";
import type { PathTarget } from "../pathTarget";

/**
 * The link's label and Unlink from shape (bean council D6, P6; #1208): which walk a path is, what
 * the label says, and when Unlink can act.
 */

/** A route walking round shape 7 from count `start`, optionally one part of a walk cut in two */
const route = (
    routeId: number,
    start: number,
    end: number,
    part?: { from: number; to: number; of: number },
): MoveRoute =>
    ({
        routeId,
        laneId: routeId,
        transitionId: routeId,
        slot: 0,
        timelineId: routeId,
        marcherId: 1,
        start,
        end,
        offset: null,
        adjust: null,
        geometry: { v: 1, from: [0, 0], to: [0, 0], points: [] },
        laneCount: 1,
        detachedFrom: null,
        exact: true,
        walkLink: JSON.stringify({
            v: 1,
            shapeKey: 7,
            role: "walk",
            spots: 3,
            ...(part ? { part } : {}),
        }),
    }) as MoveRoute;

describe("The walk a path is", () => {
    it("a whole walk starts where its move does", () => {
        expect(walkFollowOf(route(1, 16, 24), [])).toEqual({
            shapeKey: 7,
            start: 16,
        });
    });

    it("a later part of a walk cut in two starts where its first part does", () => {
        const first = route(1, 16, 18, { from: 0, to: 960, of: 3840 });
        const second = route(2, 18, 24, { from: 960, to: 3840, of: 3840 });
        expect(walkFollowOf(second, [first, second])).toEqual({
            shapeKey: 7,
            start: 16,
        });
        // Its first part not linked any more: no walk to name
        expect(walkFollowOf(second, [second])).toBeNull();
    });

    it("a route with no walk link is none", () => {
        const { walkLink: _, ...plain } = route(1, 16, 24);
        expect(walkFollowOf(plain as MoveRoute, [])).toBeNull();
    });
});

describe("The label's tip", () => {
    it("says what a walk round the shape is, or a line's trail onto it", () => {
        expect(walkFollowTip({ shapeKey: 7, start: 16 })).toMatch(
            /walks round the shape/,
        );
        const onto = walkFollowTip({ shapeKey: 7, start: 16, onto: true });
        expect(onto).toMatch(/trail/);
        expect(onto).not.toMatch(/walks round/);
    });
});

describe("The label", () => {
    const mark = (
        shapeKey: number,
        beat: number,
        kind: string,
        kindVersion: number,
        params: unknown,
    ) =>
        ({
            id: shapeKey * 100 + beat,
            shapeKey,
            beat,
            kind,
            kindVersion,
            params,
            members: [],
        }) as unknown as PlacedRecipe;
    const straight = {
        points: [
            { x: 0, y: 0, tension: 0 },
            { x: 100, y: 0, tension: 0 },
        ],
        spacing: { mode: "fit" },
    };
    const curved = {
        ...straight,
        points: [{ x: 0, y: 0, tension: 0, bend: 90 }, straight.points[1]],
    };
    const recipes = [
        mark(7, 8, "line", 2, straight),
        mark(7, 16, "circle", 2, outlineCircle({ x: 0, y: 0 }, 24, 0)),
        mark(9, 16, "line", 2, curved),
        mark(11, 16, "spiral", 1, { center: { x: 0, y: 0 } }),
    ];

    it("names the shape's kind at the walk's start as the field's label does", () => {
        expect(walkShapeName(recipes, 7, 16)).toBe("Circle");
        expect(walkShapeName(recipes, 7, 12)).toBe("Line");
        // A Line drawn with curves is a Curve, as the field names it
        expect(walkShapeName(recipes, 9, 16)).toBe("Curve");
        // No mark yet, or a kind this app doesn't read: no name
        expect(walkShapeName(recipes, 9, 12)).toBeNull();
        expect(walkShapeName(recipes, 11, 16)).toBeNull();
    });

    it("says the page in Basic and the count in Expert", () => {
        expect(walkFollowText("Circle", { page: "14" })).toBe(
            "Follows Circle (page 14)",
        );
        expect(walkFollowText("Box", { count: 37 })).toBe(
            "Follows Box (count 37)",
        );
        expect(walkFollowText(null, { count: 37 })).toBe(
            "Follows Shape (count 37)",
        );
    });
});

describe("Unlink from shape", () => {
    const walking = { routeId: 4, walk: { shapeKey: 7, start: 16 } };
    const target = (t: Partial<PathTarget>) => ({ target: t as PathTarget });

    it("takes the shown path's walk, or each selected marcher's", () => {
        expect(walkRoutesOf(target(walking), [])).toEqual([4]);
        expect(walkRoutesOf(target({ routeId: 4 }), [])).toEqual([]);
        expect(
            walkRoutesOf(null, [
                target(walking),
                target({ routeId: 5 }),
                target({ ...walking, routeId: 6 }),
            ]),
        ).toEqual([4, 6]);
    });

    it("is greyed out while playing, while drawing, and with no walk shown", () => {
        const idle = { isPlaying: false, drawing: false };
        expect(unlinkBlock(idle, [4])).toBeNull();
        expect(unlinkBlock({ ...idle, isPlaying: true }, [4])).toBe("playing");
        expect(unlinkBlock({ ...idle, drawing: true }, [4])).toBe("drawing");
        expect(unlinkBlock(idle, [])).toBe("noWalk");
    });
});
