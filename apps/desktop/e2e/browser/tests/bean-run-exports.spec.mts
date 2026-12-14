// cspell:ignore rawvideo
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { FieldProperties } from "@openmarch/core";
import { test, expect, type Show } from "../fixtures.mjs";
import { waitForField } from "../app.mjs";
import { positionsAtBeat, savedPositions } from "../positions.mjs";

/**
 * The bean run's show exports as video and drill charts (bean council P10). The show is the
 * fixture `bean-run.dots` (`src/components/mobile/utilities/__test__/bean-run/`): a turning box,
 * a walk round a circle, a slide round a smooth closed curve, a bean and a stretched bean, each
 * moving over counts 9 to 17. Both exports must finish without an error (the harness fails a test
 * on any page error), and draw the marchers where playback puts them:
 *
 * - the drill charts (the PDF's input: the harness writes each chart's SVG pages) put every
 *   marcher's dot on its spot at the end of each page;
 * - the video's frames, a few counts into the walk, show one member of each kind where the
 *   resolver puts it then.
 */

const FIXTURE = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../src/components/mobile/utilities/__test__/bean-run",
);
const members = JSON.parse(
    fs.readFileSync(path.join(FIXTURE, "bean-run.json"), "utf8"),
) as {
    members: Record<string, number[]>;
    walk: { start: number; end: number };
};
/** One member of each kind, the first */
const SAMPLED = Object.values(members.members).map((ids) => ids[0]!);
const { start, end } = members.walk;

const FRAME = { width: 1920, height: 1080 };
/** `FIELD_MARGIN_PX` in `videoFrameRenderer.ts`: field units around the fitted field. */
const FIELD_MARGIN = 40;

test.use({ showFile: path.join(FIXTURE, "bean-run.dots") });

const openExport = async (page: Page, tab: "Video" | "Drill Charts") => {
    await page.getByRole("tab", { name: "File" }).click();
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("tab", { name: tab }).click();
};

/** Where a field point lands in a frame of the default framing: the field fitted with its margin, centered. */
async function framePixel(show: Show) {
    const [row] = await show.query<{ json_data: string }>(
        "SELECT json_data FROM field_properties",
    );
    const field = new FieldProperties(JSON.parse(row.json_data));
    const zoom = Math.min(
        FRAME.width / (field.width + FIELD_MARGIN * 2),
        FRAME.height / (field.height + FIELD_MARGIN * 2),
    );
    const panX = (FRAME.width - field.width * zoom) / 2;
    const panY = (FRAME.height - field.height * zoom) / 2;
    return (x: number, y: number) => ({
        x: Math.round(panX + x * zoom),
        y: Math.round(panY + y * zoom),
    });
}

/** The frame shown at `seconds`, as RGB bytes. */
function frameAt(file: string, seconds: number) {
    const rgb = execFileSync(
        "ffmpeg",
        [
            "-v",
            "error",
            "-ss",
            String(seconds),
            "-i",
            file,
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-",
        ],
        { maxBuffer: FRAME.width * FRAME.height * 4 },
    );
    return (at: { x: number; y: number }) => {
        const i = (at.y * FRAME.width + at.x) * 3;
        return [rgb[i], rgb[i + 1], rgb[i + 2]];
    };
}

const xyOf = (
    positions: { id: number; x: number; y: number }[],
    id: number,
) => {
    const p = positions.find((q) => q.id === id)!;
    return [p.x, p.y] as const;
};

/** A marcher's dot: the theme's red, within video compression's error. */
const isDot = ([r, g, b]: number[]) => r - g > 150 && r - b > 150;

test("drill charts put every marcher on its spot at the end of each page", async ({
    show,
}) => {
    test.setTimeout(240_000);
    const { page } = show;
    await waitForField(page);
    await openExport(page, "Drill Charts");
    const exportButton = page
        .getByRole("dialog")
        .getByRole("button", { name: "Export", exact: true });
    await expect(exportButton).toBeEnabled();
    await exportButton.click();
    await expect(page.getByText("Drill charts exported as PDF")).toBeVisible({
        timeout: 200_000,
    });

    const folder = path.join(
        path.dirname(show.videoExportPath),
        "exported-drill-charts",
    );
    const pages = await show.query<{ id: number }>(
        "SELECT id FROM pages ORDER BY start_beat",
    );
    expect(pages.length).toBeGreaterThan(3);
    for (const [index, { id }] of pages.entries()) {
        const svg = fs.readFileSync(
            path.join(folder, `MAIN-${String(index).padStart(2, "0")}.svg`),
            "utf8",
        );
        const dots = new Map(
            [
                ...svg.matchAll(
                    /data-marcher-id="(\d+)" transform="translate\(([-\d.e]+) ([-\d.e]+)\)"/g,
                ),
            ].map((m) => [Number(m[1]), [Number(m[2]), Number(m[3])]]),
        );
        const spots = await savedPositions(show, id);
        expect(dots.size, `page ${id}`).toBe(spots.length);
        for (const spot of spots) {
            const [x, y] = dots.get(spot.id)!;
            expect(
                Math.hypot(x - spot.x, y - spot.y),
                `marcher ${spot.id} on page ${id}`,
            ).toBeLessThan(0.01);
        }
    }
});

test("the video draws each kind where playback puts it, counts into the walk", async ({
    show,
}) => {
    // Every frame is drawn and encoded on this machine
    test.setTimeout(600_000);
    const { page } = show;
    await waitForField(page);
    await openExport(page, "Video");
    await page.getByRole("combobox", { name: /^\d+ fps$/ }).click();
    await page.getByRole("option", { name: "30 fps" }).click();
    const exportButton = page.getByRole("button", {
        name: "Export",
        exact: true,
    });
    await expect(exportButton).toBeEnabled();
    await exportButton.click();
    await expect(page.getByText("Export completed!")).toBeVisible({
        timeout: 560_000,
    });

    const file = show.videoExportPath;
    const pixel = await framePixel(show);
    const before = (await positionsAtBeat(show, start)).positions;
    for (const share of [0.25, 0.5, 0.75]) {
        // Whole counts, half a second each: frame boundaries at 30 fps
        const { seconds, positions } = await positionsAtBeat(
            show,
            start + (end - start) * share,
        );
        const frame = frameAt(file, seconds);
        for (const id of SAMPLED) {
            const at = positions.find((p) => p.id === id)!;
            const drawn = frame(pixel(at.x, at.y));
            expect(
                isDot(drawn),
                `marcher ${id} at ${seconds.toFixed(2)} s: ${drawn.join(", ")}`,
            ).toBe(true);
            // ...and its start spot is field again, unless another member has come onto it
            const was = pixel(...xyOf(before, id));
            const nearest = Math.min(
                ...positions.map((p) => {
                    const q = pixel(p.x, p.y);
                    return Math.hypot(q.x - was.x, q.y - was.y);
                }),
            );
            if (nearest > 12)
                expect(
                    isDot(frame(was)),
                    `marcher ${id} left its start spot by ${seconds.toFixed(2)} s`,
                ).toBe(false);
        }
    }
});
