// @vitest-environment node
/**
 * Keeps heavy editor, export, analytics, and settings subsystems out of the
 * initial renderer entry (`src/main.tsx` -> `src/App.tsx`) and keeps heavy
 * main-process services out of `electron/main/index.ts` static startup imports.
 * Dynamic `import()` and `import type` don't count.
 */
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";

const desktop = path.resolve(__dirname, "../..");
const EXTENSIONS = [".ts", ".tsx", "/index.ts", "/index.tsx"];

function staticImports(source: string): string[] {
    const found: string[] = [];
    const pattern =
        /^\s*(?:import|export)\s+(?!type\s)(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/gm;
    for (const match of source.matchAll(pattern)) found.push(match[1]);
    return found;
}

function resolveLocal(from: string, specifier: string): string | null {
    let base: string;
    if (specifier.startsWith("@/"))
        base = path.join(desktop, "src", specifier.slice(2));
    else if (specifier.startsWith("@om-electron/"))
        base = path.join(desktop, "electron", specifier.slice(13));
    else if (specifier.startsWith("."))
        base = path.resolve(path.dirname(from), specifier);
    else return null;
    if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
    for (const extension of EXTENSIONS)
        if (fs.existsSync(base + extension)) return base + extension;
    return null;
}

function findStaticChains(entryFile: string, forbidden: RegExp): string[] {
    const seen = new Set<string>();
    const chains: string[] = [];
    const visit = (file: string, chain: string[]) => {
        if (seen.has(file)) return;
        seen.add(file);
        const rel = path.relative(desktop, file);
        const here = [...chain, rel];
        for (const specifier of staticImports(fs.readFileSync(file, "utf8"))) {
            if (forbidden.test(specifier)) {
                chains.push([...here, specifier].join(" -> "));
                continue;
            }
            const local = resolveLocal(file, specifier);
            if (local) {
                const localRel = path.relative(desktop, local);
                if (forbidden.test(localRel)) {
                    chains.push([...here, localRel].join(" -> "));
                    continue;
                }
                visit(local, here);
            }
        }
    };
    visit(entryFile, []);
    return chains;
}

describe("startup chunk boundaries", () => {
    it("keeps heavy editor, export, analytics, and settings modules out of App.tsx static startup graph", () => {
        const forbidden =
            /^(three|three\/.*|@react-three\/.*|@tiptap\/.*|mediabunny|@mediabunny\/.*|@openmarch\/drill-interop|@openmarch\/musicxml-parser|drizzle-orm(?:\/.*)?|posthog-js(?:\/.*)?|@sentry\/electron(?:\/.*)?|@tolgee\/web\/tools|src\/EditorWorkspace\.tsx|src\/settings\/SettingsWindow\.tsx|src\/components\/titlebar\/FileControls\.tsx|src\/components\/launchpage\/NewShowDialog\.tsx|src\/agents\/agentBridge\.ts)$/;

        expect(
            findStaticChains(path.join(desktop, "src/main.tsx"), forbidden),
        ).toEqual([]);
        expect(
            findStaticChains(path.join(desktop, "src/App.tsx"), forbidden),
        ).toEqual([]);
    });

    it("keeps heavy services, full i18n JSONs, and electron-store out of electron/main/index.ts static startup graph", () => {
        const forbidden =
            /^(electron-store|electron-updater|pdfkit|svg-to-pdfkit|sanitize-html|@sentry\/electron(?:\/.*)?|@modelcontextprotocol\/.*|@tolgee\/core|@tolgee\/format-icu|drizzle-orm(?:\/.*)?|fflate|i18n\/.+\.json|electron\/main\/services\/export-service\.ts|electron\/main\/services\/video-export-service\.ts|electron\/main\/agents\/agentsHost\.ts|electron\/main\/update\.ts)$/;

        expect(
            findStaticChains(
                path.join(desktop, "electron/main/index.ts"),
                forbidden,
            ),
        ).toEqual([]);
    });
});
