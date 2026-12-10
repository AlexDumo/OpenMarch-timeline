import { z } from "zod";
import tolgee from "@/global/singletons/Tolgee";
import { db } from "@/global/database/db";
import { queryClient } from "@/global/queryClient";
import { checkParams, refuse } from "@/commands/runCommand";
import { withTimelineWriteLock } from "@/db-functions/history";
import { getSectionAppearances } from "@/db-functions/sectionAppearance";
import { pagePositionMapFromRows } from "@/components/exporting/utils/exportPagePositions";
import {
    generateDrillChartExportSVGs,
    getFieldImageForExport,
} from "@/components/exporting/utils/svg-generator";
import { allMarchersQueryOptions } from "@/hooks/queries/useMarchers";
import { fieldPropertiesQueryOptions } from "@/hooks/queries/useFieldProperties";
import { readShowTiming } from "@/timeline/showTiming";
import {
    allItemsQueryOptions,
    itemGeometryQueryOptions,
} from "@/hooks/queries/useItems";
import { allCuesQueryOptions } from "@/hooks/queries/useCues";
import { showAssetsQueryOptions } from "@/hooks/queries/useShowAssets";
import { showFieldItemsFrom } from "@/hooks/useShowFieldItems";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import {
    readTimelinePageSnapshot,
    sampleTimelinePagePositions,
} from "@/timeline/timelinePagePositions";
import {
    jsonSchemaOf,
    listingOf,
    readResultSchema,
    type AgentToolSpec,
} from "../agentTool";
import type { AgentImage } from "../protocol";

/**
 * `render_page_preview` (ADR 0022 §3, §6): a page of the open show as a PNG, at most 1600 px on its
 * long side, beside the JSON. It draws the page's drill chart (the field, its lines and the
 * marchers where they stand at the page's end), as the drill chart export does. Read-only.
 */

/** The longest side of a preview, in pixels */
export const PREVIEW_MAX_SIDE = 1600;

const params = z
    .object({
        page: z
            .number()
            .int()
            .describe("The page's id, from the show summary's `pages`."),
    })
    .strict();

const output = readResultSchema({
    page_id: z.number().int(),
    width: z.number().int(),
    height: z.number().int(),
});

/** `svg` drawn into a PNG whose long side is `PREVIEW_MAX_SIDE` at most */
async function rasterize(
    svg: string,
): Promise<{ image: AgentImage; width: number; height: number }> {
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await img.decode();
    const longSide = Math.max(img.naturalWidth, img.naturalHeight, 1);
    const scale = PREVIEW_MAX_SIDE / longSide;
    const width = Math.max(
        1,
        Math.min(PREVIEW_MAX_SIDE, Math.round(img.naturalWidth * scale)),
    );
    const height = Math.max(
        1,
        Math.min(PREVIEW_MAX_SIDE, Math.round(img.naturalHeight * scale)),
    );
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No 2D canvas for the preview");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
            (made) => (made ? resolve(made) : reject(new Error("No PNG"))),
            "image/png",
        ),
    );
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return {
        image: { data: btoa(binary), mimeType: "image/png" },
        width,
        height,
    };
}

export function pagePreviewTool(): AgentToolSpec {
    return {
        listing: listingOf({
            name: "render_page_preview",
            titleKey: "agents.tools.pagePreview.title",
            descriptionKey: "agents.tools.pagePreview.description",
            input: jsonSchemaOf(params, "input"),
            output,
            readOnly: true,
            idempotent: true,
        }),
        output,
        takesShow: false,
        run: async (args) => {
            const parsed = checkParams(params, args);
            if ("refusal" in parsed) return { result: parsed.refusal };
            const { pages, beats } = await readShowTiming(db);
            const page = pages.find((p) => p.id === parsed.data.page);
            if (!page)
                return {
                    result: refuse(
                        "not_found",
                        tolgee.t("commands.refusals.notFound", {
                            param: "page",
                        }),
                        { param: "page", ids: [parsed.data.page] },
                    ),
                };
            const [
                fieldProperties,
                marchers,
                sectionAppearances,
                backgroundImage,
                items,
            ] = await Promise.all([
                queryClient.fetchQuery(fieldPropertiesQueryOptions()),
                queryClient.fetchQuery(allMarchersQueryOptions()),
                getSectionAppearances({ db }),
                getFieldImageForExport(),
                chartItems(beats),
            ]);
            const snapshot = await withTimelineWriteLock(() =>
                readTimelinePageSnapshot(db),
            );
            const rows = await sampleTimelinePagePositions({
                resolver: snapshot.resolver,
                pages: [page],
            });
            const { SVGs } = await generateDrillChartExportSVGs({
                fieldProperties,
                sortedPages: [page],
                marchers,
                marcherPagesMap: pagePositionMapFromRows(rows),
                sectionAppearances,
                backgroundImage,
                gridLines: true,
                halfLines: true,
                individualCharts: false,
                useImagePlaceholder: false,
                items,
            });
            const svg = SVGs[0]?.[0];
            if (!svg) throw new Error("The drill chart came out empty");
            const { image, width, height } = await rasterize(svg);
            return {
                result: {
                    ok: true,
                    summary: tolgee.t("agents.tools.pagePreview.summary"),
                    page_id: page.id,
                    width,
                    height,
                },
                image,
            };
        },
    };
}

/** The show's props, as the drill charts draw them (#1589), with the view settings in use now. */
async function chartItems(beats: Parameters<typeof showFieldItemsFrom>[1]) {
    const [itemRows, geometry, cues, assets] = await Promise.all([
        queryClient.fetchQuery(allItemsQueryOptions()),
        queryClient.fetchQuery(itemGeometryQueryOptions()),
        queryClient.fetchQuery(allCuesQueryOptions()),
        queryClient.fetchQuery(showAssetsQueryOptions()),
    ]);
    return showFieldItemsFrom(
        { itemRows, geometry, cues, assets },
        beats,
        useUiSettingsStore.getState().uiSettings,
    );
}
