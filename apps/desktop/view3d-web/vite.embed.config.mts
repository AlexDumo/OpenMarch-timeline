/**
 * TEMPORARY (see host.ts). Builds only the embeddable viewer, `embed.html`,
 * into `view3d-web/dist-embed`, without the demo shows (they are real
 * shows). See README.md, "Embed" and "Hosting the embed".
 *
 *   VIEW3D_EMBED_ALLOWED_ORIGINS=https://community.example pnpm run view3d-web:build-embed
 *
 * Besides the viewer it writes `version.json` next to `embed.html` and a
 * Cloudflare Pages `_headers` file at the top of `dist-embed`, and puts the
 * Content Security Policy in `embed.html` (`embed/release.ts`).
 * `VIEW3D_EMBED_VERSIONED=1` builds into `dist-embed/v/<commit>/` instead,
 * keeping the other versions there, from a clean checkout only.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, mergeConfig, type Plugin } from "vite";
import base from "./vite.config.mts";
import {
    MAX_SUPPORTED_USER_VERSION,
    MIN_SUPPORTED_USER_VERSION,
    UNKNOWN_USER_VERSIONS,
} from "../electron/database/fileVersion";
import {
    ALLOWED_ORIGINS_ENV,
    embedCsp,
    headersFile,
    parseAllowedOrigins,
    type EmbedVersionInfo,
} from "./embed/release";

const SITE = path.join(__dirname, "dist-embed");

const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: __dirname, encoding: "utf8" }).trim();

/** The commit being built: `VIEW3D_EMBED_COMMIT`, or the checkout's, "-dirty" with local changes. */
function buildCommit(): { commit: string; dirty: boolean } {
    const fromEnv = process.env.VIEW3D_EMBED_COMMIT?.trim();
    if (fromEnv) return { commit: fromEnv, dirty: false };
    try {
        const commit = git("rev-parse", "--short=12", "HEAD");
        const dirty =
            git("status", "--porcelain", "--untracked-files=no") !== "";
        return { commit: dirty ? `${commit}-dirty` : commit, dirty };
    } catch {
        return { commit: "unknown", dirty: true };
    }
}

const origins = parseAllowedOrigins(process.env[ALLOWED_ORIGINS_ENV]);
const { commit, dirty } = buildCommit();
const versioned = ["1", "true", "yes"].includes(
    process.env.VIEW3D_EMBED_VERSIONED?.toLowerCase() ?? "",
);
if (versioned && dirty)
    throw new Error(
        "VIEW3D_EMBED_VERSIONED=1 builds a pinned version: commit or stash local changes first.",
    );
const outDir = versioned ? path.join(SITE, "v", commit) : SITE;

/** The policy, `version.json` and `_headers` (see `embed/release.ts`). */
function embedRelease(): Plugin {
    // The site's top folder, where `_headers` goes: `dist-embed` (or `--outDir`)
    let site = SITE;
    return {
        name: "view3d-embed-release",
        apply: "build",
        configResolved(config) {
            site = versioned
                ? path.resolve(config.build.outDir, "..", "..")
                : path.resolve(config.root, config.build.outDir);
        },
        buildStart() {
            if (origins.length === 0)
                this.warn(
                    `${ALLOWED_ORIGINS_ENV} is empty: this viewer can't fetch a show from any other site (src=parent still works).`,
                );
        },
        // Right after the charset, before anything the policy covers
        transformIndexHtml: (html) =>
            html.replace(
                /(<meta charset="[^"]*"\s*\/?>)/i,
                `$1\n        <meta http-equiv="Content-Security-Policy" content="${embedCsp(origins, { frameAncestors: false })}" />`,
            ),
        generateBundle() {
            const info: EmbedVersionInfo = {
                maxUserVersion: MAX_SUPPORTED_USER_VERSION,
                minUserVersion: MIN_SUPPORTED_USER_VERSION,
                unsupported: [...UNKNOWN_USER_VERSIONS],
                builtAt: new Date().toISOString(),
                commit,
            };
            this.emitFile({
                type: "asset",
                fileName: "version.json",
                source: `${JSON.stringify(info, null, 2)}\n`,
            });
        },
        closeBundle() {
            fs.mkdirSync(site, { recursive: true });
            fs.writeFileSync(path.join(site, "_headers"), headersFile(origins));
        },
    };
}

export default mergeConfig(
    base,
    defineConfig({
        publicDir: false,
        plugins: [embedRelease()],
        build: {
            outDir,
            emptyOutDir: true,
            rollupOptions: { input: path.join(__dirname, "embed.html") },
        },
    }),
    false,
);
