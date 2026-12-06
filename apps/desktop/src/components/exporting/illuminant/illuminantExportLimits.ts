/** The export service refuses uploads larger than this. */
export const MAX_ILLUMINANT_EXPORT_BYTES = 25 * 1024 * 1024;

const formatMegabytes = (bytes: number): string =>
    (bytes / (1024 * 1024)).toFixed(1);

/**
 * Explains an upload that is over the service's size limit, or returns null
 * when the upload fits.
 */
export function illuminantExportTooLargeMessage(
    byteLength: number,
): string | null {
    if (byteLength <= MAX_ILLUMINANT_EXPORT_BYTES) return null;
    return (
        `This show's lighting export is ${formatMegabytes(byteLength)} MB, ` +
        `over the ${formatMegabytes(MAX_ILLUMINANT_EXPORT_BYTES)} MB limit. ` +
        "Shorten or remove some lighting effects and try again."
    );
}

/** The export service refuses shows with more lighting segments than this. */
export const MAX_ILLUMINANT_EXPORT_SEGMENTS = 200_000;

/**
 * Explains a show with more lighting changes than the service accepts, or
 * returns null when the request fits (or isn't a segment request at all).
 */
export function illuminantExportTooManySegmentsMessage(
    request: unknown,
): string | null {
    const scenes = (request as { scenes?: unknown } | null)?.scenes;
    if (!Array.isArray(scenes)) return null;

    let total = 0;
    for (const scene of scenes) {
        const performers = (scene as { performers?: unknown } | null)
            ?.performers;
        if (!Array.isArray(performers)) continue;
        for (const performer of performers) {
            const segments = (performer as { segments?: unknown } | null)
                ?.segments;
            if (Array.isArray(segments)) total += segments.length;
        }
    }

    if (total <= MAX_ILLUMINANT_EXPORT_SEGMENTS) return null;
    return (
        `This show has ${total.toLocaleString("en-US")} lighting changes, ` +
        `over the limit of ${MAX_ILLUMINANT_EXPORT_SEGMENTS.toLocaleString("en-US")}. ` +
        "Shorten or remove some lighting effects and try again."
    );
}

/** Longest show title the export sends; longer titles are cut to this. */
export const MAX_ILLUMINANT_TITLE_LENGTH = 200;
