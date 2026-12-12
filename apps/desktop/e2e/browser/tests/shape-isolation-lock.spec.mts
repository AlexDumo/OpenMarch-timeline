import { test, expect, type Show } from "../fixtures.mjs";
import {
    clickMarcher,
    drawnMarchers,
    goTo,
    selectedDrillNumbers,
    setUiSettings,
    waitForField,
    waitForIdle,
} from "../app.mjs";
import { seedShowSql } from "../seed.mjs";
import { isolate } from "../timeline.mjs";

// A shape locked while a move is isolated (ADR 0006 §3, "Isolates"). Four marchers walk over
// page 2's move ([9, 17)) in two legs: into a 2 × 2 group at beat 13 (measure 4), where a group
// recipe stands, then on to page 2's flag. Isolating that move with the playhead on beat 13, the
// shape is drawn and its members are in the move, but the move ends at 17, not at the shape's
// count: its floating editor is greyed out and says why, a nudge moves nobody and lights the
// reason up, and Ungroup in the field's menu is greyed out with the same reason. Out of
// isolation it can be edited again.
//
// A locked open Line the same way: right-clicked between two marchers, Split here is greyed out
// with the reason, and nothing is split.
//
// A shape with members in another move (owner, 2026-12-11): T3 and T4 walk onto it in a move of
// their own over page 2, so isolating page 2's move fades them. A click on faded T3 selects the
// whole shape, with its editor greyed out and the reason under it; a drag of faded T4 moves nobody
// and lights the reason up; Escape clears the selection.
//
// Pages flag at beats 9, 17 and 25 (measures 3, 5 and 7), four beats a measure.
const SPOTS: [number, number, number][] = [
    [1, 600, 300],
    [2, 640, 300],
    [3, 600, 340],
    [4, 640, 340],
];
const GROUP = {
    center: { x: 620, y: 320 },
    rotation: 0,
    points: [
        { x: -20, y: -20 },
        { x: 20, y: -20 },
        { x: -20, y: 20 },
        { x: 20, y: 20 },
    ],
    spots: 4,
};
const REASON =
    "This shape has marchers in other moves. Edit it outside isolation.";

/**
 * The show for a shape of `kind` (at its `version`) and `params` over four marchers at `spots` at
 * beat 13, partway through page 2's move in two legs
 */
const seedSql = (
    spots: readonly [number, number, number][],
    kind: string,
    version: number,
    params: object,
): string[] => {
    const start: [number, number, number][] = spots.map(([id], i) => [
        id,
        400 + 40 * i,
        200,
    ]);
    const on: [number, number, number][] = spots.map(([id, x, y]) => [
        id,
        x + 120,
        y + 80,
    ]);
    return [
        ...seedShowSql({
            beats: 32,
            measureStarts: [1, 5, 9, 13, 17, 21, 25, 29],
            pageStarts: [1, 9, 17],
            marchers: spots.map(([id]) => ({
                id,
                section: "Trumpet",
                prefix: "T",
                order: id,
            })),
            positions: [start, start, on, on],
        }),
        // Page 2's move in two legs: onto the shape at beat 13, then on to page 2's flag
        "UPDATE timeline_assignments SET end_beat = 13 WHERE transition_id = 2",
        "UPDATE timeline_transitions SET end_beat = 13 WHERE id = 2",
        `UPDATE timeline_slot_destinations SET
             x = (CASE slot_index ${spots.map(([, x], i) => `WHEN ${i} THEN ${x}`).join(" ")} END),
             y = (CASE slot_index ${spots.map(([, , y], i) => `WHEN ${i} THEN ${y}`).join(" ")} END)
         WHERE transition_id = 2`,
        `INSERT INTO timeline_transitions (id, timeline_id, slot_count, start_beat, end_beat)
         VALUES (4, 2, 4, 13, 17)`,
        `INSERT INTO timeline_slot_destinations (transition_id, slot_index, x, y)
         VALUES ${on.map(([, x, y], i) => `(4, ${i}, ${x}, ${y})`).join(", ")}`,
        `INSERT INTO timeline_assignments (marcher_id, transition_id, slot_index, start_beat, end_beat)
         VALUES ${spots.map(([id], i) => `(${id}, 4, ${i}, 13, 17)`).join(", ")}`,
        // The shape placed at beat 13
        `INSERT INTO timeline_shape_recipes (id, beat, shape_key, kind, kind_version, params, order_mode, reverse)
         VALUES (1, 13, 1, '${kind}', ${version}, '${JSON.stringify(params)}', 'nearest', 0)`,
        `INSERT INTO timeline_shape_recipe_marchers (recipe_id, marcher_id, slot, x, y)
         VALUES ${spots.map(([id, x, y], i) => `(1, ${id}, ${i}, ${x}, ${y})`).join(", ")}`,
        "DELETE FROM timeline_change_log",
    ];
};

