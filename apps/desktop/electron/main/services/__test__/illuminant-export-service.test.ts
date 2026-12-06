import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { exportIlluminantShow } from "../illuminant-export-service";

const getValidAccessToken = vi.fn<() => Promise<string | null>>();
const showSaveDialog = vi.fn();
const writeFile = vi.fn();

const electronApp = vi.hoisted(() => ({
    getPath: () => "/tmp",
    isPackaged: true,
}));

vi.mock("electron", () => ({
    app: electronApp,
    BrowserWindow: { getFocusedWindow: () => null },
    dialog: { showSaveDialog: (...args: unknown[]) => showSaveDialog(...args) },
}));
vi.mock("node:fs", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:fs")>();
    const promises = {
        ...actual.promises,
        writeFile: (...args: unknown[]) => writeFile(...args),
    };
    return { ...actual, default: { ...actual, promises }, promises };
});
vi.mock("../../../database/database.services", () => ({
    getDbPath: () => "/shows/spring.dots",
}));
vi.mock("../../auth/token-manager", () => ({
    getValidAccessToken: () => getValidAccessToken(),
}));

const fetchMock = vi.fn<typeof fetch>();

describe("exportIlluminantShow", () => {
    beforeEach(() => {
        vi.stubGlobal("fetch", fetchMock);
        fetchMock.mockResolvedValue(
            new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
        );
        showSaveDialog.mockResolvedValue({
            canceled: false,
            filePath: "/shows/spring.illuminant",
        });
        getValidAccessToken.mockResolvedValue("id-token");
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
        vi.clearAllMocks();
        electronApp.isPackaged = true;
    });

    it("sends to another address in a development run when asked", async () => {
        electronApp.isPackaged = false;
        vi.stubEnv("ILLUMINANT_API_URL", "https://test.example/");
        await exportIlluminantShow({ scenes: [] });
        expect(fetchMock.mock.calls[0]![0]).toBe(
            "https://test.example/api/export/v3",
        );
    });

    it("ignores the address override in an installed build", async () => {
        vi.stubEnv("ILLUMINANT_API_URL", "https://test.example/");
        await exportIlluminantShow({ scenes: [] });
        expect(fetchMock.mock.calls[0]![0]).toBe(
            "https://illuminant.openmarch.com/api/export/v3",
        );
    });

    it("posts to v3 with the sign-in token and saves the file", async () => {
        const result = await exportIlluminantShow({ scenes: [] });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const [url, init] = fetchMock.mock.calls[0]!;
        expect(url).toBe("https://illuminant.openmarch.com/api/export/v3");
        expect(init?.headers).toMatchObject({
            authorization: "Bearer id-token",
            "content-encoding": "gzip",
        });
        expect(
            JSON.parse(gunzipSync(init?.body as Buffer).toString("utf8")),
        ).toEqual({ scenes: [] });
        expect(writeFile).toHaveBeenCalledWith(
            "/shows/spring.illuminant",
            Buffer.from([1, 2, 3]),
        );
        expect(result).toEqual({
            success: true,
            filePath: "/shows/spring.illuminant",
            exportDir: "/shows",
        });
    });

    it("asks the user to sign in, and sends nothing, when signed out", async () => {
        getValidAccessToken.mockResolvedValue(null);

        expect(await exportIlluminantShow({ scenes: [] })).toEqual({
            success: false,
            error: "Sign in to OpenMarch to export lighting.",
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("refuses an upload over the size limit without sending it", async () => {
        const result = await exportIlluminantShow({
            padding: "x".repeat(26 * 1024 * 1024),
        });

        expect(result).toMatchObject({ success: false });
        expect((result as { error: string }).error).toContain(
            "over the 25.0 MB limit",
        );
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("refuses a show with too many lighting changes without sending it", async () => {
        const segments = Array.from({ length: 200_001 }, () => ({
            type: "solid",
            color: "#ffffff",
            durationMs: 1,
        }));
        const result = await exportIlluminantShow({
            scenes: [{ performers: [{ segments }] }],
        });

        expect(result).toEqual({
            success: false,
            error:
                "This show has 200,001 lighting changes, over the limit of 200,000. " +
                "Shorten or remove some lighting effects and try again.",
        });
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("passes on the service's error message", async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify({ error: "Sign-in expired." }), {
                status: 401,
            }),
        );

        expect(await exportIlluminantShow({ scenes: [] })).toEqual({
            success: false,
            error: "Sign-in expired.",
        });
    });
});
