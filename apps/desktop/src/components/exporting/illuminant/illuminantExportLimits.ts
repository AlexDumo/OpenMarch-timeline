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