test.use({ seedSql: seedSql(SPOTS, "group", 1, GROUP) });

/** Where screenshots for review go, when set (`SHAPE_LOCK_SHOTS=/mnt/ssd/...`) */
const SHOTS = process.env.SHAPE_LOCK_SHOTS;

/** Every saved position: the moves' slots and the homes */
const saved = async (show: Show) => [
    ...(await show.query(
        "SELECT transition_id, slot_index, x, y FROM timeline_slot_destinations ORDER BY transition_id, slot_index",
    )),
    ...(await show.query(
        "SELECT id, home_x, home_y FROM marchers ORDER BY id",
    )),
];

/** Clicks member `drillNumber`, which selects its shape */
async function selectShape(show: Show, drillNumber: string) {
    const { page } = show;
    await expect(async () => {
        await clickMarcher(page, drillNumber);
        await expect(page.getByTestId("placed-box-readout")).toBeVisible({
            timeout: 1000,
        });
    }).toPass();
}

test("isolating a move its members don't arrive at the shape's count in greys out its editor, keys and Ungroup, saying why", async ({
    show,
}) => {
    const { page } = show;
    await setUiSettings(page, { shapes: "always" });
    await waitForField(page);
    await expect.poll(async () => (await drawnMarchers(page)).length).toBe(4);

    // Page 2's move isolated, the playhead on beat 13: the shape stands there, partway through
    // (The timeline's page boxes start at a beat's index: beat 9 is index 8)
    await isolate(page, 8);
    await goTo(page, "m4");
    await waitForIdle(page);
    await selectShape(show, "T1");

    const bar = page.getByTestId("placed-box-readout-bar");
    await expect(bar).toHaveAttribute("data-locked", "true");
    await expect(bar).toHaveAttribute("aria-disabled", "true");
    const note = page.getByTestId("shape-locked-note");
    await expect(note).toHaveText(REASON);
    if (SHOTS) {
        // The pointer over the shape, so the editor isn't faded as when it's away
        const t1 = (await drawnMarchers(page)).find(
            (m) => m.drillNumber === "T1",
        )!;
        await page.mouse.move(t1.screen.x + 2, t1.screen.y + 2);
        await page.waitForTimeout(300);
        await page.screenshot({ path: `${SHOTS}/shape-locked.png` });
    }

    // A nudge moves nobody, and lights the reason up instead
    const before = await saved(show);
    await page.keyboard.press("ArrowUp");
    await expect(note).toHaveAttribute("data-flash", "true");
    await waitForIdle(page);
    expect(await saved(show)).toEqual(before);

    // Ungroup in the field's menu is greyed out with the same reason
    await expect(async () => {
        const t2 = (await drawnMarchers(page)).find(
            (m) => m.drillNumber === "T2",
        )!;
        await page.mouse.click(t2.screen.x, t2.screen.y, { button: "right" });
        await expect(page.getByTestId("field-menu-shapeUngroup")).toBeVisible({
            timeout: 1000,
        });
    }).toPass();
    const ungroup = page.getByTestId("field-menu-shapeUngroup");
    await expect(ungroup).toHaveAttribute("aria-disabled", "true");
    await ungroup.hover();
    await expect(page.getByRole("tooltip")).toContainText(REASON);
    if (SHOTS)
        await page.screenshot({ path: `${SHOTS}/shape-locked-menu.png` });
    await page.keyboard.press("Escape");
    expect(await show.query("SELECT kind FROM timeline_shape_recipes")).toEqual(
        [{ kind: "group" }],
    );

    // Out of isolation, the shape can be edited again
    await page
        .getByTestId("timeline-isolation-bar")
        .getByRole("button", { name: /Done/ })
        .click();
    await expect(page.getByTestId("timeline-isolation-bar")).toBeHidden();
    await goTo(page, "m4");
    await waitForIdle(page);
    // A click picks the marcher alone here; the Inspector's Select shape takes the whole shape
    await clickMarcher(page, "T1");
    await page.getByRole("button", { name: "Select shape" }).click();
    await expect(page.getByTestId("placed-box-readout")).toBeVisible();
    await expect(
        page.getByTestId("placed-box-readout-bar"),
    ).not.toHaveAttribute("data-locked", "true");
    await expect(page.getByTestId("shape-locked-note")).toHaveCount(0);
});

