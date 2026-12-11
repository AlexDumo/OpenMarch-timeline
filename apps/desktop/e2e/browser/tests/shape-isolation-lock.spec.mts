import { test, expect, type Show } from "../fixtures.mjs";
import {
    clickMarcher,
    drawnMarchers,
    goTo,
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
const START: [number, number, number][] = SPOTS.map(([id], i) => [
    id,
    400 + 40 * i,
    200,
]);
const ON: [number, number, number][] = SPOTS.map(([id, x, y]) => [
    id,
    x + 120,
    y + 80,
]);
const REASON =
    "This shape has marchers in other moves. Edit it outside isolation.";

test.use({
    seedSql: [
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
            positions: [START, START, ON, ON],
        }),
        // Page 2's move in two legs: onto the group at beat 13, then on to page 2's flag
        "UPDATE timeline_assignments SET end_beat = 13 WHERE transition_id = 2",
        "UPDATE timeline_transitions SET end_beat = 13 WHERE id = 2",
        `UPDATE timeline_slot_destinations SET
             x = (CASE slot_index ${SPOTS.map(([, x], i) => `WHEN ${i} THEN ${x}`).join(" ")} END),
             y = (CASE slot_index ${SPOTS.map(([, , y], i) => `WHEN ${i} THEN ${y}`).join(" ")} END)
         WHERE transition_id = 2`,
        `INSERT INTO timeline_transitions (id, timeline_id, slot_count, start_beat, end_beat)
         VALUES (4, 2, 4, 13, 17)`,
        `INSERT INTO timeline_slot_destinations (transition_id, slot_index, x, y)
         VALUES ${ON.map(([, x, y], i) => `(4, ${i}, ${x}, ${y})`).join(", ")}`,
        `INSERT INTO timeline_assignments (marcher_id, transition_id, slot_index, start_beat, end_beat)
         VALUES ${SPOTS.map(([id], i) => `(${id}, 4, ${i}, 13, 17)`).join(", ")}`,
        // The group placed at beat 13
        `INSERT INTO timeline_shape_recipes (id, beat, shape_key, kind, kind_version, params, order_mode, reverse)
         VALUES (1, 13, 1, 'group', 1, '${JSON.stringify(GROUP)}', 'nearest', 0)`,
        `INSERT INTO timeline_shape_recipe_marchers (recipe_id, marcher_id, slot, x, y)
         VALUES ${SPOTS.map(([id, x, y], i) => `(1, ${id}, ${i}, ${x}, ${y})`).join(", ")}`,
        "DELETE FROM timeline_change_log",
    ],
});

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
