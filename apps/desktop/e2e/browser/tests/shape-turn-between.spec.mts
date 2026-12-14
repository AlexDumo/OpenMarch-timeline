import type { Page } from "@playwright/test";
import { test, expect, type Show } from "../fixtures.mjs";
import {
    drawnMarchers,
    expectCanvasMatchesShow,
    goTo,
    readField,
    waitForIdle,
} from "../app.mjs";
import { seedShowSql, type SeedPosition } from "../seed.mjs";

// Seeing a turning shape (#355, bean council P9), in Basic. Eight trumpets are
// drawn into a Box on page 2; on page 3 the box, carried there and still
// selected, is turned a quarter with Alt+R, so its members ride the turn over
// page 3's move. With the box selected and the playhead inside that move, the
// field outlines the shape where it stands there, with no handles: halfway, an
// eighth of a turn round its center. On page 3's flag (its mark) it's the shape
// with its handles again, and with the selection gone the outline goes.
//
// Pages flag at beats 9, 17, 25, 33 and 41 (measures 3, 5, 7, 9 and 11), four
// beats a measure: page 3's move runs from beat 17 (m5) to 25 (m7), and m6 is
// beat 21, halfway.

const TRUMPETS: SeedPosition[] = Array.from({ length: 8 }, (_, i) => [
    i + 1,
    480 + (i % 4) * 90,
    280 + Math.floor(i / 4) * 70,
]);

test.use({
    appSettings: { optOutAnalytics: true, editorMode: "basic" },
    seedSql: [
        ...seedShowSql({
            beats: 44,
            measureStarts: [1, 5, 9, 13, 17, 21, 25, 29, 33, 37, 41],
            pageStarts: [1, 9, 17, 25, 33],
            marchers: TRUMPETS.map(([id]) => ({
                id,
                section: "Trumpet",
                prefix: "T",
                order: id,
            })),
            positions: [TRUMPETS, [], [], [], [], []],
        }),
        "DELETE FROM timeline_change_log",
    ],
    allowedPageErrors: [/Audio worklet error/],
});