/** Four marchers in a row at beat 13, 40 apart, on an open Line */
const ROW: [number, number, number][] = [
    [1, 600, 300],
    [2, 640, 300],
    [3, 680, 300],
    [4, 720, 300],
];
const LINE = {
    points: [
        { x: 600, y: 300, tension: 0 },
        { x: 720, y: 300, tension: 0 },
    ],
    spacing: { mode: "fit" },
    spots: 4,
};

test.describe("a locked open Line", () => {
    test.use({ seedSql: seedSql(ROW, "line", 2, LINE) });

    test("right-clicked between two marchers in isolation, Split here is greyed out, saying why", async ({
        show,
    }) => {
        const { page } = show;
        await setUiSettings(page, { shapes: "always" });
        await waitForField(page);
        await expect
            .poll(async () => (await drawnMarchers(page)).length)
            .toBe(4);
        await isolate(page, 8);
        await goTo(page, "m4");
        await waitForIdle(page);
        await selectShape(show, "T1");
        await expect(
            page.getByTestId("placed-box-readout-bar"),
        ).toHaveAttribute("data-locked", "true");

        // Between T2 and T3, on the line
        await expect(async () => {
            const drawn = await drawnMarchers(page);
            const t2 = drawn.find((m) => m.drillNumber === "T2")!;
            const t3 = drawn.find((m) => m.drillNumber === "T3")!;
            await page.mouse.click(
                (t2.screen.x + t3.screen.x) / 2,
                (t2.screen.y + t3.screen.y) / 2,
                { button: "right" },
            );
            await expect(
                page.getByTestId("field-menu-shapeSplitHere"),
            ).toBeVisible({ timeout: 1000 });
        }).toPass();
        const split = page.getByTestId("field-menu-shapeSplitHere");
        await expect(split).toHaveAttribute("aria-disabled", "true");
        await split.hover();
        await expect(page.getByRole("tooltip")).toContainText(REASON);
        if (SHOTS)
            await page.screenshot({
                path: `${SHOTS}/shape-locked-split.png`,
            });
        // A click on it splits nothing
        await split.click({ force: true });
        await waitForIdle(page);
        expect(
            await show.query("SELECT kind FROM timeline_shape_recipes"),
        ).toEqual([{ kind: "line" }]);
    });
});

