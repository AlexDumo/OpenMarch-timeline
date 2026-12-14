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
 *   marcher's dot on its spot at the end of each page, and one member of each kind's individual
 *   chart draws the walk it takes over counts 9 to 17: its line passes where the resolver puts
 *   the marcher at every count, and its midpoint is where the marcher is at count 13;
 * - the video's frames, a few counts into the walk, show one member of each kind where the
 *   resolver puts it then. The video is of the show up to the walk's end only, at 720p: every
 *   frame is drawn and encoded on the CPU, and this runs in the fast browser checks.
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

const FRAME = { width: 1280, height: 720 };
/** `FIELD_MARGIN_PX` in `videoFrameRenderer.ts`: field units around the fitted field. */
const FIELD_MARGIN = 40;

test.use({ showFile: path.join(FIXTURE, "bean-run.dots") });

/** Field units, from steps */
async function fieldOf(show: Show) {
    const [row] = await show.query<{ json_data: string }>(
        "SELECT json_data FROM field_properties",
    );
    return new FieldProperties(JSON.parse(row.json_data));
}

const openExport = async (page: Page, tab: "Video" | "Drill Charts") => {
    await page.getByRole("tab", { name: "File" }).click();
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("tab", { name: tab }).click();
};

/** Where a field point lands in a frame of the default framing: the field fitted with its margin, centered. */
async function framePixel(show: Show) {
    const field = await fieldOf(show);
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

type XY = { x: number; y: number };

/** The distance from `p` to the polyline through `points` */
function distanceToLine(points: readonly XY[], p: XY) {
    let best = Infinity;
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!;
        const b = points[i]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const length2 = dx * dx + dy * dy;
        const t =
            length2 === 0
                ? 0
                : Math.max(
                      0,
                      Math.min(
                          1,
                          ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2,
                      ),
                  );
        best = Math.min(
            best,
            Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y),
        );
    }
    return best;
}

/** Points along SVG path data, close enough together to stand for it, by the browser's own path geometry */
const pointsAlong = (page: Page, d: string) =>
    page.evaluate((data) => {
        const svg = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "svg",
        );
        const path = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "path",
        );
        path.setAttribute("d", data);
        svg.appendChild(path);
        document.body.appendChild(svg);
        const length = path.getTotalLength();
        const count = Math.max(2, Math.ceil(length / 0.25));
        const points = Array.from({ length: count + 1 }, (_, i) => {
            const at = path.getPointAtLength((length * i) / count);
            return { x: at.x, y: at.y };
        });
        svg.remove();
        return points;
    }, d);

/** Exports the drill charts, the full field's or each marcher's own, and gives the folder of their SVG pages */
async function exportDrillCharts(show: Show, individual: boolean) {
    const { page } = show;
    await waitForField(page);
    await openExport(page, "Drill Charts");
    if (individual)
        await page
            .locator("label", { hasText: "Individual Drill Charts" })
            .locator("xpath=..")
            .getByRole("checkbox")
            .click();
    const exportButton = page
        .getByRole("dialog")
        .getByRole("button", { name: "Export", exact: true });
    await expect(exportButton).toBeEnabled();
    await exportButton.click();
    await expect(page.getByText("Drill charts exported as PDF")).toBeVisible({
        timeout: 200_000,
    });
    return path.join(
        path.dirname(show.videoExportPath),
        "exported-drill-charts",
    );
}

const pagesOf = (show: Show) =>
    show.query<{ id: number; start_beat: number }>(
        "SELECT id, start_beat FROM pages ORDER BY start_beat",
    );

/**
 * The walk `svg`, an individual chart, draws for marcher `id` from count `start` to `end`: a line
 * from where playback puts the marcher at the start to where it ends, passing where playback puts
 * it at every count, with its midpoint mark where the marcher is halfway. `at` gives a position as
 * the chart sees it.
 */
