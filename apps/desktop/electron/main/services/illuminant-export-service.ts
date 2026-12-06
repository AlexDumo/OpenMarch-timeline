import { app, BrowserWindow, dialog } from "electron";
import { promises as fsPromises } from "node:fs";
import { gzip } from "node:zlib";
import { promisify } from "node:util";
import { basename, dirname, extname, join } from "node:path";
import * as DatabaseServices from "../../database/database.services";
import { getValidAccessToken } from "../auth/token-manager";
import type { HealthCheckResponse } from "../../../src/generated/illuminant-api-contract";
import {
    illuminantExportTooLargeMessage,
    illuminantExportTooManySegmentsMessage,
} from "../../../src/components/exporting/illuminant/illuminantExportLimits";

const gzipAsync = promisify(gzip);

const ILLUMINANT_PRODUCTION_URL = "https://illuminant.openmarch.com";

/**
 * Where lighting exports are sent. A development run can point at another
 * address (a test deployment, or a local service) with `ILLUMINANT_API_URL`.
 * Installed builds ignore it, so a stray environment variable can't send a
 * user's sign-in token anywhere else.
 */
function illuminantApiUrl(): string {
    const override = app.isPackaged
        ? undefined
        : process.env.ILLUMINANT_API_URL;
    return override?.trim().replace(/\/+$/, "") || ILLUMINANT_PRODUCTION_URL;
}

export const ILLUMINANT_SIGN_IN_REQUIRED_MESSAGE =
    "Sign in to OpenMarch to export lighting.";

export type IlluminantHealthCheckResult = { ok: boolean };

export type IlluminantExportResult =
    | { success: true; filePath: string; exportDir: string }
    | { success: false; canceled: true }
    | { success: false; error: string };

export async function checkIlluminantHealth(): Promise<IlluminantHealthCheckResult> {
    try {
        const res = await fetch(`${illuminantApiUrl()}/health`, {
            signal: AbortSignal.timeout(5000),
        });
        if (!res.ok) return { ok: false };
        const body = (await res.json()) as Partial<HealthCheckResponse>;
        return { ok: body?.status === "ok" };
    } catch {
        return { ok: false };
    }
}

async function errorMessageFromResponse(res: Response): Promise<string> {
    try {
        const body = await res.json();
        if (typeof body?.error === "string") return body.error;
    } catch {
        // response wasn't JSON; fall through to the generic message
    }
    return `Export failed with status ${res.status}`;
}

function defaultIlluminantSavePath(): string {
    const dbPath = DatabaseServices.getDbPath();
    const baseDir = dbPath ? dirname(dbPath) : app.getPath("documents");
    const baseName = dbPath ? basename(dbPath, extname(dbPath)) : "untitled";
    return join(baseDir, `${baseName}.illuminant`);
}

export async function exportIlluminantShow(
    requestBody: unknown,
): Promise<IlluminantExportResult> {
    let res: Response;
    // Count first: it is cheap, and it spares serializing a show that is
    // going to be refused anyway.
    const tooManySegments = illuminantExportTooManySegmentsMessage(requestBody);
    if (tooManySegments) {
        return { success: false, error: tooManySegments };
    }
    const body = JSON.stringify(requestBody);
    const byteLength = Buffer.byteLength(body);
    console.log(
        `[illuminant-export] outbound payload size=${byteLength} bytes`,
    );
    const tooLarge = illuminantExportTooLargeMessage(byteLength);
    if (tooLarge) {
        return { success: false, error: tooLarge };
    }
    // The export service only accepts signed-in OpenMarch users.
    const accessToken = await getValidAccessToken();
    if (!accessToken) {
        return { success: false, error: ILLUMINANT_SIGN_IN_REQUIRED_MESSAGE };
    }
    try {
        res = await fetch(`${illuminantApiUrl()}/api/export/v3`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "content-encoding": "gzip",
                authorization: `Bearer ${accessToken}`,
            },
            // Segments repeat a lot, so gzip makes the upload many times
            // smaller.
            body: await gzipAsync(body),
        });
    } catch (error) {
        return {
            success: false,
            error: error instanceof Error ? error.message : String(error),
        };
    }

    if (!res.ok) {
        return { success: false, error: await errorMessageFromResponse(res) };
    }

    const buffer = Buffer.from(await res.arrayBuffer());

    const win = BrowserWindow.getFocusedWindow();
    const saveDialogOptions = {
        title: "Save Illuminant Export",
        defaultPath: defaultIlluminantSavePath(),
        filters: [{ name: "Illuminant Show", extensions: ["illuminant"] }],
    };
    const dialogResult = win
        ? await dialog.showSaveDialog(win, saveDialogOptions)
        : await dialog.showSaveDialog(saveDialogOptions);

    if (dialogResult.canceled || !dialogResult.filePath) {
        return { success: false, canceled: true };
    }

    await fsPromises.writeFile(dialogResult.filePath, buffer);

    return {
        success: true,
        filePath: dialogResult.filePath,
        exportDir: dirname(dialogResult.filePath),
    };
}