/** Where screenshots for review go, when set (`SHAPE_TURN_SHOTS=/mnt/ssd/...`) */
const SHOTS = process.env.SHAPE_TURN_SHOTS;
const shot = async (page: Page, name: string) => {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

type Point = { x: number; y: number };

async function toScreen(page: Page, p: Point): Promise<Point> {
    const [marcher] = await drawnMarchers(page);
    const { zoom } = (await readField(page)).viewport;
    return {
        x: marcher!.screen.x + (p.x - marcher!.x) * zoom,
        y: marcher!.screen.y + (p.y - marcher!.y) * zoom,
    };
}

async function fieldDrag(page: Page, from: Point, to: Point) {
    const a = await toScreen(page, from);
    const b = await toScreen(page, to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.mouse.up();
}

const recipes = (show: Show) =>
    show.query<{ id: number; beat: number; shape_key: number }>(
        "SELECT id, beat, shape_key FROM timeline_shape_recipes ORDER BY beat, id",
    );

const inBetween = (page: Page) =>
    page.evaluate(() => window.fieldTest!.inBetween?.() ?? null);
const overlay = (page: Page) =>
    page.evaluate(() => window.fieldTest!.shapeOverlay?.() ?? null);

/** The direction of the outline's longest edge, in degrees folded into [0, 90) */
function edgeAngle(corners: readonly Point[]): number {
    let best = { len: -1, deg: 0 };
    corners.forEach((a, i) => {
        const b = corners[(i + 1) % corners.length]!;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const deg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
        if (len > best.len) best = { len, deg };
    });
    return ((best.deg % 90) + 90) % 90;
}

const centroid = (corners: readonly Point[]): Point => ({
    x: corners.reduce((t, p) => t + p.x, 0) / corners.length,
    y: corners.reduce((t, p) => t + p.y, 0) / corners.length,
});

/** The selected shape slid `spots` spots round with Follow (Shift+L), the number typed (P7) */
async function slideRound(page: Page, spots: number) {
    await page.keyboard.press("Shift+L");
    await expect(page.getByTestId("slide-spots")).toBeVisible();
    await page.getByTestId("slide-spots-number").click();
    const input = page.getByTestId("slide-spots-number-input");
    await input.fill(`${spots}`);
    await input.press("Enter");
}

test("a turning box selected mid-move is outlined where it stands, without handles; on its mark it has them (#355)", async ({
    show,
}) => {
    const { page } = show;
    await expectCanvasMatchesShow(show);

    // Page 2's flag: the trumpets drawn into a box and placed
    await goTo(page, "m5");
    await waitForIdle(page);
    await fieldDrag(page, { x: 440, y: 250 }, { x: 790, y: 380 });
    await expect
        .poll(async () => [...(await readField(page)).selection].sort())
        .toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    await page.keyboard.press("b");
    await fieldDrag(page, { x: 500, y: 260 }, { x: 720, y: 380 });
    await expect(page.getByTestId("shape-tool-readout")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await recipes(show)).length).toBe(1);
    await waitForIdle(page);
    const placed = (await overlay(page))!.outline!;

    // Page 3's flag: the box carried there, still selected, turned a quarter
    await goTo(page, "m7");
    await waitForIdle(page);
    await expect
        .poll(async () => (await overlay(page))?.handles ?? [])
        .not.toEqual([]);
    expect(await inBetween(page)).toBeNull();
    await page.keyboard.press("Alt+R");
    await expect
        .poll(async () => (await recipes(show)).map((r) => r.beat))
        .toEqual([17, 25]);
    await waitForIdle(page);
    const [start, end] = await recipes(show);

    // Halfway through page 3's move: the outline an eighth of a turn round,
    // about the box's center, and nothing to drag
    await goTo(page, "m6");
    await waitForIdle(page);
    await expect.poll(() => inBetween(page)).not.toBeNull();
    const half = (await inBetween(page))!;
    expect(half).toMatchObject({
        role: "turn",
        shapeKey: start!.shape_key,
        from: start!.id,
        to: end!.id,
        open: false,
    });
    expect(half.progress).toBeCloseTo(0.5, 6);
    expect(Math.abs(edgeAngle(half.corners) - 45)).toBeLessThan(0.5);
    const c0 = centroid(placed);
    const c1 = centroid(half.corners);
    expect(Math.hypot(c1.x - c0.x, c1.y - c0.y)).toBeLessThan(1);
    await expect(page.getByTestId("placedInBetween")).toBeVisible();
    expect((await overlay(page))?.handles ?? []).toEqual([]);
    await shot(page, "1-halfway");

    // At the move's start, page 2's flag: its mark, no in-between
    await goTo(page, "m5");
    await waitForIdle(page);
    await expect.poll(() => inBetween(page)).toBeNull();

    // On page 3's mark: the shape with its handles, no in-between
    await goTo(page, "m7");
    await waitForIdle(page);
    await expect.poll(() => inBetween(page)).toBeNull();
    await expect
        .poll(async () => (await overlay(page))?.handles ?? [])
        .not.toEqual([]);
    await expect(page.getByTestId("placedInBetween")).toHaveCount(0);

    // Back mid-move with nothing selected: no outline
    await goTo(page, "m6");
    await waitForIdle(page);
    await expect.poll(() => inBetween(page)).not.toBeNull();
    await page.keyboard.press("Escape");
    await expect.poll(() => inBetween(page)).toBeNull();
    await expect(page.getByTestId("placedInBetween")).toHaveCount(0);
});

test("a circle walked round, selected mid-walk, is outlined as it stands where the walk starts, without handles (#1208)", async ({
    show,
}) => {
    const { page } = show;
    await expectCanvasMatchesShow(show);

    // Page 2's flag: the trumpets drawn into a circle and placed
    await goTo(page, "m5");
    await waitForIdle(page);
    await fieldDrag(page, { x: 440, y: 250 }, { x: 790, y: 380 });
    await expect
        .poll(async () => [...(await readField(page)).selection].sort())
        .toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    await page.keyboard.press("o");
    await fieldDrag(page, { x: 615, y: 320 }, { x: 735, y: 320 });
    await expect(page.getByTestId("shape-tool-readout")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await recipes(show)).length).toBe(1);
    await waitForIdle(page);
    const [mark] = await recipes(show);

    // Page 3's flag: slid once round over page 3, the number typed
    await goTo(page, "m7");
    await waitForIdle(page);
    await expect
        .poll(async () => (await overlay(page))?.handles ?? [])
        .not.toEqual([]);
    const outline = (await overlay(page))!.outline!;
    await slideRound(page, 8);
    await expect
        .poll(() =>
            show.query<{ n: number }>(
                "SELECT count(*) AS n FROM timeline_route_sources WHERE json_extract(data, '$.role') = 'walk'",
            ),
        )
        .toEqual([{ n: 8 }]);
    await waitForIdle(page);

    // Halfway round: the circle where it was placed, nothing to drag
    await goTo(page, "m6");
    await waitForIdle(page);
    await expect.poll(() => inBetween(page)).not.toBeNull();
    const half = (await inBetween(page))!;
    expect(half).toMatchObject({
        role: "walk",
        shapeKey: mark!.shape_key,
        from: mark!.id,
        to: null,
        open: false,
    });
    expect(half.progress).toBeCloseTo(0.5, 6);
    const c0 = centroid(outline);
    const c1 = centroid(half.corners);
    expect(Math.hypot(c1.x - c0.x, c1.y - c0.y)).toBeLessThan(1);
    await expect(page.getByTestId("placedInBetween")).toBeVisible();
    expect((await overlay(page))?.handles ?? []).toEqual([]);
    // Selected whole already: the inspector offers no Select circle that would do nothing
    await expect(page.getByTestId("placed-box-select")).toHaveCount(0);
    await shot(page, "2-walk-halfway");

    // Back on page 3's flag: the circle with its handles
    await goTo(page, "m7");
    await waitForIdle(page);
    await expect.poll(() => inBetween(page)).toBeNull();
    await expect
        .poll(async () => (await overlay(page))?.handles ?? [])
        .not.toEqual([]);
});
