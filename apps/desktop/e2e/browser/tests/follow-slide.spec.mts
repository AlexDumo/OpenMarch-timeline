import type { Page } from "@playwright/test";
import { test, expect, type Show } from "../fixtures.mjs";
import {
    clickMarcher,
    drawnMarchers,
    expectCanvasMatchesShow,
    readField,
    selectPage,
    tap,
    touchGesture,
    waitForIdle,
} from "../app.mjs";
import { fieldGrid, savedPositions, type Position } from "../positions.mjs";
import { seedShowSql, type SeedPosition } from "../seed.mjs";

// The slide (bean council D7, #1208): Follow (Shift+L) on a placed circle, on a page that carries
// it, slides the whole circle round. Twelve marchers are placed in a circle at the end of Page 1;
// on Page 2, with all of them selected, Shift+L opens the slide: one marcher dragged three spots
// round brings everyone three spots on, along the circle, written when let go as one undo step.
// Shift+L again reopens it at 3, and a drag on round past a full loop gives a lap (17 spots). The
// bar's number takes a typed slide; 0 puts everyone back on their own spots and the walk goes.
// With a walk there, the selected marchers' own-paths bar has Remove trail, which takes the walk
// away (straight to the same spots), and Reverse leader greyed out. On Page 1, where the circle
// is placed, Follow on one of its marchers says to go to the next page (K29).

const N = 12;
const HOME: SeedPosition[] = Array.from({ length: N }, (_, i) => [
    i + 1,
    460 + (i % 4) * 90,
    260 + Math.floor(i / 4) * 70,
]);
const ALL = HOME.map(([id]) => id);

/** The show, its pages starting at `pageStarts` */
const seed = (pageStarts: number[]) =>
    seedShowSql({
        beats: 48,
        pageStarts,
        measureStarts: Array.from({ length: 12 }, (_, i) => 1 + i * 4),
        marchers: HOME.map(([id]) => ({
            id,
            section: "Trumpet",
            prefix: "T",
            order: id,
        })),
        // Page 2 has no positions of its own: everyone holds, in the circle
        positions: [HOME, HOME, []],
    });

test.use({
    // A count-in before Page 1
    seedSql: seed([16, 32]),
    allowedPageErrors: [/Audio worklet error/],
});

type Point = { x: number; y: number };

async function toScreen(page: Page, p: Point): Promise<Point> {
    const [marcher] = await drawnMarchers(page);
    const { zoom } = (await readField(page)).viewport;
    return {
        x: marcher.screen.x + (p.x - marcher.x) * zoom,
        y: marcher.screen.y + (p.y - marcher.y) * zoom,
    };
}

/** The walk round the circle's links: one per member, each with how far round it goes */
const walkLinks = async (show: Show) =>
    (
        await show.query<{ data: string }>(
            "SELECT data FROM timeline_route_sources WHERE kind = 'recipe' ORDER BY id",
        )
    )
        .map((r) => JSON.parse(r.data) as { role?: string; spots?: number })
        .filter((d) => d.role === "walk")
        .map((d) => d.spots);

const undoSteps = async (show: Show) => {
    const [row] = await show.query<{ count: number }>(
        "SELECT COUNT(DISTINCT history_group) AS count FROM history_undo",
    );
    return row.count;
};

const byId = (rows: readonly Position[]) =>
    [...rows].sort((a, b) => a.id - b.id);

