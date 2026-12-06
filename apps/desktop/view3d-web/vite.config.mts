// cspell:words ndarray
/**
 * TEMPORARY (see host.ts). Builds the web preview of the 3D View into
 * `view3d-web/dist`, a static site:
 *
 *   pnpm run view3d-web:dev     # local server
 *   pnpm run view3d-web:build   # then deploy view3d-web/dist
 *
 * `vite.embed.config.mts` builds only the embeddable viewer from it
 * (README.md, "Embed").
 */
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { modelImportWorker, ndarrayAliases } from "../vite.modelImport.mjs";

const desktop = path.join(__dirname, "..");
const webWorker = (file: string) => path.join(desktop, "web", "worker", file);

/**
 * The embed's prepare worker (`embed/prepare.worker.ts`) runs the app's
 * main-process database code on the web editor's stand-ins for Node's
 * modules and Electron, as `vite.web.config.mts` builds the editor's worker.
 * Only that code (and drizzle's migrator) gets them: other workers (the
 * model import's) keep Vite's browser stubs.
 */
const NODE_STAND_INS: [RegExp, string][] = [
    [/^(node:)?fs$/, webWorker("fs.ts")],
    [/^(node:)?path$/, webWorker("path.ts")],
    [/^(node:)?sqlite$/, webWorker("sqlite.ts")],
    [/^(node:)?crypto$/, webWorker("crypto.ts")],
    [/^electron$/, webWorker("electron.ts")],
];
const mainProcessStandIns = (): Plugin => ({
    name: "view3d-web-main-process-stand-ins",
    enforce: "pre",
    resolveId(source, importer) {
        const file = importer?.replace(/\\/g, "/") ?? "";
        const mainProcess =
            file.includes("/web/worker/") ||
            file.includes("/view3d-web/embed/") ||
            // drizzle's migrator reads the migrations folder
            file.includes("/node_modules/drizzle-orm/") ||
            (file.includes("/electron/") &&
                !file.includes("/electron/preload/") &&
                !file.includes("/node_modules/"));
        if (!mainProcess) return null;
        return NODE_STAND_INS.find(([find]) => find.test(source))?.[1] ?? null;
    },
});

export default defineConfig({
    root: __dirname,
    base: "./",
    // The app's .env files: some modules need VITE_API_URL at load.
    envDir: desktop,
    resolve: {
        alias: [
            ...ndarrayAliases,
            // The window's title bar becomes the preview's show picker.
            {
                find: "@/components/titlebar/TitleBar",
                replacement: path.join(__dirname, "WebTitleBar.tsx"),
            },
            { find: "@", replacement: path.join(desktop, "src") },
            {
                find: "@om-electron",
                replacement: path.join(desktop, "electron"),
            },
        ],
    },
    // A browser, not the desktop app: the quality notice gives browser advice.
    define: {
        "import.meta.env.VITE_VIEW3D_WEB_PREVIEW": JSON.stringify("true"),
    },
    // The model import worker's Draco decoder (fork #998), as the app builds it
    // and the embed's prepare worker, an ES module (SQLite's WebAssembly
    // build finds its .wasm from import.meta.url)
    worker: {
        format: "es",
        plugins: () => [mainProcessStandIns(), modelImportWorker()],
    },
    plugins: [tailwindcss(), react(), modelImportWorker()],
    server: { fs: { allow: [path.join(desktop, "..", "..")] } },
    build: {
        outDir: "dist",
        emptyOutDir: true,
        chunkSizeWarningLimit: 4000,
        rollupOptions: {
            input: {
                index: path.join(__dirname, "index.html"),
                embed: path.join(__dirname, "embed.html"),
            },
        },
    },
});
