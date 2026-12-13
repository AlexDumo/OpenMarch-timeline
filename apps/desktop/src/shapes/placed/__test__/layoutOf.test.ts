// @vitest-environment node
import { describe, expect, it } from "vitest";
import { boxTool } from "../../box/boxTool";
import { filesBox } from "../../box/boxGeometry";
import { circleTool } from "../../circle/circleTool";
import { outlineCircle } from "../../circle/circleGeometry";
import { groupTool } from "../../group/groupTool";
import { groupAt } from "../../group/groupGeometry";
import { lineTool } from "../../line/lineTool";
import type { LineParams } from "../../line/lineGeometry";
import { withMode } from "../../distribute/modes";
import { layoutStep, modeStep } from "../../command/shapeSteps";
import { flipShape, turnShape } from "../../frame/gestures";
import { DEFAULT_PIVOT } from "../../frame/frame";
import { PLACED_KINDS } from "../placedBox";
import { layoutOf } from "../liveBox";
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
 * Two marks of one shape blend (bean council D5, #355) only when their layout is the same: one
 * form turned, moved or scaled, never one form becoming another. `layoutOf` is the one definition
 * of that: a change in any number that doesn't blend (`ToolParam.blends` false: a box's size, a
 * Line's row counts, rows apart and slant, the fill and its layout, a group's interval) changes
 * it, and a turn, flip or move doesn't.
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
const free: ToolEnv = { ...env, snap: false, pull: false };
const ctx: ShapeContext = { stepPx: STEP, snapPoint: (p) => p };

const files = filesBox(4, 2 * STEP, 2 * STEP, { x: 100, y: 100 }, 0);
const outline = withMode(boxTool, files, 12, "outline", env);
const group = groupAt([
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 40, y: 10 },
    { x: 10, y: 30 },
]);

/** A line of 16 across the field in two rows: the drawn one and one behind */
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
const rowsOf = rowsLine();
const rows = lineTool.rows!;

/** Each number that doesn't blend, a shape it shows on, and that shape with the number changed */
const CHANGES: {
    readonly key: string;
    readonly kind: AnyToolKind;
    readonly n: number;
    readonly before: unknown;
    readonly after: () => unknown;
}[] = [
    {
        key: "box size, filled as Files",
        kind: boxTool,
        n: 12,
        before: files,
        after: () =>
            boxTool.params
                .find((p) => p.key === "size")!
                .type(files, 12, "6", env),
    },
    {
        key: "box size, in Outline",
        kind: boxTool,
        n: 12,
        before: outline,
        after: () =>
            boxTool.params
                .find((p) => p.key === "size")!
                .type(outline, 12, "4", env),
    },
    {
        key: "the fill (mode)",
        kind: boxTool,
        n: 12,
        before: files,
        after: () => modeStep(boxTool)!.type(files, 12, "outline", env),
    },
    {
        key: "the fill of a circle (mode)",
        kind: circleTool,
        n: 12,
        before: outlineCircle({ x: 0, y: 0 }, 20, 0),
        after: () =>
            modeStep(circleTool)!.type(
                outlineCircle({ x: 0, y: 0 }, 20, 0),
                12,
                "spread",
                env,
            ),
    },
    {
        key: "the layout",
        kind: boxTool,
        n: 12,
        before: files,
        after: () => layoutStep(boxTool)!.type(files, 12, "stagger", env),
    },
    {
        key: "an outline's odd spot",
        kind: boxTool,
        n: 13,
        before: withMode(boxTool, files, 13, "outline", env),
        after: () => {
            const p = withMode(boxTool, files, 13, "outline", env) as {
                distribution: object;
            };
            return {
                ...p,
                distribution: {
                    mode: "outline",
                    oddGap: { side: "left", at: null, style: "gap" },
                },
            };
        },
    },
    {
        key: "a group's interval",
        kind: groupTool,
        n: 4,
        before: group,
        after: () =>
            groupTool.params
                .find((p) => p.key === "interval")!
                .type(group, 4, "3", env),
    },
    {
        key: "a row's count",
        kind: lineTool,
        n: 16,
        before: rowsOf,
        after: () => rows.count(0).stepper!.by(rowsOf, 16, 1, env),
    },
    {
        key: "rows apart",
        kind: lineTool,
        n: 16,
        before: rowsOf,
        after: () => rows.apart.type(rowsOf, 16, "4", env),
    },
    {
        key: "rows' slant",
        kind: lineTool,
        n: 16,
        before: rowsOf,
        after: () => rows.slant.type(rowsOf, 16, "1", env),
    },
];

describe("layoutOf", () => {
    it.each(CHANGES)("changes with $key", ({ kind, n, before, after }) => {
        const changed = after();
        expect(changed).not.toBeNull();
        expect(changed).not.toEqual(before);
        expect(layoutOf(kind, changed, n)).not.toBe(layoutOf(kind, before, n));
    });

    it.each(CHANGES)(
        "stays the same for $key's shape turned, flipped or moved",
        ({ kind, n, before }) => {
            const was = layoutOf(kind, before, n);
            for (const turn of [Math.PI / 2, Math.PI, 0.37]) {
                const turned = turnShape(
                    kind,
                    before,
                    n,
                    turn,
                    DEFAULT_PIVOT,
                    free,
                );
                expect(layoutOf(kind, turned, n), `${turn}`).toBe(was);
                for (const axis of ["across", "deep"] as const) {
                    const flipped = flipShape(
                        kind,
                        turned,
                        n,
                        axis,
                        DEFAULT_PIVOT,
                        free,
                    );
                    expect(layoutOf(kind, flipped, n), `${turn} ${axis}`).toBe(
                        was,
                    );
                }
            }
            const moved = kind.move(before, n, { x: 35, y: -20 }, free);
            expect(layoutOf(kind, moved, n)).toBe(was);
        },
    );

    it("covers every number that doesn't blend", () => {
        // A new one fails here until a change of it is added above
        const fixed = new Set<string>();
        for (const kind of PLACED_KINDS) {
            for (const p of kind.params) if (!p.blends) fixed.add(p.key);
            if (kind.rows) {
                fixed.add(kind.rows.count(0).key.replace(/\d+$/, ""));
                for (const p of [kind.rows.apart, kind.rows.slant])
                    if (!p.blends) fixed.add(p.key);
            }
            for (const step of [modeStep(kind), layoutStep(kind)])
                if (step && !step.blends) fixed.add(step.key);
        }
        expect([...fixed].sort()).toEqual(
            [
                "interval",
                "layout",
                "mode",
                "rowCount",
                "rowsApart",
                "rowsSlant",
                "size",
            ].sort(),
        );
        expect(rows.count(0).blends).toBe(false);
    });
});
