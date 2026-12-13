// @vitest-environment node
import { describe, expect, it } from "vitest";
import { groupTool } from "../../group/groupTool";
import { groupAt } from "../../group/groupGeometry";
import { lineTool } from "../../line/lineTool";
import type { LineParams } from "../../line/lineGeometry";
import { liveTargets, newLayout } from "../liveBox";
import { withoutMembers, type PlacedBox } from "../placedBox";
import {
    edit,
    openTool,
    pointerMove,
    press,
    release,
} from "../../tool/toolMachine";
import type { AnyToolKind, ToolEnv } from "../../tool/toolKind";
import type { ShapeContext } from "../../types";

/**
 * Only a new fill deals a placed shape's members out again. A Line's slant or rows apart, or a
 * group's stretch, keeps everyone on their own slot (base behavior; the wider `layoutOf` of bean
 * council D5 is for whether two marks blend, not for this).
 */

const STEP = 10;
const half = STEP / 2;
const snapHalf = (v: number) => Math.round(v / half) * half;
const env: ToolEnv = {
    stepPx: STEP,
    snap: true,
    pull: true,
    constrain: false,
    gridSnap: (p) => ({ x: snapHalf(p.x), y: snapHalf(p.y) }),
    hitRadius: 3,
};
const ctx: ShapeContext = { stepPx: STEP, snapPoint: (p) => p };

/** A placed shape with marchers 1..n on slots 0..n-1, less any `holes` (marcher ids) */
function placedOf(
    kind: AnyToolKind,
    shapeKind: string,
    params: unknown,
    n: number,
    holes: readonly number[] = [],
): PlacedBox {
    const slots = kind.shape.generate(params, n, ctx);
    const recipe = {
        id: 7,
        beat: 8,
        shapeKey: 7,
        kind: shapeKind,
        kindVersion: 2,
        params: { ...(params as object), spots: n },
        orderMode: "nearest" as const,
        reverse: false,
        members: slots.map((s, i) => ({
            marcherId: i + 1,
            slot: i,
            x: s.x,
            y: s.y,
        })),
    };
    return {
        recipe: holes.length ? withoutMembers(recipe, holes) : recipe,
        kind,
        params,
        spots: n,
        endBeat: 8,
    };
}

/** A Line of 16 in Best fit, two rows of 8 */
function rowsLine(): LineParams {
    const marchers = Array.from({ length: 16 }, (_, i) => ({
        id: i + 1,
        at: { x: 300 + i * 7, y: 300 },
        drillRank: i,
    }));
    let t = openTool(lineTool, marchers);
    t = press(t, { x: 100, y: 200 }, env);
    t = pointerMove(t, { x: 180, y: 200 }, env);
    t = release(t, ctx);
    t = edit(t, lineTool.rows!.add(t.params, t.spots, "far", env), ctx);
    return t.params as LineParams;
}

const rows = lineTool.rows!;
const group = groupAt([
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 40, y: 10 },
    { x: 10, y: 30 },
]);

/** Each marcher's slot, by marcher id */
const slotsOf = (members: readonly { marcherId: number; slot: number }[]) =>
    Object.fromEntries(members.map((m) => [m.marcherId, m.slot]));

const CASES: {
    readonly key: string;
    readonly box: (holes: readonly number[]) => PlacedBox;
    readonly after: (box: PlacedBox) => unknown;
}[] = [
    {
        key: "a Line's slant",
        box: (holes) => placedOf(lineTool, "line", rowsLine(), 16, holes),
        after: (box) => rows.slant.type(box.params, 16, "3", env),
    },
    {
        key: "a Line's rows apart",
        box: (holes) => placedOf(lineTool, "line", rowsLine(), 16, holes),
        after: (box) => rows.apart.type(box.params, 16, "4", env),
    },
    {
        key: "a group stretched by a corner",
        box: (holes) => placedOf(groupTool, "group", group, 4, holes),
        after: (box) =>
            groupTool.dragHandle!(
                box.params as never,
                4,
                "se",
                { x: 70, y: 55 },
                env,
            ),
    },
];

describe("a placed shape's members through a change that keeps its fill", () => {
    for (const holes of [[], [3]] as const) {
        it.each(CASES)(
            `keep their slots through $key${holes.length ? ", with a hole" : ""}`,
            ({ box: make, after }) => {
                const box = make(holes);
                const params = after(box);
                expect(params).not.toBeNull();
                expect(params).not.toEqual(box.params);
                expect(newLayout(box, params)).toBe(false);
                const { members } = liveTargets(box, params, ctx);
                expect(slotsOf(members)).toEqual(slotsOf(box.recipe.members));
                const spots = box.kind.shape.generate(params, box.spots, ctx);
                for (const m of members) {
                    expect(m.x).toBeCloseTo(spots[m.slot]!.x, 6);
                    expect(m.y).toBeCloseTo(spots[m.slot]!.y, 6);
                }
            },
        );
    }
});
