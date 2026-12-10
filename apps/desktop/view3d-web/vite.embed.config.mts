/**
 * TEMPORARY (see host.ts). Builds only the embeddable viewer, `embed.html`,
 * into `view3d-web/dist-embed`, without the demo shows (they are real
 * shows). See README.md, "Embed".
 *
 *   pnpm run view3d-web:build-embed
 */
import path from "node:path";
import { defineConfig, mergeConfig } from "vite";
import base from "./vite.config.mts";

export default mergeConfig(
    base,
    defineConfig({
        publicDir: false,
        build: {
            outDir: "dist-embed",
            rollupOptions: { input: path.join(__dirname, "embed.html") },
        },
    }),
    false,
);
