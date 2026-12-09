/**
 * TEMPORARY (see ../host.ts). What the embed build writes besides the viewer
 * (`../vite.embed.config.mts`, README.md "Hosting"): the Content Security
 * Policy that keeps the viewer to its own files and the show's host, as a
 * `<meta>` in `embed.html` and in a Cloudflare Pages `_headers` file, and
 * `version.json`, which says what file versions the build opens.
 *
 * Runs in Node at build time: nothing here may touch the DOM.
 */

/** The env var naming the sites that frame the viewer and serve its shows. */
export const ALLOWED_ORIGINS_ENV = "VIEW3D_EMBED_ALLOWED_ORIGINS";

/**
 * Reads `VIEW3D_EMBED_ALLOWED_ORIGINS`: origins (`https://community.example`)
 * separated by commas or spaces. Throws on anything that isn't a bare http(s)
 * origin, so a typo fails the build instead of locking the viewer out.
 */
export function parseAllowedOrigins(value: string | undefined): string[] {
    const origins: string[] = [];
    for (const entry of (value ?? "").split(/[\s,]+/)) {
        if (!entry) continue;
        let url: URL;
        try {
            url = new URL(entry);
        } catch {
            throw new Error(`${ALLOWED_ORIGINS_ENV}: "${entry}" isn't a URL`);
        }
        if (
            (url.protocol !== "https:" && url.protocol !== "http:") ||
            entry.replace(/\/$/, "") !== url.origin
        )
            throw new Error(
                `${ALLOWED_ORIGINS_ENV}: "${entry}" isn't an origin like https://community.example`,
            );
        if (!origins.includes(url.origin)) origins.push(url.origin);
    }
    return origins;
}

/**
 * The viewer's Content Security Policy.
 *
 * - Scripts, styles, fonts, models and workers come only from the viewer's own
 *   origin. `'wasm-unsafe-eval'` lets SQLite's WebAssembly build start;
 *   inline styles are the page's first-paint `<style>` and React's.
 * - The show's file is fetched from one of `origins` (`connect-src`). Nothing
 *   else leaves the viewer: a 3D model in a show can name an outside URL for
 *   a texture or buffer, which would tell that server who watched the show,
 *   or change what the model shows after staff checked it. Those fetches are
 *   refused; the model's own embedded images load from `blob:` and `data:`.
 * - `frameAncestors`: only `origins` may frame the viewer. Browsers ignore
 *   `frame-ancestors` in a `<meta>`, so it goes in the header only.
 */
export function embedCsp(
    origins: readonly string[],
    { frameAncestors }: { frameAncestors: boolean },
): string {
    const directives: [string, ...string[]][] = [
        ["default-src", "'self'"],
        ["script-src", "'self'", "'wasm-unsafe-eval'"],
        ["style-src", "'self'", "'unsafe-inline'"],
        ["img-src", "'self'", "blob:", "data:"],
        ["font-src", "'self'", "data:"],
        ["connect-src", "'self'", ...origins, "blob:", "data:"],
        ["worker-src", "'self'", "blob:"],
        ["object-src", "'none'"],
        ["base-uri", "'none'"],
        ["form-action", "'none'"],
    ];
    if (frameAncestors)
        directives.push([
            "frame-ancestors",
            ...(origins.length > 0 ? origins : ["'none'"]),
        ]);
    return directives.map((parts) => parts.join(" ")).join("; ");
}

/**
 * A Cloudflare Pages `_headers` file for the viewer's site: the policy with
 * `frame-ancestors` on every path (workers included, which a `<meta>` doesn't
 * reach), and no MIME sniffing.
 */
export function headersFile(origins: readonly string[]): string {
    return [
        "# Written by `pnpm run view3d-web:build-embed` (view3d-web/embed/release.ts).",
        `# Origins from ${ALLOWED_ORIGINS_ENV}: ${origins.join(" ") || "(none)"}`,
        "/*",
        `  Content-Security-Policy: ${embedCsp(origins, { frameAncestors: true })}`,
        "  X-Content-Type-Options: nosniff",
        "",
    ].join("\n");
}

/** `version.json`: what a framing site needs to know about this build. */
export interface EmbedVersionInfo {
    /** The newest `.dots` file version (`PRAGMA user_version`) the viewer opens. */
    maxUserVersion: number;
    /** The oldest it opens. */
    minUserVersion: number;
    /** Versions at or below `maxUserVersion` it refuses: lab numbers it doesn't know. */
    unsupported: number[];
    /** When it was built (ISO 8601). */
    builtAt: string;
    /** The commit it was built from (short hash). */
    commit: string;
}
