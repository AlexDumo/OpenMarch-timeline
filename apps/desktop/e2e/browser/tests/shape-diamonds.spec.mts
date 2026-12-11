import type { Page } from "@playwright/test";
import { test, expect, type Show } from "../fixtures.mjs";
import {
    drawnMarchers,
    expectCanvasMatchesShow,
    goTo,
    readField,
    waitForIdle,
} from "../app.mjs";
import { savedPositions } from "../positions.mjs";
import { seedShowSql, type SeedPosition } from "../seed.mjs";

// Shape diamonds on the timeline (ADR 0006 §8.7, §9.2) and Make shape match
// previous page (§8.5), in Basic. Eight trumpets are drawn into a Box on page 2
// and four baritones onto a Line there; on page 4 the box is nudged, which gives
// page 4 a mark of the same box. The timeline shows a diamond at each mark on
// the page row's top edge: the selected box's light up and are joined, the
// line's dim, and with nothing selected all show as usual. A diamond's
// right-click offers Make shape match previous page: on page 4 it takes the mark
// away and puts the trumpets back on page 2's spots, in one undo step; on page
// 2, the box's first page, it's greyed out with why.
//
// Pages flag at beats 9, 17, 25, 33 and 41 (measures 3, 5, 7, 9 and 11), four
// beats a measure. Nobody moves until the shapes are placed.

const TRUMPETS: SeedPosition[] = Array.from({ length: 8 }, (_, i) => [
    i + 1,
    480 + (i % 4) * 90,
    280 + Math.floor(i / 4) * 70,
]);
const BARITONES: SeedPosition[] = Array.from({ length: 4 }, (_, i) => [
    i + 9,
    480 + i * 90,
    520,
]);
const HOME = [...TRUMPETS, ...BARITONES];

test.use({
    appSettings: { optOutAnalytics: true, editorMode: "basic" },
    seedSql: [
        ...seedShowSql({
            beats: 44,
            measureStarts: [1, 5, 9, 13, 17, 21, 25, 29, 33, 37, 41],
            pageStarts: [1, 9, 17, 25, 33],
            marchers: HOME.map(([id]) => ({
                id,
                section: id <= 8 ? "Trumpet" : "Baritone",
                prefix: id <= 8 ? "T" : "B",
                order: id <= 8 ? id : id - 8,
            })),
            positions: [HOME, [], [], [], [], []],
        }),
        "DELETE FROM timeline_change_log",
    ],
    allowedPageErrors: [/Audio worklet error/],
});

