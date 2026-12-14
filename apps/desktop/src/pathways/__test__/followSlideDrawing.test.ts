// @vitest-environment node
import { describe, expect, it } from "vitest";
import { circleSpots, outlineCircle } from "@/shapes/circle/circleGeometry";
import { circleTool } from "@/shapes/circle/circleTool";
import { loopTrack, slideGrab } from "@/shapes/geometry/loopSlide";
import type { PathTarget } from "../pathTarget";
import type { PathSession } from "../pathPenStore";
import { drawingOf } from "../pathPenMode";
import {
    nearestMember,
    slidePositions,
    type FollowSlide,
} from "../followSlide";

/**
 * The slide's preview (bean council D7, P7, review item 5), in the Follow tool's look: the loop lit
 * as the path line worked on, and while dragging, a ring on every start spot (where everyone set
 * off reads though another marcher stands there now) and the held member's own ring on its start
 * and on it as it goes.
 */

const N = 12;
const circleParams = outlineCircle({ x: 400, y: 300 }, 24, 0);
const loop = circleTool.loop!(circleParams, N)!;
const starts = circleSpots(circleParams, N);
const members = starts.map((at, i) => ({ marcherId: 100 + i, slot: i, at }));

function slideOf(spots: number, held: number | null): FollowSlide {
    return {
        shapeKey: 1,
        name: "Circle",
        target: { kind: "range", start: 16, end: 32 },
        base: {
            start: 16,
            end: 32,
            loop,
            n: N,
            members,
            shapeKey: 1,
            stored: 0,
            offSpot: [],
            inLine: [],
        },
        track: loopTrack(loop)!,
        spots,
        grab: held === null ? null : { ...slideGrab(0, 0), last: spots },
        grabbed: held,
        openedFor: "",
    };
}

function sessionOf(slide: FollowSlide): PathSession {
    return {
        phase: "drawing",
        target: { marcherId: 100 } as PathTarget,
        drill: "1",
        points: [],
        pointer: { x: 400, y: 330 },
        selected: null,
        dragging: null,
        object: false,
        slide,
    };
}

describe("the slide's drawing", () => {
    it("lights the loop as a path line, closed, before a grab", () => {
        const drawing = drawingOf(sessionOf(slideOf(0, null)), [])!;
        expect(drawing.pathLine).toBe("edited");
        expect(drawing.openOutline).toBe(true);
        expect(drawing.outline!.at(-1)).toEqual(drawing.outline![0]);
        // Every member pulses, asking to be grabbed
        expect(drawing.memberRings).toHaveLength(N);
        expect(drawing.memberRings!.every((r) => r.pulse)).toBe(true);
    });

    it("while dragging, rings every start spot and the held member on its start and where it is", () => {
        const slide = slideOf(3, 100);
        const drawing = drawingOf(sessionOf(slide), [])!;
        expect(drawing.pathLine).toBe("edited");
        expect(drawing.openOutline).toBe(true);
        const rings = drawing.memberRings!;
        // One on each start spot, and one more on the held member as it goes
        expect(rings).toHaveLength(N + 1);
        expect(rings.filter((r) => r.kind === "group")).toHaveLength(N - 1);
        const own = rings.filter((r) => r.kind === "own");
        expect(own.map((r) => r.marcherId)).toEqual([100, 100]);
        expect(own[0]!.at).toEqual(starts[0]);
        expect(own[1]!.at).toEqual(slidePositions(slide)[0]);
        expect(own[1]!.at).not.toEqual(starts[0]);
        expect(rings.some((r) => r.pulse)).toBe(false);
        // The start ghosts, inside the start rings
        expect(drawing.rings).toEqual(starts);
        expect(drawing.ringIds).toEqual(members.map((m) => m.marcherId));
        expect(drawing.tip?.text).toBe("3 spots");
    });

    it("writes a slide the other way round with a minus sign, laps and all", () => {
        expect(drawingOf(sessionOf(slideOf(-2, 100)), [])!.tip?.text).toBe(
            "\u22122 spots",
        );
        expect(drawingOf(sessionOf(slideOf(-15, 100)), [])!.tip?.text).toBe(
            "\u221215 spots · 1 lap",
        );
        expect(drawingOf(sessionOf(slideOf(-1, 100)), [])!.tip?.text).toBe(
            "\u22121 spot",
        );
    });

    it("a press on the loop holds the member standing nearest round it", () => {
        expect(nearestMember(slideOf(0, null), 4.4)).toBe(104);
        // Slid 3, slot 1's member stands on slot 4
        expect(nearestMember(slideOf(3, null), 4.4)).toBe(101);
        // Round past the last spot, back to the first
        expect(nearestMember(slideOf(0, null), 11.8)).toBe(100);
    });
});