const SPLIT_START: [number, number, number][] = SPOTS.map(([id], i) => [
    id,
    400 + 40 * i,
    200,
]);
/** Page 2's move keeps T1 and T2; T3 and T4 get a move of their own over the same counts */
const SPLIT_SEED = [
    ...seedShowSql({
        beats: 32,
        measureStarts: [1, 5, 9, 13, 17, 21, 25, 29],
        pageStarts: [1, 9, 17],
        marchers: SPOTS.map(([id]) => ({
            id,
            section: "Trumpet",
            prefix: "T",
            order: id,
        })),
        positions: [SPLIT_START, SPLIT_START, SPOTS, SPOTS],
    }),
    "DELETE FROM timeline_assignments WHERE transition_id = 2 AND marcher_id IN (3, 4)",
    "DELETE FROM timeline_slot_destinations WHERE transition_id = 2 AND slot_index IN (2, 3)",
    "UPDATE timeline_transitions SET slot_count = 2 WHERE id = 2",
    "INSERT INTO timelines (id, start_beat, end_beat) VALUES (10, 9, 17)",
    `INSERT INTO timeline_transitions (id, timeline_id, slot_count, start_beat, end_beat)
     VALUES (10, 10, 2, 9, 17)`,
    "INSERT INTO timeline_slot_destinations (transition_id, slot_index, x, y) VALUES (10, 0, 600, 340), (10, 1, 640, 340)",
    `INSERT INTO timeline_assignments (marcher_id, transition_id, slot_index, start_beat, end_beat)
     VALUES (3, 10, 0, 9, 17), (4, 10, 1, 9, 17)`,
    // The group placed at page 2's flag
    `INSERT INTO timeline_shape_recipes (id, beat, shape_key, kind, kind_version, params, order_mode, reverse)
     VALUES (1, 17, 1, 'group', 1, '${JSON.stringify(GROUP)}', 'nearest', 0)`,
    `INSERT INTO timeline_shape_recipe_marchers (recipe_id, marcher_id, slot, x, y)
     VALUES ${SPOTS.map(([id, x, y], i) => `(1, ${id}, ${i}, ${x}, ${y})`).join(", ")}`,
    "DELETE FROM timeline_change_log",
];

test.describe("a shape with members in another move", () => {
    test.use({ seedSql: SPLIT_SEED });

    test("a click on a faded member selects the whole shape, greyed out and saying why; a drag moves nobody", async ({
        show,
    }) => {
        const { page } = show;
        // The default Shapes setting: no outline is drawn until the shape is selected, so the
        // click lands on the member itself
        await waitForField(page);
        await expect
            .poll(async () => (await drawnMarchers(page)).length)
            .toBe(4);
        // Page 2's move isolated, the playhead at its end, where the shape stands: T3 and T4 fade
        await isolate(page, 8);
        await goTo(page, "m5");
        await waitForIdle(page);
        await expect
            .poll(async () =>
                (await drawnMarchers(page))
                    .filter((m) => m.dimmed)
                    .map((m) => m.drillNumber)
                    .sort(),
            )
            .toEqual(["T3", "T4"]);

        // A click on faded T3 selects the whole shape, its editor greyed out with the reason
        await expect(async () => {
            await clickMarcher(page, "T3");
            await expect(page.getByTestId("placed-box-readout")).toBeVisible({
                timeout: 1000,
            });
        }).toPass();
        expect((await selectedDrillNumbers(page)).sort()).toEqual([
            "T1",
            "T2",
            "T3",
            "T4",
        ]);
        const bar = page.getByTestId("placed-box-readout-bar");
        await expect(bar).toHaveAttribute("data-locked", "true");
        const note = page.getByTestId("shape-locked-note");
        await expect(note).toHaveText(REASON);
        // The inspector's Arrange tools aren't offered for it
        await expect(page.getByTestId("arrange-section")).toHaveCount(0);
        if (SHOTS) {
            const t3 = (await drawnMarchers(page)).find(
                (m) => m.drillNumber === "T3",
            )!;
            await page.mouse.move(t3.screen.x + 2, t3.screen.y + 2);
            await page.waitForTimeout(300);
            await page.screenshot({ path: `${SHOTS}/shape-locked-select.png` });
        }

        // A drag of faded T4 moves nobody, and lights the reason up
        const before = await saved(show);
        const t4 = (await drawnMarchers(page)).find(
            (m) => m.drillNumber === "T4",
        )!;
        await page.mouse.move(t4.screen.x, t4.screen.y);
        await page.mouse.down();
        await page.mouse.move(t4.screen.x + 40, t4.screen.y + 40, {
            steps: 4,
        });
        await expect(note).toHaveAttribute("data-flash", "true");
        await page.mouse.up();
        await waitForIdle(page);
        expect(await saved(show)).toEqual(before);
        // A nudge is off too
        await page.keyboard.press("ArrowUp");
        await waitForIdle(page);
        expect(await saved(show)).toEqual(before);

        // Escape clears the selection
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("placed-box-readout")).toBeHidden();
        expect(await selectedDrillNumbers(page)).toEqual([]);
    });
});
