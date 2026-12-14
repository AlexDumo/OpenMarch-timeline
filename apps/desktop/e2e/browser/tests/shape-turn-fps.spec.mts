import type { Browser, Page } from "@playwright/test";
import { test as base, expect, type Show } from "../fixtures.mjs";
import { drawnMarchers, goTo, readField, waitForIdle } from "../app.mjs";
import { seedShowSql, type SeedPosition } from "../seed.mjs";

// How fast the field draws while a handle of a 200-member shape is dragged on a
// mark that riders turn into, or that a walk round the shape starts from (bean
// council P9: live walks from core `push`, in memory, must hold 60 fps). A
// measurement, not a check: it runs only with SHAPE_TURN_FPS=1, on the GPU, in
// a headed Chromium (run it under Xvfb on a machine with no display):
//
//   SHAPE_TURN_FPS=1 xvfb-run -a -s "-screen 0 1600x1000x24" \
//     pnpm exec playwright test --project=browser --workers=1 \
//     e2e/browser/tests/shape-turn-fps.spec.mts
//
// Each run prints the WebGL renderer and the frame rate over a 3-second drag.

const RUN = process.env.SHAPE_TURN_FPS === "1";

const test = base.extend<
    Record<string, never>,
    { chromium: Browser | undefined }
>({
    chromium: [
        async ({ playwright }, use) => {
            const browser = await playwright.chromium.launch({
                headless: false,
                args: [
                    "--ignore-gpu-blocklist",
                    "--use-gl=angle",
                    "--use-angle=vulkan",
                    "--enable-features=Vulkan",
                ],
            });
            await use(browser);
            await browser.close();
        },
        { scope: "worker" },
    ],
});

test.skip(!RUN, "a measurement: set SHAPE_TURN_FPS=1");

// 200 trumpets, 20 across and 10 deep, two steps apart-ish
const BAND: SeedPosition[] = Array.from({ length: 200 }, (_, i) => [
    i + 1,
    380 + (i % 20) * 26,
    200 + Math.floor(i / 20) * 26,
]);

test.use({
    appSettings: { optOutAnalytics: true, editorMode: "basic" },
    // The live walks are drawn with the pathways on, as the straight walks are
    uiSettings: { shapeWalks: true },
    seedSql: [
        ...seedShowSql({
            beats: 44,
            measureStarts: [1, 5, 9, 13, 17, 21, 25, 29, 33, 37, 41],
            pageStarts: [1, 9, 17, 25, 33],
            marchers: BAND.map(([id]) => ({
                id,
                section: "Trumpet",
                prefix: "T",
                order: id,
            })),
            positions: [BAND, [], [], [], [], []],
        }),
        "DELETE FROM timeline_change_log",
    ],
    allowedPageErrors: [/Audio worklet error/],
});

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
    show.query<{ beat: number }>(
        "SELECT beat FROM timeline_shape_recipes ORDER BY beat, id",
    );

const renderer = (page: Page) =>
    page.evaluate(() => {
        const gl = document.createElement("canvas").getContext("webgl");
        const info = gl?.getExtension("WEBGL_debug_renderer_info");
        return info && gl
            ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
            : "no WebGL";
    });

/** Draws the selection into a shape with `key` from `from` to `to`, and places it */
async function place(show: Show, key: string, from: Point, to: Point) {
    const { page } = show;
    await page.keyboard.press("ControlOrMeta+a");
    await expect
        .poll(async () => (await readField(page)).selection.length)
        .toBe(200);
    await page.keyboard.press(key);
    await fieldDrag(page, from, to);
    await expect(page.getByTestId("shape-tool-readout")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await recipes(show)).length).toBe(1);
    await waitForIdle(page);
}

/**
 * Frames drawn while the shape's corner handle is dragged round a small circle for three seconds,
 * then let go: frames a second, the slowest frame and the 95th percentile, and whether the drag drew
 * walks round a turn or a shape (`via`)
 */
