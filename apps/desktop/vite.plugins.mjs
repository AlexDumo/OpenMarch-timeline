import fs from "node:fs";
import path from "node:path";

const LAUNCH_EN_VIRTUAL_ID = "virtual:launch-en";
const RESOLVED_LAUNCH_EN_ID = "\0virtual:launch-en";

function pickPath(source, target, keyPath) {
    const parts = keyPath.split(".");
    let srcCursor = source;
    for (const part of parts) {
        if (!srcCursor || typeof srcCursor !== "object") return;
        srcCursor = srcCursor[part];
    }
    if (srcCursor === undefined) return;

    let dstCursor = target;
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!dstCursor[part] || typeof dstCursor[part] !== "object") {
            dstCursor[part] = {};
        }
        dstCursor = dstCursor[part];
    }
    dstCursor[parts[parts.length - 1]] = srcCursor;
}

/**
 * Keys needed to render the initial LaunchPage and TitleBar synchronously with
 * zero "Loading..." fallback flash. The full `i18n/en.json` is loaded right
 * after first paint via `ensureFullEnTranslations()`.
 */
const LAUNCH_EN_PATHS = [
    "launchpage.title",
    "launchpage.merch",
    "launchpage.files.title",
    "launchpage.files.createNew",
    "launchpage.files.openFile",
    "launchpage.learn.title",
    "launchpage.settings.title",
    "welcome",
    "titlebar.menu",
    "titlebar.bugReport",
    "actions.ui.openCommandPalette",
    "web.library.tab",
    "web.fileMenu",
];

/**
 * Serves a tiny (~1.2 KB) build-time subset of `i18n/en.json` as
 * `virtual:launch-en` so the initial bundle does not inline all ~1,100 keys.
 */
export function launchEnPlugin(desktopDir, options = {}) {
    const enPath = path.join(desktopDir, "i18n", "en.json");
    return {
        name: "openmarch-launch-en",
        resolveId(id) {
            if (id === LAUNCH_EN_VIRTUAL_ID) return RESOLVED_LAUNCH_EN_ID;
        },
        load(id) {
            if (id !== RESOLVED_LAUNCH_EN_ID) return;
            this.addWatchFile(enPath);
            const full = JSON.parse(fs.readFileSync(enPath, "utf8"));
            if (options.full) {
                return `export default ${JSON.stringify(full)};`;
            }
            const subset = {};
            for (const keyPath of LAUNCH_EN_PATHS) {
                pickPath(full, subset, keyPath);
            }
            return `export default ${JSON.stringify(subset)};`;
        },
    };
}

/**
 * `@phosphor-icons/react` bundles all 6 weights per icon definition file,
 * eagerly calling `React.createElement` for every weight on module load.
 * OpenMarch only uses `regular`, `bold`, and `fill`, so stripping `duotone`,
 * `light`, and `thin` cuts icon JS size and init work roughly in half.
 */
const UNUSED_WEIGHTS = new Set(["duotone", "light", "thin"]);

export function stripUnusedPhosphorWeightsPlugin() {
    return {
        name: "openmarch-strip-unused-phosphor-weights",
        transform(code, id) {
            const normalized = id.replace(/\\/g, "/");
            if (
                !normalized.includes("@phosphor-icons/react/dist/defs/") ||
                !normalized.endsWith(".es.js")
            ) {
                return null;
            }
            let result = code;
            for (const weight of UNUSED_WEIGHTS) {
                const token = `"${weight}",`;
                let idx = result.indexOf(token);
                while (idx !== -1) {
                    const entryStart = result.lastIndexOf("[", idx);
                    if (entryStart === -1) break;
                    let depth = 0;
                    let pos = entryStart;
                    let inString = false;
                    let escaped = false;
                    while (pos < result.length) {
                        const ch = result[pos];
                        if (inString) {
                            if (escaped) escaped = false;
                            else if (ch === "\\") escaped = true;
                            else if (ch === '"') inString = false;
                        } else {
                            if (ch === '"') inString = true;
                            else if (ch === "[") depth++;
                            else if (ch === "]") {
                                depth--;
                                if (depth === 0) {
                                    pos++;
                                    break;
                                }
                            }
                        }
                        pos++;
                    }
                    while (
                        pos < result.length &&
                        (result[pos] === "," ||
                            result[pos] === " " ||
                            result[pos] === "\n" ||
                            result[pos] === "\r")
                    ) {
                        const ch = result[pos];
                        pos++;
                        if (ch === ",") break;
                    }
                    result = result.slice(0, entryStart) + result.slice(pos);
                    idx = result.indexOf(token);
                }
            }
            if (result === code) return null;
            return { code: result, map: null };
        },
    };
}