/** Where screenshots for review go, when set (`SHAPE_DIAMOND_SHOTS=/mnt/ssd/...`) */
const SHOTS = process.env.SHAPE_DIAMOND_SHOTS;
const shot = async (page: Page, name: string) => {
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

type Point = { x: number; y: number };

/** Where field point `p` is drawn in the viewport, from where the marchers are drawn */
async function toScreen(page: Page, p: Point): Promise<Point> {
    const [marcher] = await drawnMarchers(page);
    const { zoom } = (await readField(page)).viewport;
    return {
        x: marcher!.screen.x + (p.x - marcher!.x) * zoom,
        y: marcher!.screen.y + (p.y - marcher!.y) * zoom,
    };
}

const recipes = (show: Show) =>
    show.query<{ id: number; beat: number; shape_key: number; kind: string }>(
        "SELECT id, beat, shape_key, kind FROM timeline_shape_recipes ORDER BY beat, id",
    );

/** A mouse drag on the field, between two field points */
async function fieldDrag(page: Page, from: Point, to: Point) {
    const a = await toScreen(page, from);
    const b = await toScreen(page, to);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.mouse.up();
}

/** Selects the marchers inside a field rectangle, with a marquee from empty field */
async function marquee(page: Page, from: Point, to: Point, ids: number[]) {
    await fieldDrag(page, from, to);
    await expect
        .poll(async () => [...(await readField(page)).selection].sort())
        .toEqual([...ids].sort());
}

/** Draws the selected marchers into a shape with `key` from `from` to `to`, and places it */
async function place(show: Show, key: string, from: Point, to: Point) {
    const { page } = show;
    const before = (await recipes(show)).length;
    await page.keyboard.press(key);
    await fieldDrag(page, from, to);
    await expect(page.getByTestId("shape-tool-readout")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect
        .poll(async () => (await recipes(show)).length)
        .toBe(before + 1);
    await waitForIdle(page);
}

// Diamonds are named by their beat on the timeline's view axis, where Basic
// folds the show's first beat into its start: one less than the stored count,
// as the keyframe diamonds are (page 2's flag, beat 17, is 16 there)
const PAGE_2 = 16;
const PAGE_4 = 32;

const diamonds = (page: Page) =>
    page.locator('[data-testid^="timeline-shape-mark-"][data-beat]');
const diamond = (page: Page, beat: number, key: number) =>
    page.getByTestId(`timeline-shape-mark-${beat}-${key}`);

/** Each diamond as "beat:key:state", left to right */
const diamondStates = async (page: Page) =>
    (
        await diamonds(page).evaluateAll((all) =>
            all.map((el) => ({
                beat: Number(el.getAttribute("data-beat")),
                key: Number(el.getAttribute("data-shape-key")),
                state: el.getAttribute("data-state"),
            })),
        )
    )
        .sort((a, b) => a.beat - b.beat || a.key - b.key)
        .map((d) => `${d.beat}:${d.key}:${d.state}`);

/**
 * The show set up: the baritones' Line and the trumpets' Box placed on page 2,
 * then the Box nudged on page 4, left selected. Returns the shapes' keys.
 */
async function setUp(show: Show): Promise<{ box: number; line: number }> {
    const { page } = show;
    await expectCanvasMatchesShow(show);
    // Page 2's flag
    await goTo(page, "m5");
    await waitForIdle(page);
    await marquee(
        page,
        { x: 440, y: 490 },
        { x: 790, y: 550 },
        [9, 10, 11, 12],
    );
    await place(show, "l", { x: 500, y: 600 }, { x: 740, y: 600 });
    await marquee(
        page,
        { x: 440, y: 250 },
        { x: 790, y: 380 },
        [1, 2, 3, 4, 5, 6, 7, 8],
    );
    await place(show, "b", { x: 500, y: 260 }, { x: 720, y: 380 });
    const [line, box] = await recipes(show);
    expect([line!.kind, box!.kind]).toEqual(["line", "block"]);
    expect([line!.beat, box!.beat]).toEqual([17, 17]);

    // Page 4's flag: the box carried there and still selected; a nudge gives
    // page 4 a mark of the same box
    await goTo(page, "m9");
    await waitForIdle(page);
    await page.keyboard.press("ArrowRight");
    await expect
        .poll(async () =>
            (await recipes(show)).map((r) => `${r.beat}:${r.shape_key}`),
        )
        .toEqual([
            `17:${line!.shape_key}`,
            `17:${box!.shape_key}`,
            `33:${box!.shape_key}`,
        ]);
    await waitForIdle(page);
    return { box: box!.shape_key, line: line!.shape_key };
}

test("diamonds sit at each shape's marks; the selected shape's light up and join, the others dim", async ({
    show,
}) => {
    const { page } = show;
    const { box, line } = await setUp(show);

    // The box is selected: its two marks lit and joined, the line's dimmed
    await expect
        .poll(() => diamondStates(page))
        .toEqual([
            `${PAGE_2}:${line}:dim`,
            `${PAGE_2}:${box}:lit`,
            `${PAGE_4}:${box}:lit`,
        ]);
    const join = page.getByTestId("timeline-shape-mark-join");
    await expect(join).toHaveAttribute("data-from", `${PAGE_2}`);
    await expect(join).toHaveAttribute("data-to", `${PAGE_4}`);
    // On the page row's top edge, clear of the keyframe diamonds on its bottom
    const at17 = (await diamond(page, PAGE_2, box).boundingBox())!;
    const ruler = (await page
        .getByTestId("timeline-page-ruler")
        .boundingBox())!;
    expect(Math.abs(at17.y + at17.height / 2 - (ruler.y + 4))).toBeLessThan(3);
    await shot(page, "1-box-selected");

    // The two shapes marked on page 2 sit side by side, not on top of each other
    const lineAt17 = (await diamond(page, PAGE_2, line).boundingBox())!;
    expect(Math.abs(lineAt17.x - at17.x)).toBeGreaterThanOrEqual(14);

    // Nothing selected: every diamond at normal strength, no line
    await page.keyboard.press("Escape");
    await expect
        .poll(() => diamondStates(page))
        .toEqual([
            `${PAGE_2}:${line}:normal`,
            `${PAGE_2}:${box}:normal`,
            `${PAGE_4}:${box}:normal`,
        ]);
    await expect(join).toHaveCount(0);
    await shot(page, "2-nothing-selected");

    // A click on a diamond puts the playhead on its count: page 2's flag (m5)
    const readout = page.getByTestId("timeline-readout");
    await expect(readout).toContainText("m9");
    await diamond(page, PAGE_2, box).click();
    await expect(readout).toContainText("m5");
    // The playhead now stands on it, and it still takes its right-click
    await diamond(page, PAGE_2, box).click({ button: "right" });
    await expect(
        page.getByTestId("timeline-shape-mark-match-previous"),
    ).toBeVisible();
});

test("Make shape match previous page from a diamond takes page 4's mark away in one undo step; on page 2 it says why it can't", async ({
    show,
}) => {
    const { page } = show;
    const { box } = await setUp(show);
    const page2 = await savedPositions(show, 2);
    const trumpets = (rows: Awaited<ReturnType<typeof savedPositions>>) =>
        rows
            .filter((r) => r.id <= 8)
            .sort((a, b) => a.id - b.id)
            .map((r) => `${Math.round(r.x)},${Math.round(r.y)}`);
    const nudged = trumpets(await savedPositions(show, 4));
    expect(nudged).not.toEqual(trumpets(page2));

    // Page 2's mark is the box's first: greyed out, with why. (The timeline
    // follows the playhead, so go there to see its diamond.)
    await goTo(page, "m5");
    await waitForIdle(page);
    await diamond(page, PAGE_2, box).click({ button: "right" });
    const entry = page.getByTestId("timeline-shape-mark-match-previous");
    await expect(entry).toBeVisible();
    await expect(entry).toHaveAttribute("aria-disabled", "true");
    await expect(
        page.getByTestId("timeline-shape-mark-match-previous-reason"),
    ).toHaveText(
        "This is the shape's first page, so there's no previous page to match",
    );
    await page.keyboard.press("Escape");

    // Page 4's, right-clicked from page 2: it runs there
    await diamond(page, PAGE_4, box).click({ button: "right" });
    await expect(entry).toBeVisible();
    await expect(entry).toHaveText("Make shape match previous page");
    await expect(entry).not.toHaveAttribute("aria-disabled", "true");
    await shot(page, "4-diamond-menu");
    await entry.click();

    await expect
        .poll(async () => (await recipes(show)).map((r) => r.beat))
        .toEqual([17, 17]);
    await expect(diamond(page, PAGE_4, box)).toHaveCount(0);
    await expect
        .poll(async () => trumpets(await savedPositions(show, 4)))
        .toEqual(trumpets(page2));
    await expectCanvasMatchesShow(show);

    // One undo step brings the mark and the nudge back
    await waitForIdle(page);
    await page.keyboard.press("ControlOrMeta+z");
    await expect
        .poll(async () => (await recipes(show)).map((r) => r.beat))
        .toEqual([17, 17, 33]);
    await expect
        .poll(async () => trumpets(await savedPositions(show, 4)))
        .toEqual(nudged);
    await expect(diamond(page, PAGE_4, box)).toBeVisible();
});

test("the field's menu on the selected box offers Make shape match previous page at the playhead", async ({
    show,
}) => {
    const { page } = show;
    await setUp(show);
    // Right-click on a trumpet of the selected box, on page 4
    const member = (await drawnMarchers(page)).find((m) => m.id === 1)!;
    await page.mouse.click(member.screen.x, member.screen.y, {
        button: "right",
    });
    const entry = page.getByTestId("field-menu-shapeMatchPreviousPage");
    await expect(entry).toBeVisible();
    await expect(entry).toHaveText("Make shape match previous page");
    await entry.click();
    await expect
        .poll(async () => (await recipes(show)).map((r) => r.beat))
        .toEqual([17, 17]);
});