async function dragFps(page: Page) {
    const handles = await page.evaluate(
        () => window.fieldTest!.shapeOverlay?.()?.handles ?? [],
    );
    expect(handles.length).toBeGreaterThan(0);
    const h = handles[0]!;
    await page.evaluate(() => {
        const w = window as unknown as { __frames: number[]; __on: boolean };
        w.__frames = [];
        w.__on = true;
        const tick = (t: number) => {
            w.__frames.push(t);
            if (w.__on) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });
    await page.mouse.move(h.x, h.y);
    await page.mouse.down();
    let curved = false;
    const until = Date.now() + 3000;
    for (let i = 0; Date.now() < until; i++) {
        const a = (i / 30) * 2 * Math.PI;
        await page.mouse.move(
            h.x - 20 + 20 * Math.cos(a),
            h.y - 20 + 20 * Math.sin(a),
        );
        if (i === 40)
            curved = await page.evaluate(
                () =>
                    window
                        .fieldTest!.shapeOverlay?.()
                        ?.walks.some((w) => (w.via?.length ?? 0) > 0) ?? false,
            );
    }
    const frames = await page.evaluate(() => {
        const w = window as unknown as { __frames: number[]; __on: boolean };
        w.__on = false;
        return w.__frames;
    });
    await page.mouse.up();
    await waitForIdle(page);
    const gaps = frames.slice(1).map((t, i) => t - frames[i]!);
    const sorted = [...gaps].sort((a, b) => a - b);
    // Frames over 25 ms, as ms from the first frame: one at the press is the drag starting
    const slow = gaps.flatMap((g, i) =>
        g > 25
            ? [`${Math.round(frames[i]! - frames[0]!)}+${Math.round(g)}`]
            : [],
    );
    return {
        slow,
        fps: (frames.length - 1) / ((frames.at(-1)! - frames[0]!) / 1000),
        p95: sorted[Math.floor(sorted.length * 0.95)]!,
        worst: sorted.at(-1)!,
        frames: frames.length,
        curved,
    };
}

/** The selected shape slid `spots` spots round with Follow (Shift+L), the number typed (P7) */
async function slideRound(page: Page, spots: number) {
    await page.keyboard.press("Shift+L");
    await expect(page.getByTestId("slide-spots")).toBeVisible();
    await page.getByTestId("slide-spots-number").click();
    const input = page.getByTestId("slide-spots-number-input");
    await input.fill(`${spots}`);
    await input.press("Enter");
}

test("200 riders: dragging a handle of the mark they turn into", async ({
    show,
}) => {
    const { page } = show;
    console.log(`renderer: ${await renderer(page)}`);
    await goTo(page, "m5");
    await waitForIdle(page);
    await place(show, "b", { x: 360, y: 180 }, { x: 920, y: 470 });
    await goTo(page, "m7");
    await waitForIdle(page);
    await page.keyboard.press("Alt+R");
    await expect
        .poll(async () => (await recipes(show)).map((r) => r.beat))
        .toEqual([17, 25]);
    await waitForIdle(page);
    const result = await dragFps(page);
    console.log(`turn drag, 200 riders: ${JSON.stringify(result)}`);
    expect(result.curved).toBe(true);
});

test("200 walkers: dragging a handle of the mark their walk round the shape starts from", async ({
    show,
}) => {
    const { page } = show;
    console.log(`renderer: ${await renderer(page)}`);
    await goTo(page, "m5");
    await waitForIdle(page);
    await place(show, "o", { x: 640, y: 330 }, { x: 900, y: 330 });
    await goTo(page, "m7");
    await waitForIdle(page);
    await slideRound(page, 200);
    await expect
        .poll(() =>
            show.query<{ n: number }>(
                "SELECT count(*) AS n FROM timeline_route_sources WHERE json_extract(data, '$.role') = 'walk'",
            ),
        )
        .toEqual([{ n: 200 }]);
    await waitForIdle(page);
    await goTo(page, "m5");
    await waitForIdle(page);
    const result = await dragFps(page);
    console.log(`walk drag, 200 walkers: ${JSON.stringify(result)}`);
    expect(result.curved).toBe(true);
});