async function expectWalkDrawn(
    page: Page,
    svg: string,
    id: number,
    at: (beat: number, id: number) => Promise<XY>,
    within: number,
) {
    const from = await at(start, id);
    const lines = await Promise.all(
        [...svg.matchAll(/<path d="([^"]+)" fill="none"/g)].map((m) =>
            pointsAlong(page, m[1]!),
        ),
    );
    const walk = lines.find(
        (points) =>
            Math.hypot(points[0]!.x - from.x, points[0]!.y - from.y) < within,
    );
    expect(walk, `marcher ${id}: a walked line from its start`).toBeDefined();
    const to = await at(end, id);
    const last = walk!.at(-1)!;
    expect(
        Math.hypot(last.x - to.x, last.y - to.y),
        `marcher ${id}: the line ends on its spot`,
    ).toBeLessThan(within);
    for (let beat = start + 1; beat < end; beat++)
        expect
            .soft(
                distanceToLine(walk!, await at(beat, id)),
                `marcher ${id} at count ${beat}: off the drawn line`,
            )
            .toBeLessThan(within);
    const mid = await at((start + end) / 2, id);
    const marks = [
        ...svg.matchAll(
            /<circle cx="([-\d.e]+)" cy="([-\d.e]+)" r="[\d.]+" fill="rgb\(255,255,255\)"/g,
        ),
    ].map((m) => Math.hypot(Number(m[1]) - mid.x, Number(m[2]) - mid.y));
    expect
        .soft(
            Math.min(...marks),
            `marcher ${id}: the midpoint mark at count ${(start + end) / 2}`,
        )
        .toBeLessThan(within);
}

test.describe("drill charts", () => {
    test.setTimeout(240_000);

    test("put every marcher on its spot at the end of each page", async ({
        show,
    }) => {
        const folder = await exportDrillCharts(show, false);
        const pages = await pagesOf(show);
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

    test("draw each kind's walk where playback walks it", async ({ show }) => {
        const folder = await exportDrillCharts(show, true);
        const pages = await pagesOf(show);
        // The individual chart of the page the walk ends on draws the path from the
        // previous page's spot, turned to the performers' view the chart is seen from
        const field = await fieldOf(show);
        const seen = ({ x, y }: XY) => ({
            x: field.width - x,
            y: field.height - y,
        });
        const within = 0.01 * field.pixelsPerStep;
        const walkPage = pages.findIndex((p) => p.start_beat === start);
        expect(walkPage).toBeGreaterThan(0);
        const drill = new Map(
            (
                await show.query<{
                    id: number;
                    drill_prefix: string;
                    drill_order: number;
                }>("SELECT id, drill_prefix, drill_order FROM marchers")
            ).map((m) => [m.id, `${m.drill_prefix}${m.drill_order}`]),
        );
        const at = async (beat: number, id: number) =>
            seen(
                (await positionsAtBeat(show, beat)).positions.find(
                    (p) => p.id === id,
                )!,
            );
        for (const id of SAMPLED) {
            const svg = fs.readFileSync(
                path.join(
                    folder,
                    `${drill.get(id)}-${String(walkPage).padStart(2, "0")}.svg`,
                ),
                "utf8",
            );
            await expectWalkDrawn(show.page, svg, id, at, within);
        }
    });
});

test.describe("video", () => {
    // The show up to the walk's end: the pages after it are deleted, and the page the walk
    // ends on is the last (its counts are the utility's last page counts)
    test.use({
        seedSql: [
            `UPDATE timeline_page_moves SET page_id = NULL WHERE page_id IN (SELECT id FROM pages WHERE start_beat > ${start})`,
            `DELETE FROM pages WHERE start_beat > ${start}`,
            `UPDATE utility SET last_page_counts = ${end - start}`,
        ],
    });

    test("draws each kind where playback puts it, counts into the walk", async ({
        show,
    }) => {
        test.setTimeout(240_000);
        const { page } = show;
        await waitForField(page);
        await openExport(page, "Video");
        await page.getByRole("combobox", { name: /^(720p|1080p|4K)$/ }).click();
        await page.getByRole("option", { name: "720p" }).click();
        await page.getByRole("combobox", { name: /^\d+ fps$/ }).click();
        await page.getByRole("option", { name: "30 fps" }).click();
        const exportButton = page.getByRole("button", {
            name: "Export",
            exact: true,
        });
        await expect(exportButton).toBeEnabled();
        await exportButton.click();
        await expect(page.getByText("Export completed!")).toBeVisible({
            timeout: 200_000,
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
                if (nearest > 8)
                    expect(
                        isDot(frame(was)),
                        `marcher ${id} left its start spot by ${seconds.toFixed(2)} s`,
                    ).toBe(false);
            }
        }
    });
});
