// cspell:words duotone
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EN_JSON_PATH = path.join(__dirname, "i18n", "en.json");

const VIRTUAL_LAUNCH_EN_ID = "virtual:launch-en";
const RESOLVED_LAUNCH_EN_ID = "\0" + VIRTUAL_LAUNCH_EN_ID;

/**
 * Source directories/files rendered on initial launch (WelcomeFlow, LaunchPage,
 * TitleBar, UpdatePill, ErrorBoundary, App shell). Scanned at build time so new
 * launch strings are picked up automatically without maintaining a manual key list.
 */
const LAUNCH_SCAN_TARGETS = [
    path.join(__dirname, "src", "App.tsx"),
    path.join(__dirname, "src", "ErrorBoundary.tsx"),
    path.join(__dirname, "src", "components", "welcome"),
    path.join(__dirname, "src", "components", "launchpage"),
    path.join(__dirname, "src", "components", "titlebar"),
    path.join(__dirname, "src", "updates"),
    path.join(__dirname, "src", "agents", "AgentIndicator.tsx"),
    path.join(
        __dirname,
        "src",
        "components",
        "layout",
        "WindowTooSmallNotice.tsx",
    ),
];

function walkTsFiles(target, out = []) {
    if (!fs.existsSync(target)) return out;
    const stat = fs.statSync(target);
    if (stat.isFile()) {
        if (/\.(ts|tsx)$/.test(target)) out.push(target);
        return out;
    }
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        if (
            entry.name === "__test__" ||
            entry.name === "learn" ||
            entry.name.startsWith("NewShow")
        ) {
            continue;
        }
        walkTsFiles(path.join(target, entry.name), out);
    }
    return out;
}

function getNestedValue(obj, keyPath) {
    let cur = obj;
    for (const part of keyPath.split(".")) {
        if (cur === null || typeof cur !== "object" || !(part in cur)) {
            return undefined;
        }
        cur = cur[part];
    }
    return typeof cur === "string" ? cur : undefined;
}

function setNestedValue(target, keyPath, value) {
    const parts = keyPath.split(".");
    let cur = target;
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (!cur[part] || typeof cur[part] !== "object") {
            cur[part] = {};
        }
        cur = cur[part];
    }
    cur[parts[parts.length - 1]] = value;
}

function buildLaunchEnSubset() {
    const full = JSON.parse(fs.readFileSync(EN_JSON_PATH, "utf8"));
    if (process.env.VITEST) return full;

    const subset = {};
    const files = [];
    for (const target of LAUNCH_SCAN_TARGETS) {
        walkTsFiles(target, files);
    }

    const literalRe = /["'`]([a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)+)["'`]/g;
    for (const file of files) {
        const source = fs.readFileSync(file, "utf8");
        for (const match of source.matchAll(literalRe)) {
            const key = match[1];
            const val = getNestedValue(full, key);
            if (val !== undefined) {
                setNestedValue(subset, key, val);
            }
        }
    }

    return subset;
}

/**
 * Exposes `virtual:launch-en`, a small synchronous English dictionary covering
 * everything rendered on first launch (`WelcomeFlow`, `LaunchPage`, `TitleBar`),
 * eliminating both the 356 KB `en.json` initial parse and the `"Loading..."` flash.
 */
export function launchEnTranslationsPlugin() {
    return {
        name: "openmarch-launch-en-translations",
        resolveId(id) {
            if (id === VIRTUAL_LAUNCH_EN_ID) return RESOLVED_LAUNCH_EN_ID;
            return null;
        },
        load(id) {
            if (id !== RESOLVED_LAUNCH_EN_ID) return null;
            return `export default ${JSON.stringify(buildLaunchEnSubset())};`;
        },
    };
}

/**
 * Strips `@phosphor-icons/react` weights that are never used anywhere in OpenMarch
 * (`duotone`, `light`). Keeps `regular`, `bold`, `fill`, and `thin` (all used in 0.2 beta).
 */
const UNUSED_PHOSPHOR_WEIGHTS = new Set(["duotone", "light"]);

export function stripUnusedPhosphorWeightsPlugin() {
    return {
        name: "openmarch-strip-unused-phosphor-weights",
        transform(code, id) {
            if (
                !id.includes("@phosphor-icons/react") ||
                !code.includes("new Map([")
            ) {
                return null;
            }
            let transformed = code;
            for (const weight of UNUSED_PHOSPHOR_WEIGHTS) {
                const entryRe = new RegExp(
                    `\\["${weight}",\\s*(?:/\\*[^*]*\\*/\\s*)?(?:React\\.)?createElement\\([\\s\\S]*?\\)\\]\\s*,?`,
                    "g",
                );
                transformed = transformed.replace(entryRe, "");
            }
            if (transformed === code) return null;
            return { code: transformed, map: null };
        },
    };
}
