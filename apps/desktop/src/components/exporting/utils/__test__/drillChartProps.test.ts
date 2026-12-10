import { describe, expect, it } from "vitest";
import type { GeometryChange } from "@openmarch/core";
import {
    generateMarchers,
    generateTimingObjects,
} from "@/__mocks__/generators";
import FieldPropertiesTemplates from "@/global/classes/FieldProperties.templates";
import { PIXELS_PER_METER } from "@/items/itemOutlines";
import type { PropTurnAt } from "@/items/propTurns";
import { pageEndBeat } from "@/timeline/pageEndBeat";
import { drillChartProps, type DrillChartItems } from "../drillChartProps";
import { generateDrillChartExportSVGs } from "../svg-generator";
import { pagePositionMapFromRows } from "../exportPagePositions";
import { generatePagePositions } from "../../__test__/pagePositions";

/** Prop 10, a 4 × 2 m rectangle made on beat 0 */
const change = (patch: Partial<GeometryChange> = {}): GeometryChange => ({
    beat: 0,
    outlineType: "rectangle",
    width: 4,
    depth: 2,
    height: 0,
    rotation: 0,
    customOutline: null,
    transitionLength: 1,
    rollsOut: false,
    leadingEdge: null,
    ...patch,
});

const items = (
    patch: Partial<DrillChartItems["data"]> = {},
    labels: ReadonlyMap<number, string> = new Map(),
): DrillChartItems => ({
    data: {
        itemIds: new Set([10]),
        changes: new Map([[10, [change()]]]),
        hidden: new Set(),
        ...patch,
    },
    labels,
});

const positions = { 10: { x: 100, y: 50 } };
const same = <T>(point: T) => point;

const span = (points: readonly { x: number; y: number }[]) => ({
    width:
        Math.max(...points.map((p) => p.x)) -
        Math.min(...points.map((p) => p.x)),
    depth:
        Math.max(...points.map((p) => p.y)) -
        Math.min(...points.map((p) => p.y)),
});

describe("drillChartProps (#1589)", () => {
    it("draws a prop's Outline at its size, around where the page has it", () => {
        const [prop] = drillChartProps({
            items: items(),
            positions,
            beat: 1,
            seen: same,
            offField: () => false,
        });
        expect(prop!.marcherId).toBe(10);
        expect(prop!.closed).toBe(true);
        expect(prop!.center).toEqual({ x: 100, y: 50 });
        const { width, depth } = span(prop!.points);
        expect(width).toBeCloseTo(4 * PIXELS_PER_METER);
        expect(depth).toBeCloseTo(2 * PIXELS_PER_METER);
    });

    it("turns a prop by its Facing", () => {
        const turnAt = Object.assign(() => -90, {}) as PropTurnAt;
        const [prop] = drillChartProps({
            items: items({ turns: new Map([[10, turnAt]]) }),
            positions,
            beat: 1,
            seen: same,
            offField: () => false,
        });
        const { width, depth } = span(prop!.points);
        expect(width).toBeCloseTo(2 * PIXELS_PER_METER);
        expect(depth).toBeCloseTo(4 * PIXELS_PER_METER);
    });

    it("leaves out a prop that's hidden, off the field or has no position on the page", () => {
        const at = (data: Partial<DrillChartItems["data"]>, off = false) =>
            drillChartProps({
                items: items(data),
                positions,
                beat: 1,
                seen: same,
                offField: () => off,
            });
        expect(at({ hidden: new Set([10]) })).toEqual([]);
        expect(at({}, true)).toEqual([]);
        expect(
            drillChartProps({
                items: items(),
                positions: {},
                beat: 1,
                seen: same,
                offField: () => false,
            }),
        ).toEqual([]);
    });

    it("draws every corner and the label's spot as the chart's side sees them", () => {
        const turned = (p: { x: number; y: number }) => ({
            x: 1000 - p.x,
            y: 500 - p.y,
        });
        const [front] = drillChartProps({
            items: items(),
            positions,
            beat: 1,
            seen: same,
            offField: () => false,
        });
        const [back] = drillChartProps({
            items: items(),
            positions,
            beat: 1,
            seen: turned,
            offField: () => false,
        });
        expect(back!.points).toEqual(front!.points.map(turned));
        expect(back!.center).toEqual({ x: 900, y: 450 });
    });

    it("keeps the prop's color and its label as on the field", () => {
        const [prop] = drillChartProps({
            items: items(
                { colors: new Map([[10, { r: 255, g: 0, b: 0, a: 1 }]]) },
                new Map([[10, "Riser"]]),
            ),
            positions,
            beat: 1,
            seen: same,
            offField: () => false,
        });
        expect(prop!.color).toEqual({ r: 255, g: 0, b: 0, a: 1 });
        expect(prop!.label).toBe("Riser");
    });
});

describe("generateDrillChartExportSVGs with props (#1589)", () => {
    it("draws the props on the overview and on every individual chart", async () => {
        const marchers = generateMarchers({ numberOfMarchers: 2, seed: 5 });
        const timingObjects = generateTimingObjects({
            numberOfBeats: 16,
            seed: 5,
        });
        const pages = timingObjects.pages.slice(0, 2);
        const fieldProperties =
            FieldPropertiesTemplates.HIGH_SCHOOL_FOOTBALL_FIELD_NO_END_ZONES;
        const marcherPagesMap = pagePositionMapFromRows(
            generatePagePositions({
                marchers,
                pages,
                fieldProperties,
                seed: 5,
            }),
        );
        // The prop stands at (300, 200) on both pages
        for (const page of pages)
            marcherPagesMap.marcherPagesByPage[page.id]![10] = {
                marcher_id: 10,
                page_id: page.id,
                x: 300,
                y: 200,
            } as never;
        const args = {
            marchers,
            marcherPagesMap,
            sortedPages: pages,
            fieldProperties,
            gridLines: false,
            halfLines: false,
            items: items({}, new Map([[10, "Riser"]])),
            // Off the field from the second page's end
            offFieldAt: (id: number, beat: number) =>
                id === 10 && beat >= pageEndBeat(pages[1]!),
        };
        const prop = 'data-prop-id="10"';

        const overview = await generateDrillChartExportSVGs({
            ...args,
            individualCharts: false,
        });
        expect(overview.SVGs[0]![0]).toContain(prop);
        expect(overview.SVGs[0]![0]).toContain(">Riser<");
        // Under the dots: drawn before the first one
        expect(overview.SVGs[0]![0]!.indexOf(prop)).toBeLessThan(
            overview.SVGs[0]![0]!.indexOf("data-marcher-id"),
        );
        expect(overview.SVGs[0]![1]).not.toContain(prop);

        const individual = await generateDrillChartExportSVGs({
            ...args,
            individualCharts: true,
        });
        for (const charts of individual.SVGs) expect(charts[0]).toContain(prop);
    });
});
