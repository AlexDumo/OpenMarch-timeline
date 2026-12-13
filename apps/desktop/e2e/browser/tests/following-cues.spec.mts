import type { Page } from "@playwright/test";
import { test, expect, type Show } from "../fixtures.mjs";
import {
    clickMarcher,
    drawnMarchers,
    goTo,
    waitForField,
    waitForIdle,
    waitForSettledField,
} from "../app.mjs";
import { seedShowSql, type SeedPosition } from "../seed.mjs";

// Cues that follow a tag or section (ADR 0015, amendment 2026-12-08; fork #1621). With every
// member of a tag selected, the field menu offers "Soloists tag ▸", whose cues follow the tag:
// they store the tag, not the performers. T1 and T2 are the Soloists; all three are Trumpets.
test.use({
    seedSql: [
        ...seedShowSql({
            beats: 32,
            measureStarts: [1, 5, 9, 13, 17, 21, 25, 29],
            pageStarts: [1, 9, 17],
            marchers: [1, 2, 3].map((id) => ({
                id,
                section: "Trumpet",
                prefix: "T",
                order: id,
            })),
            positions: Array.from({ length: 4 }, (): SeedPosition[] => [
                [1, 400, 300],
                [2, 500, 300],
                [3, 600, 300],
            ]),
        }),
        "INSERT INTO tags (id, name) VALUES (1, 'Soloists')",
        "INSERT INTO marcher_tags (marcher_id, tag_id) VALUES (1, 1), (2, 1)",
    ],
});

const savedCues = (show: Show) =>
    show.query<{
        value: string;
        tag_id: number | null;
        section: string | null;
        performers: number;
    }>(
        `SELECT value, tag_id, section,
            (SELECT count(*) FROM cue_marchers WHERE cue_id = cues.id) AS performers
         FROM cues WHERE type = 'facing' ORDER BY id`,
    );

async function openMenuOn(page: Page, drillNumber: string) {
    const m = (await drawnMarchers(page)).find(
        (d) => d.drillNumber === drillNumber,
    )!;
    await page.mouse.click(m.screen.x, m.screen.y, { button: "right" });
}

test("a tag's cue follows the tag, and only whole tags and sections are offered", async ({
    show,
}) => {
    const { page } = show;
    await waitForField(page);
    await waitForSettledField(page);
    await goTo(page, "m3");

    // Only T1 selected: half the Soloists, a third of the Trumpets, so neither is offered
    await clickMarcher(page, "T1");
    await openMenuOn(page, "T1");
    await expect(page.getByTestId("field-menu-facing")).toBeVisible();
    await expect(page.getByTestId("field-menu-group-tag-1")).toHaveCount(0);
    await expect(
        page.getByTestId("field-menu-group-section-Trumpet"),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Both Soloists: "Soloists tag ▸ Facing ▸ Back" makes one cue that follows the tag
    await clickMarcher(page, "T2", { add: true });
    await openMenuOn(page, "T1");
    await expect(page.getByTestId("field-menu-group-tag-1")).toHaveText(
        /Soloists tag/,
    );
    await page.getByTestId("field-menu-group-tag-1").hover();
    await page.getByTestId("field-menu-group-tag-1-facing").hover();
    await page.getByTestId("field-menu-group-tag-1-facingBack").click();
    await waitForIdle(page);
    await expect
        .poll(() => savedCues(show))
        .toEqual([
            {
                value: "builtin:facing.back",
                tag_id: 1,
                section: null,
                performers: 0,
            },
        ]);

    // The field turns the tag's members, and only them
    await page.getByTestId("field-display-overlays").click();
    await page.getByTestId("field-display-facing").click();
    await page.keyboard.press("Escape");
    await expect
        .poll(async () =>
            Object.fromEntries(
                (await drawnMarchers(page)).map((m) => [
                    m.drillNumber,
                    m.facing,
                ]),
            ),
        )
        .toEqual({ T1: 180, T2: 180, T3: 0 });

    // Everyone selected: the Trumpet section is offered too, and its cue follows the section
    await clickMarcher(page, "T3", { add: true });
    await openMenuOn(page, "T3");
    await page.getByTestId("field-menu-group-section-Trumpet").hover();
    await page.getByTestId("field-menu-group-section-Trumpet-facing").hover();
    await page
        .getByTestId("field-menu-group-section-Trumpet-facingSide1")
        .click();
    await waitForIdle(page);
    await expect
        .poll(async () => (await savedCues(show)).map((c) => c.section))
        .toEqual([null, "Trumpet"]);
});