/** Everyone in a circle drawn with the mouse, placed at the end of Page 1 */
async function placeCircle(show: Show) {
    const { page } = show;
    const grid = await fieldGrid(show);
    const S = grid.pixelsPerStep;
    const cf = grid.centerFront;
    await selectPage(show, "Page 1");
    await page.keyboard.press("ControlOrMeta+a");
    await expect
        .poll(async () => (await readField(page)).selection)
        .toEqual(ALL);
    await page.keyboard.press("o");
    const a = await toScreen(page, { x: cf.x, y: cf.y - 32 * S });
    const b = await toScreen(page, { x: cf.x + 12 * S, y: cf.y - 32 * S });
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.mouse.up();
    await expect(page.getByTestId("shape-tool-readout")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect
        .poll(async () =>
            (
                await show.query<{ kind: string }>(
                    "SELECT kind FROM timeline_shape_recipes",
                )
            ).map((r) => r.kind),
        )
        .toEqual(["circle"]);
    await waitForIdle(page);
}

/** The circle's middle, and the angle each marcher stands at round it, from saved positions */
function circleOf(rows: readonly Position[]) {
    const center = {
        x: rows.reduce((s, p) => s + p.x, 0) / rows.length,
        y: rows.reduce((s, p) => s + p.y, 0) / rows.length,
    };
    const r = Math.hypot(rows[0]!.x - center.x, rows[0]!.y - center.y);
    return {
        center,
        r,
        angle: (p: Point) => Math.atan2(p.y - center.y, p.x - center.x),
    };
}

/** Everyone `spots` spots round from where they stood at the end of Page 1, `way` round the screen */
async function expectSlid(show: Show, spots: number, way: 1 | -1) {
    const start = byId(await savedPositions(show, 1));
    const { center, r, angle } = circleOf(start);
    const turn = (way * spots * 2 * Math.PI) / N;
    await expect
        .poll(async () => {
            const now = byId(await savedPositions(show, 2));
            return now.every((p, i) => {
                const a = angle(start[i]!) + turn;
                return (
                    Math.hypot(
                        p.x - (center.x + r * Math.cos(a)),
                        p.y - (center.y + r * Math.sin(a)),
                    ) < 0.5
                );
            });
        })
        .toBe(true);
}

/**
 * Drags the marcher drawn at `from` round the circle drawn about `center`, `spots` spots
 * (`way` round the screen), four moves a spot
 */
async function dragRound(
    page: Page,
    center: Point,
    from: Point,
    spots: number,
    way: 1 | -1,
    beforeRelease?: () => Promise<unknown>,
) {
    const r = Math.hypot(from.x - center.x, from.y - center.y);
    const a0 = Math.atan2(from.y - center.y, from.x - center.x);
    await page.mouse.move(from.x, from.y, { steps: 4 });
    await page.mouse.down();
    const moves = spots * 4;
    for (let k = 1; k <= moves; k++) {
        const a = a0 + (way * k * 2 * Math.PI) / (N * 4);
        await page.mouse.move(
            center.x + r * Math.cos(a),
            center.y + r * Math.sin(a),
        );
    }
    await beforeRelease?.();
    await page.mouse.up();
}

/** Where the marchers are drawn on screen, and the middle of their circle */
async function drawnCircle(page: Page) {
    const drawn = await drawnMarchers(page);
    const center = {
        x: drawn.reduce((s, m) => s + m.screen.x, 0) / drawn.length,
        y: drawn.reduce((s, m) => s + m.screen.y, 0) / drawn.length,
    };
    // The leftmost, clear of the bar under the circle and the banner above it
    const grab = drawn.reduce((best, m) =>
        m.screen.x < best.screen.x ? m : best,
    ).screen;
    return { center, grab };
}

/** The points `spots` spots round the circle about `center` from `from`, four a spot */
function roundFrom(center: Point, from: Point, spots: number, way: 1 | -1) {
    const r = Math.hypot(from.x - center.x, from.y - center.y);
    const a0 = Math.atan2(from.y - center.y, from.x - center.x);
    return Array.from({ length: spots * 4 }, (_, i) => {
        const a = a0 + (way * (i + 1) * 2 * Math.PI) / (N * 4);
        return { x: center.x + r * Math.cos(a), y: center.y + r * Math.sin(a) };
    });
}

async function openSlide(show: Show) {
    const { page } = show;
    await page.keyboard.press("ControlOrMeta+a");
    await expect
        .poll(async () => (await readField(page)).selection)
        .toEqual(ALL);
    await page.keyboard.press("Shift+L");
    await expect(page.getByTestId("path-pen-banner")).toContainText(
        "Follow round",
    );
    await expect(page.getByTestId("slide-spots")).toBeVisible();
}

// Basic writes the slide at the page's end, through the page's box; Expert over the page's move
for (const editorMode of ["expert", "basic"] as const)
    test.describe(`in ${editorMode === "basic" ? "Basic" : "Expert"} mode`, () => {
        test.use({
            appSettings: { optOutAnalytics: true, editorMode },
            // Basic with Page 1 on the count after Page 0: with a count-in before it, Basic's box
            // for Page 1 starts at Page 0's count and every edit there is refused (not the slide's)
            ...(editorMode === "basic" ? { seedSql: seed([1, 17]) } : {}),
        });

        test("change: Follow on a placed circle slides everyone round it, laps past a full loop, the number typed, Remove trail takes the walk away", async ({
            show,
        }) => {
            test.setTimeout(120_000);
            const { page } = show;
            await expectCanvasMatchesShow(show);
            await placeCircle(show);
            await selectPage(show, "Page 2");

            // Three spots round, one marcher dragged: everyone goes, one undo step
            await openSlide(show);
            await expect(page.getByTestId("slide-spots-number")).toHaveText(
                "0",
            );
            const steps = await undoSteps(show);
            const { center, grab } = await drawnCircle(page);
            // Down the screen from the leftmost marcher: anticlockwise on screen
            await dragRound(page, center, grab, 3, -1, () =>
                // Written with a minus sign (−) the other way round
                expect(page.getByTestId("slide-spots-number")).toHaveText(
                    /^−?3$/,
                ),
            );
            await expect(page.getByTestId("path-pen-banner")).toBeHidden();
            await expect.poll(() => walkLinks(show)).toHaveLength(N);
            const [three] = await walkLinks(show);
            expect(Math.abs(three!)).toBe(3);
            await expectSlid(show, 3, -1);
            expect(await undoSteps(show)).toBe(steps + 1);
            await page.keyboard.press("ControlOrMeta+z");
            await expect.poll(() => walkLinks(show)).toEqual([]);
            await page.keyboard.press("ControlOrMeta+Shift+z");
            await expect.poll(() => walkLinks(show)).toHaveLength(N);
            await waitForIdle(page);

            // Reopened at its spots; dragged on round past a full loop: a lap, 17 spots
            await openSlide(show);
            await expect(page.getByTestId("slide-spots-number")).toHaveText(
                three! < 0 ? `−${-three!}` : `${three}`,
            );
            const again = await drawnCircle(page);
            await dragRound(page, again.center, again.grab, 14, -1);
            await expect
                .poll(() => walkLinks(show))
                .toEqual(Array(N).fill(Math.sign(three!) * 17));
            await expectSlid(show, 17, -1);
            await waitForIdle(page);

            // Typed: 2 the other way round the shape's order
            await openSlide(show);
            await page.getByTestId("slide-spots-number").click();
            const input = page.getByTestId("slide-spots-number-input");
            await input.fill(`${-Math.sign(three!) * 2}`);
            await input.press("Enter");
            await expect
                .poll(() => walkLinks(show))
                .toEqual(Array(N).fill(-Math.sign(three!) * 2));
            await expectSlid(show, 2, 1);
            await waitForIdle(page);

            // The walk's own paths: Reverse leader greyed out with its reason, Remove trail
            await page.keyboard.press("ControlOrMeta+a");
            const bar = page.getByTestId("path-own-paths");
            await expect(bar).toBeVisible();
            await expect(bar.getByTestId("path-reverse")).toBeDisabled();
            await expect(bar.getByTestId("path-reverse")).toHaveAccessibleName(
                /has no leader/,
            );
            const ends = byId(await savedPositions(show, 2));
            await bar.getByTestId("path-remove").click();
            await expect.poll(() => walkLinks(show)).toEqual([]);
            expect(byId(await savedPositions(show, 2))).toEqual(ends);
            await page.keyboard.press("ControlOrMeta+z");
            await expect.poll(() => walkLinks(show)).toHaveLength(N);
            await waitForIdle(page);

            // One walker selected: its bar has the walk's actions, and Remove trail takes the whole walk
            await clickMarcher(page, "T1");
            await expect
                .poll(async () => (await readField(page)).selection)
                .toEqual([1]);
            const own = page.getByTestId("path-editor");
            await expect(own.getByTestId("path-reverse")).toBeDisabled();
            await own.getByTestId("path-remove").click();
            await expect.poll(() => walkLinks(show)).toEqual([]);
            expect(byId(await savedPositions(show, 2))).toEqual(ends);
            await page.keyboard.press("ControlOrMeta+z");
            await expect.poll(() => walkLinks(show)).toHaveLength(N);
            await waitForIdle(page);

            // Typed 0: everyone back on their own spots, and the walk goes
            await openSlide(show);
            await page.getByTestId("slide-spots-number").click();
            await page.getByTestId("slide-spots-number-input").fill("0");
            await page.getByTestId("slide-spots-number-input").press("Enter");
            await expect.poll(() => walkLinks(show)).toEqual([]);
            await expectSlid(show, 0, 1);
        });
    });

test("change: on the page the circle is placed, Follow on one of its marchers says to go to the next page", async ({
    show,
}) => {
    const { page } = show;
    await expectCanvasMatchesShow(show);
    await placeCircle(show);
    await clickMarcher(page, "T1");
    await expect
        .poll(async () => (await readField(page)).selection)
        .toEqual([1]);
    await page.keyboard.press("Shift+L");
    await expect(
        page.getByText("They aren't in a shape until the end of this move"),
    ).toBeVisible();
    await expect(page.getByTestId("path-pen-banner")).toBeHidden();
});

test("change: on a touch screen, one marcher tapped, Follow in the toolbar, and a finger slides the circle round", async ({
    show,
}) => {
    test.skip(test.info().project.name !== "browser-touch", "Finger input");
    const { page } = show;
    await expectCanvasMatchesShow(show);
    await placeCircle(show);
    await selectPage(show, "Page 2");
    const { center, grab } = await drawnCircle(page);
    const one = (await drawnMarchers(page)).find(
        (m) => m.screen.x === grab.x && m.screen.y === grab.y,
    )!;
    await tap(page, grab);
    await expect
        .poll(async () => (await readField(page)).selection)
        .toContain(one.id);
    await page.getByTestId("toolbar-paths-tab").click();
    await expect(page.getByTestId("toolbar-follow-trail")).toBeEnabled();
    await page.getByTestId("toolbar-follow-trail").click();
    await expect(page.getByTestId("path-pen-banner")).toContainText(
        "Follow round",
    );
    await touchGesture(page, [
        [grab],
        ...roundFrom(center, grab, 3, -1).map((p) => [p]),
    ]);
    await expect.poll(() => walkLinks(show)).toHaveLength(N);
    await expectSlid(show, 3, -1);
    await waitForIdle(page);

    // One walker tapped: Remove trail on its bar takes the whole walk away
    const walker = (await drawnMarchers(page))[0]!;
    await tap(page, walker.screen);
    await expect
        .poll(async () => (await readField(page)).selection)
        .toEqual([walker.id]);
    await expect(
        page.getByTestId("path-editor").getByTestId("path-reverse"),
    ).toBeDisabled();
    await page.getByTestId("path-editor").getByTestId("path-remove").click();
    await expect.poll(() => walkLinks(show)).toEqual([]);
});
