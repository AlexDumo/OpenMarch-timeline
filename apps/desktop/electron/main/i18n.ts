/**
 * Translated text for the main process: the application menu, native dialogs, window titles
 * and messages main sends for the renderer to show (docs/conventions/localization.md, "Main
 * process"). Reads only the active locale (plus English fallback) from `i18n/*.json` on first
 * use rather than bundling all 11 full dictionaries into the main startup chunk, and loads the
 * ICU formatter lazily only for messages that use ICU plural/select syntax.
 *
 * Main follows the app language the renderer saves with `setLanguage` (the `language`
 * setting). Call `t()` when the text is shown, never at import time, or it keeps the language
 * of the moment it was first read.
 */
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import type { TranslateParams } from "@tolgee/core";

/** The app's languages; the same codes as `src/utilities/languages.ts`. */
export const MAIN_LANGUAGES = [
    "en",
    "es",
    "fr",
    "pt-BR",
    "id",
    "ms",
    "fil",
    "ja",
    "zh-Hans",
    "zh-Hant",
    "th",
] as const;
export type MainLanguage = (typeof MAIN_LANGUAGES)[number];

const FALLBACK: MainLanguage = "en";

type TranslationTree = Record<string, unknown>;

const cache = new Map<MainLanguage, TranslationTree>();
let testOverrides: Partial<Record<MainLanguage, TranslationTree>> | null = null;

function resolveI18nDir(): string {
    // Works in Vite dev/build (`dist-electron/main`), packaged `app.asar/dist-electron/main`,
    // and Vitest (`electron/main`).
    const candidates = [
        path.resolve(__dirname, "../../i18n"),
        path.resolve(__dirname, "../../../i18n"),
    ];
    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return candidate;
    }
    return candidates[0];
}

let i18nDir: string | null = null;

function loadDictionary(language: MainLanguage): TranslationTree {
    if (testOverrides && language in testOverrides) {
        return testOverrides[language] ?? {};
    }
    const existing = cache.get(language);
    if (existing) return existing;

    i18nDir ??= resolveI18nDir();
    const filePath = path.join(i18nDir, `${language}.json`);
    try {
        const parsed = JSON.parse(
            fs.readFileSync(filePath, "utf8"),
        ) as TranslationTree;
        cache.set(language, parsed);
        return parsed;
    } catch {
        const empty: TranslationTree = {};
        cache.set(language, empty);
        return empty;
    }
}

function lookupRaw(tree: TranslationTree, key: string): string | undefined {
    if (Object.prototype.hasOwnProperty.call(tree, key)) {
        const direct = tree[key];
        if (typeof direct === "string") return direct;
    }
    const parts = key.split(".");
    let cur: unknown = tree;
    for (const part of parts) {
        if (cur === null || typeof cur !== "object" || !(part in cur)) {
            return undefined;
        }
        cur = (cur as TranslationTree)[part];
    }
    return typeof cur === "string" ? cur : undefined;
}

const SIMPLE_PLACEHOLDER_RE = /\{([a-zA-Z0-9_]+)\}/g;
const COMPLEX_ICU_RE = /\{[^}]*,|['#]/;

type IcuFormatter = {
    format(args: {
        translation: string;
        language: string;
        params?: TranslateParams<string | number>;
    }): string;
};

let icuFormatter: IcuFormatter | null = null;

function getIcuFormatter(): IcuFormatter {
    if (icuFormatter) return icuFormatter;
    const req =
        typeof require === "function"
            ? require
            : createRequire(path.join(__dirname, "i18n.js"));
    const { FormatIcu } = req("@tolgee/format-icu") as {
        FormatIcu: () => (
            tolgee: unknown,
            tools: { setFinalFormatter: (f: IcuFormatter) => void },
        ) => unknown;
    };
    let captured: IcuFormatter | null = null;
    FormatIcu()(null, {
        setFinalFormatter(formatter) {
            captured = formatter;
        },
    });
    if (!captured) {
        throw new Error("Failed to initialize @tolgee/format-icu formatter");
    }
    icuFormatter = captured;
    return icuFormatter;
}

function formatMessage(
    template: string,
    language: MainLanguage,
    params?: TranslateParams<string | number>,
): string {
    if (!params) {
        if (!COMPLEX_ICU_RE.test(template)) return template;
    } else if (!COMPLEX_ICU_RE.test(template)) {
        return template.replace(SIMPLE_PLACEHOLDER_RE, (match, name: string) =>
            Object.prototype.hasOwnProperty.call(params, name) &&
            params[name] !== undefined
                ? String(params[name])
                : match,
        );
    }
    return getIcuFormatter().format({
        translation: template,
        language,
        params,
    });
}

let current: MainLanguage = FALLBACK;
const listeners = new Set<(language: MainLanguage) => void>();

/** A saved language setting as one of the app's languages; anything else is English. */
export function toMainLanguage(value: unknown): MainLanguage {
    return MAIN_LANGUAGES.find((code) => code === value) ?? FALLBACK;
}

/** The language main shows text in. */
export const getMainLanguage = (): MainLanguage => current;

/**
 * Switches main to the saved `language` setting (an unknown value means English) and tells
 * the listeners, which rebuild what they show. Returns whether the language changed.
 */
export function setMainLanguage(value: unknown): boolean {
    const next = toMainLanguage(value);
    if (next === current) return false;
    current = next;
    for (const listener of listeners) listener(next);
    return true;
}

/** Runs `listener` after every language change. Returns the unsubscribe function. */
export function onMainLanguageChange(
    listener: (language: MainLanguage) => void,
): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/**
 * Replaces the dictionaries read by `t()` in unit tests; pass `null` to restore disk reads.
 */
export function setMainTranslationsForTest(
    overrides: Partial<Record<MainLanguage, TranslationTree>> | null,
): void {
    testOverrides = overrides;
}

/**
 * The text for `key` in main's language, with ICU `{arguments}` filled from `params`. A key
 * the language lacks falls back to English, and a key English lacks shows the key itself
 * (`pnpm check:i18n` keeps that from shipping).
 */
export function t(
    key: string,
    params?: TranslateParams<string | number>,
): string {
    let raw = lookupRaw(loadDictionary(current), key);
    let effectiveLanguage: MainLanguage = current;
    if (raw === undefined && current !== FALLBACK) {
        raw = lookupRaw(loadDictionary(FALLBACK), key);
        effectiveLanguage = FALLBACK;
    }
    if (raw === undefined) return key;
    return formatMessage(raw, effectiveLanguage, params);
}
